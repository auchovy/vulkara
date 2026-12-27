// PMT ISSUE [261227]: 把记忆注入块格式、记忆结算与 <memory> 行折叠从 core/l6-settlement 和 memory/inject 收进统一上下文模块。
export * as MemoryContext from "./memory.js"

const encoder = new TextEncoder()

/** The text of a memory entry, as the injection block renders it. */
export interface MemoryEntryLike {
  readonly text: string
  readonly tags: ReadonlyArray<string>
}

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

/** FNV-1a over the body: the same bytes must produce the same key. */
export const hash = (text: string) => {
  let value = 0x811c9dc5
  for (const byte of encoder.encode(text)) value = Math.imul(value ^ byte, 0x01000193)
  return (value >>> 0).toString(16)
}

/**
 * How a row is recognized when it is read back, and the `state` a removed memory is stated under.
 */
export const marker = { kind: "memory", removed: "removed" } as const

/**
 * One settled block. The wrapper appears once, not on every line: the block is appended to the tail of a
 * user message, so it has to be distinguishable from what the user typed, but repeating a per-line prefix
 * would cost that distinction on every memory instead of once per block.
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
 * Reads back this Session's settled memory rows from their stored rows: the pure half of `L6Settlement.known`.
 * `rows` is every row this file wrote, oldest first, so `nextSeq` counts them; `known` keeps only the rows
 * from `epochStart` on.
 */
export const foldRows = (input: {
  readonly rows: ReadonlyArray<{ readonly seq: number; readonly data: unknown }>
  readonly epochStart: number
}): { readonly known: ReadonlyMap<string, SettledRow>; readonly nextSeq: number } => {
  const known = new Map<string, SettledRow>()
  let count = 0
  for (const row of input.rows) {
    const metadata = (row.data as { metadata?: { memories?: unknown } }).metadata
    const memories = metadata?.memories
    if (!Array.isArray(memories)) continue
    count += 1
    if (row.seq < input.epochStart) continue
    for (const entry of memories as ReadonlyArray<{ id?: unknown; hash?: unknown; topic?: unknown }>) {
      if (typeof entry?.id !== "string" || typeof entry.hash !== "string") continue
      const topic = Array.isArray(entry.topic)
        ? entry.topic.filter((item): item is string => typeof item === "string")
        : undefined
      // A tombstone retires the id: later turns must settle it again if it comes back.
      if (entry.hash === marker.removed) known.delete(entry.id)
      else known.set(entry.id, { hash: entry.hash, topic })
    }
  }
  return { known, nextSeq: count + 1 }
}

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

/**
 * Replaces the memory block the plugin appended, so the request carries only what settlement produced.
 * Returns the new content parts, or `undefined` when the message already carries only unblocked text.
 */
export const replaceContent = <P extends { readonly type: string; readonly text?: string }>(
  content: ReadonlyArray<P>,
  blocked: ReadonlySet<string>,
  replacement: string,
): ReadonlyArray<P> | undefined => {
  const parts = content.flatMap((part) => {
    if (part.type !== "text" || part.text === undefined || !blocked.has(part.text)) return [part]
    if (replacement === "") return []
    return [{ ...part, text: replacement }]
  })
  if (parts.length === content.length && parts.every((part, index) => part === content[index])) return undefined
  return parts
}

/**
 * Folds one `<memory>` block to the newest statement per id: a removal drops the id entirely, because the
 * record it named no longer exists.
 */
export const foldMemory = (block: string) => {
  const kept = new Map<string, { line: string; seq: number; removed: boolean }>()
  for (const line of block.split("\n")) {
    const id = /<mem id="([^"]+)"/.exec(line)?.[1]
    if (id === undefined) continue
    const seq = Number(/\bseq="(\d+)"/.exec(line)?.[1] ?? 0)
    const removed = /\bstate="removed"/.test(line)
    const current = kept.get(id)
    if (current !== undefined && current.seq >= seq) continue
    kept.set(id, { line: removed ? "" : line, seq, removed })
  }
  const lines = [...kept.values()].flatMap((entry) => (entry.removed ? [] : [entry.line]))
  return lines.length === 0 ? "" : render(lines)
}

// ---------------------------------------------------------------------------
// The per-turn injection block format, previously `@vulkara/memory`'s `inject.ts`.
// ---------------------------------------------------------------------------

export const MAX_ENTRY_CHARS = 400

/**
 * The compact save-and-read policy for the kernel's frozen system prompt.
 *
 * Kept under 620 characters: this text rides every step inside the cached prefix, so it earns its bytes
 * or it does not ship.
 */
export const PROTOCOL_SHORT = [
  "<system-reminder>",
  "Save when the user corrects you where it applies again, or states a lasting habit, convention, or important fact. scope=global for personal habits, else project. Search first; update, never duplicate. Never store secrets.",
  'Triggers: one exact form per array item; matching is exact, so a combined string matches nothing.',
  'Read: a "Relevant memory" block may appear — background, the current request wins. Settled rows are <mem id topic seq>; take the highest seq per id. A row marked state="removed" carries no body and means the memory is gone.',
  "</system-reminder>",
].join("\n")

const TURN_HEADER =
  "## Relevant memory (retrieved for this turn)\nMay be out of date; where it conflicts with the current request, the current request wins."

const SESSION_HEADER = "## Saved in this session\nNewer than the retrieval window; listed once so the model knows what it just stored."

/** The fixed cost a block pays before any entry fits; settings validation uses it to reject a budget that could never render. */
export const SECTION_HEADER_CHARS = TURN_HEADER.length

export function entryLine(record: MemoryEntryLike): string {
  const text = record.text.length > MAX_ENTRY_CHARS ? `${record.text.slice(0, MAX_ENTRY_CHARS - 1)}…` : record.text
  return record.tags.length > 0 ? `- ${text} (tags: ${record.tags.join(", ")})` : `- ${text}`
}

export interface RenderedBlock<T extends MemoryEntryLike = MemoryEntryLike> {
  readonly block: string
  readonly injected: readonly T[]
  /** Passed to the turn decision as `budget` misses so tuning data shows what the window cut. */
  readonly omitted: readonly T[]
}

/** Greedy pack within `budget`; empty input renders to the empty string (inject nothing). */
export function renderBlock<T extends MemoryEntryLike>(entries: readonly T[], budget: number): RenderedBlock<T> {
  return renderEntries(entries, budget, TURN_HEADER)
}

/**
 * The session index channel: what this session has saved, listed once. It renders separately because the
 * caller sends it as a one-time synthetic message rather than re-sending it every step.
 */
export function renderSessionIndex<T extends MemoryEntryLike>(entries: readonly T[], budget: number): RenderedBlock<T> {
  return renderEntries(entries, budget, SESSION_HEADER)
}

function renderEntries<T extends MemoryEntryLike>(entries: readonly T[], budget: number, header: string): RenderedBlock<T> {
  if (entries.length === 0) return { block: "", injected: [], omitted: [] }
  const lines: string[] = [header]
  const injected: T[] = []
  const omitted: T[] = []
  let used = header.length + 1
  for (const entry of entries) {
    const line = entryLine(entry)
    if (used + line.length + 1 > budget) {
      omitted.push(entry)
      continue
    }
    lines.push(line)
    injected.push(entry)
    used += line.length + 1
  }
  if (injected.length === 0) return { block: "", injected: [], omitted }
  return { block: lines.join("\n"), injected, omitted }
}
