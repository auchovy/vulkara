import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { Message } from "@vulkara/ai/effect"
import { Bus } from "@vulkara/kernel/bus"
import { Database } from "@vulkara/kernel/database/database"
import { AppNodeBuilder } from "@vulkara/kernel/effect/app-node-builder"
import { LayerNode } from "@vulkara/util/effect/layer-node"
import { L6Settlement } from "@vulkara/kernel/session/l6-settlement"
import { Project } from "@vulkara/kernel/project"
import { ProjectTable } from "@vulkara/kernel/project/sql"
import { AbsolutePath } from "@vulkara/kernel/schema"
import { SessionSchema } from "@vulkara/kernel/session/schema"
import { SessionMessage } from "@vulkara/kernel/session/message"
import { SessionMessageTable } from "@vulkara/kernel/session/sql"
import { SessionTable } from "@vulkara/kernel/session/sql"
import { testEffect } from "./lib/effect"

const it = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node, Bus.node])))

const setup = (sessionID: SessionSchema.ID) =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    yield* db
      .insert(ProjectTable)
      .values({ id: Project.ID.global, worktree: AbsolutePath.make("/project"), sandboxes: [] })
      .onConflictDoNothing()
      .run()
      .pipe(Effect.orDie)
    yield* db
      .insert(SessionTable)
      .values({
        id: sessionID,
        project_id: Project.ID.global,
        slug: "l6-settlement-test",
        directory: "/project",
        title: "L6 settlement test",
        version: "test",
      })
      .run()
      .pipe(Effect.orDie)
    return db
  })

const BLOCK = "## Relevant memory (retrieved for this turn)\n- 用户说 pp 表示提交并推送"
const record = { name: "mem_ec4aec2f", text: "用户说 pp 表示提交并推送", topic: ["pp"] }

/** Writes the row settlement would append, so a later turn reads it back out of the transcript. */
const settleInto = (input: {
  db: Database.Interface["db"]
  sessionID: SessionSchema.ID
  seq: number
  text: string
  settled: ReadonlyArray<{ name: string; text: string; topic?: ReadonlyArray<string> }>
  removed: ReadonlyArray<{ name: string; text: string; topic?: ReadonlyArray<string> }>
}) => {
  const id = SessionMessage.ID.make(`msg_memory_${input.seq}`)
  return input.db
    .insert(SessionMessageTable)
    .values([
      {
        id,
        session_id: input.sessionID,
        type: "synthetic" as const,
        seq: input.seq,
        time_created: input.seq,
        time_updated: input.seq,
        data: {
          time: { created: input.seq },
          text: input.text,
          description: L6Settlement.marker.kind,
          metadata: L6Settlement.record({ settled: input.settled, removed: input.removed }),
        },
      },
    ])
    .run()
    .pipe(Effect.asVoid, Effect.orDie)
}

describe("L6Settlement", () => {
  it.effect("folds a memory into the transcript once, in the structured form the policy reads", () =>
    Effect.gen(function* () {
      const sessionID = SessionSchema.ID.make("ses_l6_fold")
      const db = yield* setup(sessionID)

      const first = L6Settlement.settle({ known: new Map(), absent: [], delivered: [record], seq: 1 })
      expect(first.append).toBe(
        '<memory>\n<mem id="mem_ec4aec2f" topic="pp" seq="1">用户说 pp 表示提交并推送</mem>\n</memory>',
      )
      yield* settleInto({ db, sessionID, seq: 2, text: first.append!, settled: first.items, removed: [] })

      // The transcript now carries it, so a second retrieval has nothing to add.
      const state = yield* L6Settlement.known({ db, sessionID, epochStart: 0 })
      const second = L6Settlement.settle({ known: state.known, absent: [], delivered: [record], seq: state.nextSeq })
      expect(second.append).toBeUndefined()
      // The count never resets, so the next statement is ordered after this one.
      expect(state.nextSeq).toBe(2)
    }),
  )

  it.effect("states an edited memory as a plain row, keeping the id and topic", () =>
    Effect.gen(function* () {
      const sessionID = SessionSchema.ID.make("ses_l6_edit")
      const db = yield* setup(sessionID)
      const first = L6Settlement.settle({ known: new Map(), absent: [], delivered: [record], seq: 1 })
      yield* settleInto({ db, sessionID, seq: 2, text: first.append!, settled: first.items, removed: [] })

      const edited = { name: "mem_ec4aec2f", text: "用户说 pp 表示提交并推送，且只提自己的改动", topic: ["pp"] }
      const state = yield* L6Settlement.known({ db, sessionID, epochStart: 0 })
      const next = L6Settlement.settle({ known: state.known, absent: [], delivered: [edited], seq: state.nextSeq })

      expect(next.append).toBe(
        '<memory>\n<mem id="mem_ec4aec2f" topic="pp" seq="2">用户说 pp 表示提交并推送，且只提自己的改动</mem>\n</memory>',
      )
      expect(next.items).toEqual([edited])
    }),
  )

  it.effect("states a removal as a self-closing row, once, and only for a settled memory", () =>
    Effect.gen(function* () {
      const sessionID = SessionSchema.ID.make("ses_l6_removed")
      const db = yield* setup(sessionID)
      const first = L6Settlement.settle({ known: new Map(), absent: [], delivered: [record], seq: 1 })
      yield* settleInto({ db, sessionID, seq: 2, text: first.append!, settled: first.items, removed: [] })
      const state = yield* L6Settlement.known({ db, sessionID, epochStart: 0 })

      const next = L6Settlement.settle({
        known: state.known,
        absent: ["mem_ec4aec2f", "mem_never_sent"],
        delivered: [],
        seq: state.nextSeq,
      })
      expect(next.append).toBe('<memory>\n<mem id="mem_ec4aec2f" topic="pp" seq="2" state="removed"/>\n</memory>')
      expect(next.removed.map((entry) => entry.name)).toEqual(["mem_ec4aec2f"])

      // Written down, it stops repeating: the tombstone retires the id.
      yield* settleInto({ db, sessionID, seq: 3, text: next.append!, settled: [], removed: next.removed })
      const after = yield* L6Settlement.known({ db, sessionID, epochStart: 0 })
      expect(after.known.has("mem_ec4aec2f")).toBe(false)
      expect(
        L6Settlement.settle({ known: after.known, absent: ["mem_ec4aec2f"], delivered: [], seq: after.nextSeq }).append,
      ).toBeUndefined()
    }),
  )

  it.effect("keeps one memory on one line so the structure cannot be broken by its body", () =>
    Effect.gen(function* () {
      const multiline = { name: "mem_23007a67", text: "第一行\n第二行\n\n  第三行", topic: ["pp", "push"] }
      const settled = L6Settlement.settle({ known: new Map(), absent: [], delivered: [multiline], seq: 1 })
      expect(settled.append).toBe(
        '<memory>\n<mem id="mem_23007a67" topic="pp,push" seq="1">第一行 第二行 第三行</mem>\n</memory>',
      )
      expect(settled.append!.split("\n")).toHaveLength(3)
    }),
  )

  it.effect("re-settles everything after a compaction advances the epoch start", () =>
    Effect.gen(function* () {
      const sessionID = SessionSchema.ID.make("ses_l6_epoch")
      const db = yield* setup(sessionID)
      const first = L6Settlement.settle({ known: new Map(), absent: [], delivered: [record], seq: 1 })
      yield* settleInto({ db, sessionID, seq: 2, text: first.append!, settled: first.items, removed: [] })

      // A compaction folded the row into a summary, so the new epoch starts past it — but the count does not
      // rewind, because `seq` orders every statement this Session ever made, not just this epoch's.
      const state = yield* L6Settlement.known({ db, sessionID, epochStart: 3 })
      expect(state.known.size).toBe(0)
      expect(state.nextSeq).toBe(2)
      const compacted = L6Settlement.settle({
        known: state.known,
        absent: [],
        delivered: [record],
        seq: state.nextSeq,
      })
      expect(compacted.append).toBe(
        '<memory>\n<mem id="mem_ec4aec2f" topic="pp" seq="2">用户说 pp 表示提交并推送</mem>\n</memory>',
      )
    }),
  )

  it.effect("keeps L6 on the request for a first delivery, and drops it once the transcript has it", () =>
    Effect.gen(function* () {
      const plain = (block: string) => [
        Message.make({
          id: "msg_turn",
          role: "user",
          content: [Message.text("pp 是什么意思"), Message.text(block)],
        }),
      ]

      // L6 is a live injection channel: the step that first learns a memory is the step that has to read it.
      const first = L6Settlement.settle({ known: new Map(), absent: [], delivered: [record], seq: 1 })
      const kept = L6Settlement.rewrite({
        messages: plain(BLOCK),
        blocked: new Set([BLOCK]),
        replacement: first.append ?? "",
      })
      expect(JSON.stringify(kept)).toContain('<mem id=\\"mem_ec4aec2f\\"')
      expect(JSON.stringify(kept)).not.toContain("Relevant memory")

      // Once the transcript carries it, the request keeps only what the user typed.
      const dropped = L6Settlement.rewrite({ messages: plain(BLOCK), blocked: new Set([BLOCK]), replacement: "" })
      expect(dropped[0]?.content).toHaveLength(1)
      expect(JSON.stringify(dropped)).toContain("pp 是什么意思")
      expect(JSON.stringify(dropped)).not.toContain("Relevant memory")
    }),
  )
})
