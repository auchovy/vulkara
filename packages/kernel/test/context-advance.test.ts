import { describe, expect } from "bun:test"
import { eq } from "drizzle-orm"
import { Effect } from "effect"
import { Instructions } from "@vulkara/kernel/instructions/index"
import { Database } from "@vulkara/kernel/database/database"
import { AppNodeBuilder } from "@vulkara/kernel/effect/app-node-builder"
import { LayerNode } from "@vulkara/util/effect/layer-node"
import { Project } from "@vulkara/kernel/project"
import { ProjectTable } from "@vulkara/kernel/project/sql"
import { AbsolutePath } from "@vulkara/kernel/schema"
import { InstructionState } from "@vulkara/kernel/session/instruction-state"
import { SessionContextSnapshot } from "@vulkara/kernel/session/context-snapshot"
import { SessionSchema } from "@vulkara/kernel/session/schema"
import { ContextSnapshotTable, InstructionStateTable, SessionTable } from "@vulkara/kernel/session/sql"
import { testEffect } from "./lib/effect"

const it = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node])))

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
        slug: "context-advance-test",
        directory: "/project",
        title: "Context advance test",
        version: "test",
      })
      .run()
      .pipe(Effect.orDie)
    return { db }
  })

const live = (project: string) => [
  { kind: "agent", text: "agent system" },
  { kind: "project", text: project },
  { kind: "session", text: "session prompt" },
] as const satisfies ReadonlyArray<SessionContextSnapshot.VolatilePart>

const snapshotRow = (db: Database.Interface["db"], sessionID: SessionSchema.ID) =>
  db
    .select()
    .from(ContextSnapshotTable)
    .where(eq(ContextSnapshotTable.session_id, sessionID))
    .get()
    .pipe(Effect.orDie)

describe("SessionContextSnapshot advance", () => {
  it.effect("increments the version and records the rebuild reason", () =>
    Effect.gen(function* () {
      const sessionID = SessionSchema.ID.make("ses_advance_chain")
      const { db } = yield* setup(sessionID)

      yield* SessionContextSnapshot.resolve(db, {
        sessionID,
        baselineEpoch: 0, modelID: "test/test-model",
        agentID: "build",
        tools: [],
        live: live("project instructions"),
      })
      yield* SessionContextSnapshot.resolve(db, {
        sessionID,
        baselineEpoch: 0, modelID: "test/test-model",
        agentID: "plan",
        tools: [],
        live: live("planning instructions"),
      })
      yield* SessionContextSnapshot.resolve(db, {
        sessionID,
        baselineEpoch: 1, modelID: "test/test-model",
        agentID: "plan",
        tools: [],
        live: live("post-compaction instructions"),
      })

      const row = yield* snapshotRow(db, sessionID)
      expect(row?.version).toBe(3)
      expect(row?.reason).toBe("compaction")
    }),
  )

  it.effect("advance only flags the row and the next resolve rebakes at the previewed version", () =>
    Effect.gen(function* () {
      const sessionID = SessionSchema.ID.make("ses_advance_deferred")
      const { db } = yield* setup(sessionID)
      yield* InstructionState.initialize(db, sessionID, 5, {})
      yield* SessionContextSnapshot.resolve(db, {
        sessionID,
        baselineEpoch: 5, modelID: "test/test-model",
        agentID: "build",
        tools: [],
        live: live("project instructions"),
      })
      yield* SessionContextSnapshot.resolve(db, {
        sessionID,
        baselineEpoch: 5, modelID: "test/test-model",
        agentID: "plan",
        tools: [],
        live: live("planning instructions"),
      })

      const advanced = yield* SessionContextSnapshot.advance(db, sessionID)
      expect(advanced).toMatchObject({ version: 3, reason: "advance", settled: [], rebuiltAt: "pending" })

      // The advance itself rebakes nothing: the stored row still sits at v2, only flagged.
      const flagged = yield* snapshotRow(db, sessionID)
      expect(flagged?.version).toBe(2)
      expect(flagged?.pending_advance).toBe(true)

      const parts = live("refreshed instructions")
      const resolved = yield* SessionContextSnapshot.resolve(db, {
        sessionID,
        baselineEpoch: 5, modelID: "test/test-model",
        agentID: "plan",
        tools: [],
        live: parts,
      })
      expect(resolved.rebuilt).toBe(true)
      expect(resolved.parts).toEqual(parts)
      expect(resolved.version).toBe(advanced.version)
      expect(resolved.reason).toBe(advanced.reason)

      const rebuilt = yield* snapshotRow(db, sessionID)
      expect(rebuilt?.version).toBe(3)
      expect(rebuilt?.reason).toBe("advance")
      // The instruction epoch baseline is untouched: the ledger settled, the epoch did not.
      expect(rebuilt?.baseline_epoch).toBe(5)
      expect(rebuilt?.pending_advance).toBe(false)
      expect(rebuilt?.parts.parts).toEqual(parts)
    }),
  )

  it.effect("freezes again after the pending rebuild so later resolves stay cache-stable", () =>
    Effect.gen(function* () {
      const sessionID = SessionSchema.ID.make("ses_advance_refreeze")
      const { db } = yield* setup(sessionID)
      yield* InstructionState.initialize(db, sessionID, 5, {})
      yield* SessionContextSnapshot.resolve(db, {
        sessionID,
        baselineEpoch: 5, modelID: "test/test-model",
        agentID: "build",
        tools: [],
        live: live("project instructions"),
      })

      yield* SessionContextSnapshot.advance(db, sessionID)
      const parts = live("refreshed instructions")
      const rebuilt = yield* SessionContextSnapshot.resolve(db, {
        sessionID,
        baselineEpoch: 5, modelID: "test/test-model",
        agentID: "build",
        tools: [],
        live: parts,
      })
      expect(rebuilt.rebuilt).toBe(true)

      // With the flag consumed, the rebaked bytes freeze: the L4 notice ledger was settled
      // by the advance, so nothing asks for another rebuild.
      const frozen = yield* SessionContextSnapshot.resolve(db, {
        sessionID,
        baselineEpoch: 5, modelID: "test/test-model",
        agentID: "build",
        tools: [],
        live: live("changed again"),
      })
      expect(frozen.rebuilt).toBe(false)
      expect(frozen.parts).toEqual(parts)
      expect(frozen.version).toBe(2)
      expect(frozen.reason).toBe("advance")
    }),
  )

  it.effect("settles the instruction ledger to the current values", () =>
    Effect.gen(function* () {
      const sessionID = SessionSchema.ID.make("ses_advance_settle")
      const { db } = yield* setup(sessionID)
      yield* db
        .insert(InstructionStateTable)
        .values({
          session_id: sessionID,
          epoch_start: 7,
          through_seq: 9,
          initial_values: { a: Instructions.hash("h1"), c: Instructions.hash("h0") },
          current_values: { a: Instructions.hash("h2"), b: Instructions.hash("h3"), c: Instructions.hash("h0") },
        })
        .run()
        .pipe(Effect.orDie)

      const result = yield* SessionContextSnapshot.advance(db, sessionID)
      // "c" nets to zero (baseline equals current), so it never settles.
      expect(result.settled).toEqual(["a", "b"])

      const state = yield* db
        .select()
        .from(InstructionStateTable)
        .where(eq(InstructionStateTable.session_id, sessionID))
        .get()
        .pipe(Effect.orDie)
      expect(state?.initial_values).toEqual({
        a: Instructions.hash("h2"),
        b: Instructions.hash("h3"),
        c: Instructions.hash("h0"),
      })
      expect(state?.epoch_start).toBe(7)
      expect(state?.through_seq).toBe(9)
    }),
  )

  it.effect("advancing a session without a snapshot needs no rebuild and the first resolve builds v1", () =>
    Effect.gen(function* () {
      const sessionID = SessionSchema.ID.make("ses_advance_bare")
      const { db } = yield* setup(sessionID)
      yield* db
        .insert(InstructionStateTable)
        .values({
          session_id: sessionID,
          epoch_start: 4,
          through_seq: 6,
          initial_values: { a: Instructions.hash("h1") },
          current_values: { a: Instructions.hash("h2") },
        })
        .run()
        .pipe(Effect.orDie)

      const advanced = yield* SessionContextSnapshot.advance(db, sessionID)
      // Nothing is stored yet: the ledger settles and the first resolve builds v1 on demand.
      expect(advanced).toEqual({ version: 1, reason: "initial", settled: ["a"], rebuiltAt: "not-needed" })
      expect(yield* snapshotRow(db, sessionID)).toBeUndefined()

      const parts = live("first instructions")
      const resolved = yield* SessionContextSnapshot.resolve(db, {
        sessionID,
        baselineEpoch: 4, modelID: "test/test-model",
        agentID: "build",
        tools: [],
        live: parts,
      })
      expect(resolved.rebuilt).toBe(true)
      expect(resolved.version).toBe(1)
      expect(resolved.reason).toBe("initial")
      expect(resolved.parts).toEqual(parts)
    }),
  )

  it.effect("two back-to-back advances stay idempotent on the flag and rebake exactly once", () =>
    Effect.gen(function* () {
      const sessionID = SessionSchema.ID.make("ses_advance_double")
      const { db } = yield* setup(sessionID)
      yield* InstructionState.initialize(db, sessionID, 2, {})
      yield* SessionContextSnapshot.resolve(db, {
        sessionID,
        baselineEpoch: 2, modelID: "test/test-model",
        agentID: "build",
        tools: [],
        live: live("project instructions"),
      })
      yield* SessionContextSnapshot.resolve(db, {
        sessionID,
        baselineEpoch: 2, modelID: "test/test-model",
        agentID: "plan",
        tools: [],
        live: live("planning instructions"),
      })

      const first = yield* SessionContextSnapshot.advance(db, sessionID)
      const second = yield* SessionContextSnapshot.advance(db, sessionID)
      // Because the stored row is only flagged, never bumped, the second preview recomputes
      // from the same v2 line: both advances preview v3. The user pressing twice collapses
      // into a single break, which is exactly what the pending flag is for.
      expect(first).toEqual(second)
      expect(second).toMatchObject({ version: 3, reason: "advance", rebuiltAt: "pending" })

      const flagged = yield* snapshotRow(db, sessionID)
      expect(flagged?.version).toBe(2)
      expect(flagged?.pending_advance).toBe(true)

      const resolved = yield* SessionContextSnapshot.resolve(db, {
        sessionID,
        baselineEpoch: 2, modelID: "test/test-model",
        agentID: "plan",
        tools: [],
        live: live("refreshed instructions"),
      })
      expect(resolved.rebuilt).toBe(true)
      expect(resolved.version).toBe(second.version)
      expect(resolved.reason).toBe("advance")
    }),
  )
})
