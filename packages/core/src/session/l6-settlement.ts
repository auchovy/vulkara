export * as L6Settlement from "./l6-settlement.js"

import { and, asc, eq } from "drizzle-orm"
import { Effect } from "effect"
import type { Message } from "@vulkara/ai/effect"
import { UserMessage } from "@vulkara/ai/effect"
import type { Database } from "../database/database.js"
import { SessionMessageTable } from "./sql.js"
import type { SessionSchema } from "./schema.js"

/**
 * Settlement for the memory layer (L6): what a conversation keeps as history, and what has to be said again.
 *
 * Memory retrieval is per-turn supply: the plugin appends a block to the tail of the request, and that block
 * is gone the moment the step ends. But a retrieved memory is not a per-turn supply — it is a fact the model
 * may need many turns later. So the first delivery of a memory is folded into the transcript as its own
 * durable row, and later turns read it from L3 instead of being sent it again. The memory then behaves like
 * anything else the model has already seen: it needs no re-injection, because it is in the history.
 *
 * The transcript is the ledger. What has been settled is read back out of L3 — the rows this file wrote — so
 * there is no second copy of that state to drift from it, and a compaction that folds those rows into a
 * summary retires them without any cleanup: the rows are no longer readable, so the next retrieval settles
 * them again. That is the whole epoch rule, expressed once.
 *
 * Two kinds of change are stated afterwards, and they are detected differently on purpose:
 *
 * - An edit is passive. The next retrieval that returns the memory sees an id it already settled with a
 *   different body, and restates it as updated.
 * - A removal is active. A memory merely missing from a retrieval is irrelevant, not deleted — retrieval is a
 *   relevance query — so deletion is never inferred. It is asked of the memory store directly, and only the
 *   memories this conversation actually settled are worth asking about.
 */

/** One memory as retrieval reported it. */
export interface Delivered {
  readonly name: string
  readonly text: string
  /** The exact surface forms that pull it in, so a later turn can find it by what the user typed. */
  readonly topic?: ReadonlyArray<string>
}

/** What an earlier row settled, read back from that row. */
export interface SettledRow {
  readonly hash: string
  readonly topic?: ReadonlyArray<string>
}

export interface Settled {
  /**
   * The row to append to the transcript, or `undefined` when the conversation already knows everything this
   * turn has to say. Appending is how a memory stops being per-turn supply and becomes history.
   */
  readonly append?: string
  /** The entries this turn still had to state, for the panel's per-record view. */
  readonly items: ReadonlyArray<Delivered>
  /** The ids whose removal this row states, so the row can retire them when a later turn reads it back. */
  readonly removed: ReadonlyArray<Delivered>
}

const encoder = new TextEncoder()

/** FNV-1a over the body: the same bytes must produce the same key. */
const hash = (text: string) => {
  let value = 0x811c9dc5
  for (const byte of encoder.encode(text)) value = Math.imul(value ^ byte, 0x01000193)
  return (value >>> 0).toString(16)
}

/**
 * How a row is recognized when it is read back, and the `state` a removed memory is stated under.
 *
 * A removal is the only thing a row says beyond its body: `seq` already decides which statement of an id is
 * newest, so a revision needs no marker. A tombstone retires the id by the same value that renders it.
 */
export const marker = { kind: "memory", removed: "removed" } as const

/**
 * One settled block.
 *
 * The wrapper appears once, not on every line: the block is appended to the tail of a user message, so it
 * has to be distinguishable from what the user typed, but repeating a per-line prefix would cost that
 * distinction on every memory instead of once per block. One memory per line keeps it scannable — the model
 * reads `topic` to know it is the relevant record and `seq` to know which of several is newest.
 */
export const render = (lines: ReadonlyArray<string>) =>
  lines.length === 0 ? "" : ["<memory>", ...lines, "</memory>"].join("\n")

/** A body with its line breaks folded, so one memory stays one line and the structure cannot be broken. */
const oneLine = (text: string) => text.replaceAll(/\s*\n\s*/g, " ").trim()

const topicAttr = (topic: ReadonlyArray<string> | undefined) =>
  topic === undefined || topic.length === 0 ? "" : ` topic="${topic.join(",")}"`

const memLine = (entry: Delivered, seq: number) =>
  `<mem id="${entry.name}"${topicAttr(entry.topic)} seq="${seq}">${oneLine(entry.text)}</mem>`

/** A removal states itself: the record is gone, so there is no body to carry and the tag closes empty. */
const tombstone = (entry: Delivered, seq: number) =>
  `<mem id="${entry.name}"${topicAttr(entry.topic)} seq="${seq}" state="${marker.removed}"/>`

/**
 * Works out what this turn has to add to the conversation.
 *
 * `known` is what earlier turns settled, keyed by memory id. One thing can differ per id — the body — and
 * everything else is either new or already known. `seq` orders the rows written in this Session: a memory
 * stated more than once is resolved by the highest `seq`, so the newest statement wins regardless of where in
 * the transcript it sits.
 */
export const settle = (input: {
  readonly known: ReadonlyMap<string, SettledRow>
  readonly delivered: ReadonlyArray<Delivered>
  readonly absent: ReadonlyArray<string>
  readonly seq: number
}): Settled => {
  const fresh = input.delivered.filter((entry) => !input.known.has(entry.name))
  const changed = input.delivered.filter((entry) => {
    const before = input.known.get(entry.name)
    return before !== undefined && before.hash !== hash(entry.text)
  })
  // Only ids this conversation settled can be reported as removed; one that was never delivered was never
  // the model's to lose, and stating it would invent a fact about a memory it never saw. The topic comes from
  // the settled row, because by the time a memory is deleted its triggers are gone too.
  const removed = input.absent.flatMap((id) => {
    const before = input.known.get(id)
    return before === undefined ? [] : [{ name: id, text: "", topic: before.topic }]
  })
  if (fresh.length === 0 && changed.length === 0 && removed.length === 0) return { items: [], removed: [] }
  return {
    append: render([
      ...fresh.map((entry) => memLine(entry, input.seq)),
      ...changed.map((entry) => memLine(entry, input.seq)),
      ...removed.map((entry) => tombstone(entry, input.seq)),
    ]),
    items: [...fresh, ...changed],
    removed,
  }
}

/**
 * Reads back this Session's settled memory rows.
 *
 * `rows` is every row this file wrote, oldest first, so `nextSeq` counts them: a Session's order is stable
 * across compactions because the counting never resets, which a per-epoch count would. `known` keeps only the
 * rows from `epochStart` on — a compaction advances the epoch at exactly the point where those rows stop being
 * readable line by line, so the same cutoff that hides the transcript hides the settled state with it, and no
 * separate invalidation is needed.
 */
export const known = (input: {
  readonly db: Database.Interface["db"]
  readonly sessionID: SessionSchema.ID
  readonly epochStart: number
}): Effect.Effect<{ known: ReadonlyMap<string, SettledRow>; nextSeq: number }> =>
  input.db
    .select({ seq: SessionMessageTable.seq, data: SessionMessageTable.data })
    .from(SessionMessageTable)
    .where(and(eq(SessionMessageTable.session_id, input.sessionID), eq(SessionMessageTable.type, "synthetic")))
    .orderBy(asc(SessionMessageTable.seq))
    .all()
    .pipe(
      Effect.orDie,
      Effect.map((rows) => {
        const known = new Map<string, SettledRow>()
        let count = 0
        for (const row of rows) {
          const metadata = (row.data as { metadata?: { memories?: unknown } }).metadata
          const memories = metadata?.memories
          if (!Array.isArray(memories)) continue
          count += 1
          if (row.seq < input.epochStart) continue
          for (const entry of memories as ReadonlyArray<{ id?: unknown; hash?: unknown; topic?: unknown }>) {
            if (typeof entry?.id !== "string" || typeof entry.hash !== "string") continue
            const topic = Array.isArray(entry.topic)
              ? entry.topic.filter((item) => typeof item === "string")
              : undefined
            // A tombstone retires the id: later turns must settle it again if it comes back.
            if (entry.hash === marker.removed) known.delete(entry.id)
            else known.set(entry.id, { hash: entry.hash, topic })
          }
        }
        return { known, nextSeq: count + 1 }
      }),
    )

/**
 * The metadata a settled row carries, one entry per memory it states. Reader and writer share this shape, so
 * `known` cannot disagree with what was written.
 */
export const record = (input: {
  readonly settled: ReadonlyArray<Delivered>
  readonly removed: ReadonlyArray<Delivered>
  /**
   * The active body, tags and scope behind each id. The row is the reader's view of what this turn
   * settled, so it carries the memory itself; without this the transcript could only name an id.
   */
  readonly details?: ReadonlyMap<
    string,
    { readonly text: string; readonly tags: ReadonlyArray<string>; readonly scope: "global" | "project" }
  >
}) => ({
  memories: [
    ...input.settled.map((entry) => {
      const detail = input.details?.get(entry.name)
      return {
        id: entry.name,
        hash: hash(entry.text),
        topic: entry.topic,
        text: detail?.text ?? entry.text,
        ...(detail === undefined ? {} : { tags: detail.tags, scope: detail.scope }),
      }
    }),
    ...input.removed.map((entry) => ({ id: entry.name, hash: marker.removed, topic: entry.topic })),
  ],
})

/** Replaces the memory block the plugin appended, so the request carries only what settlement produced. */
export const rewrite = (input: {
  readonly messages: ReadonlyArray<Message>
  readonly blocked: ReadonlySet<string>
  readonly replacement: string
}): ReadonlyArray<Message> =>
  input.messages.map((message) => {
    if (message.role !== "user") return message
    const parts = message.content.flatMap((part): Array<typeof part> => {
      if (part.type !== "text" || !input.blocked.has(part.text)) return [part]
      if (input.replacement === "") return []
      return [{ ...part, text: input.replacement }]
    })
    if (parts.length === message.content.length && parts.every((part, index) => part === message.content[index]))
      return message
    return new UserMessage({ ...message, content: parts })
  })
