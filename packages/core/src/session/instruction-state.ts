export * as InstructionState from "./instruction-state.js"

import { and, eq, gte, inArray, sql } from "drizzle-orm"
// PMT ISSUE [261227]: 通知差异、按来源渲染与通知序号规则统一由上下文模块提供。
import { Notices } from "@vulkara/context"
import { Effect, Option, Schema } from "effect"
import type { Database } from "../database/database.js"
import type { Bus } from "../bus.js"
import { Instructions } from "../instructions/index.js"
import { SessionEvent } from "./event.js"
import { SessionSchema } from "./schema.js"
import { InstructionBlobTable, InstructionStateTable } from "./sql.js"

type DatabaseService = Database.Interface["db"]

export interface Observation extends Instructions.Admission {
  readonly sessionID: SessionSchema.ID
  readonly initial: boolean
  readonly previous: Instructions.Values
  readonly current: Instructions.Values
}

export const observe = Effect.fn("InstructionState.observe")(function* (
  db: DatabaseService,
  instructions: Instructions.List,
  sessionID: SessionSchema.ID,
): Effect.fn.Return<Observation, Instructions.InitializationBlocked> {
  const [observed, stored] = yield* Effect.all([Instructions.read(instructions), find(db, sessionID)], {
    concurrency: "unbounded",
  })
  const result = yield* observeAgainst(observed, stored?.current_values)
  return {
    sessionID,
    initial: !stored,
    previous: stored?.current_values ?? {},
    ...result,
  }
})

export const commit = Effect.fn("InstructionState.commit")(function* (
  db: DatabaseService,
  bus: Bus.Interface,
  observation: Observation,
) {
  if (!observation.initial && Object.keys(observation.delta).length === 0) return
  // The event is a ledger delta only. The rendered narrative is no longer frozen here: L4
  // recomputes the net baseline-to-current diff from the ledger at assembly time, replacing
  // the old append-only timeline injection.
  yield* bus.publish(
    SessionEvent.InstructionsUpdated,
    {
      sessionID: observation.sessionID,
      delta: observation.delta,
    },
    {
      // Initial sync establishes the baseline; unlike later deltas it is not chronological history.
      ...(observation.initial ? { metadata: { instructions: { initial: true } } } : {}),
      commit: () => insertBlobs(db, observation.blobs),
    },
  )
})

export const prepare = Effect.fn("InstructionState.prepare")(function* (
  db: DatabaseService,
  bus: Bus.Interface,
  instructions: Instructions.List,
  sessionID: SessionSchema.ID,
) {
  yield* commit(db, bus, yield* observe(db, instructions, sessionID))
})

export const apply = Effect.fn("InstructionState.apply")(function* (
  db: DatabaseService,
  sessionID: SessionSchema.ID,
  seq: number,
  delta: Instructions.Delta,
) {
  const stored = yield* find(db, sessionID)
  const current = Instructions.applyHashDelta(stored?.current_values ?? {}, delta)
  if (!stored) return yield* initialize(db, sessionID, seq, current)
  yield* db
    .update(InstructionStateTable)
    .set({ through_seq: seq, current_values: current })
    .where(eq(InstructionStateTable.session_id, sessionID))
    .run()
    .pipe(Effect.orDie)
})

export const initialize = Effect.fn("InstructionState.initialize")(function* (
  db: DatabaseService,
  sessionID: SessionSchema.ID,
  seq: number,
  values: Instructions.Values,
) {
  yield* db
    .insert(InstructionStateTable)
    .values({
      session_id: sessionID,
      epoch_start: seq,
      through_seq: seq,
      initial_values: values,
      current_values: values,
      // A fresh session's first baseline is what its first request carries, so nothing is outstanding.
      notified_values: values,
    })
    .onConflictDoNothing()
    .run()
    .pipe(Effect.orDie)
})

export const advanceEpoch = Effect.fn("InstructionState.advanceEpoch")(function* (
  db: DatabaseService,
  sessionID: SessionSchema.ID,
  epochStart: number,
) {
  yield* db
    .update(InstructionStateTable)
    .set({
      epoch_start: epochStart,
      through_seq: epochStart,
      initial_values: sql`${InstructionStateTable.current_values}`,
    })
    .where(eq(InstructionStateTable.session_id, sessionID))
    .run()
    .pipe(Effect.orDie)
})

/**
 * Clears the fold only when a committed revert removed an update or the epoch start. Otherwise the
 * fold still matches the surviving history, and keeping its baseline keeps the prompt cache.
 */
export const rewind = Effect.fn("InstructionState.rewind")(function* (
  db: DatabaseService,
  sessionID: SessionSchema.ID,
  boundary: number,
) {
  yield* db
    .delete(InstructionStateTable)
    .where(and(eq(InstructionStateTable.session_id, sessionID), gte(InstructionStateTable.through_seq, boundary)))
    .run()
    .pipe(Effect.orDie)
})

/** Renders the epoch baseline shown at the start of every model request. */
export const initial = Effect.fn("InstructionState.initial")(function* (
  db: DatabaseService,
  sessionID: SessionSchema.ID,
  instructions: Instructions.List,
) {
  const state = yield* find(db, sessionID)
  if (!state) return yield* Effect.die(new Error(`Instruction state not found during assembly: ${sessionID}`))
  const blobs = yield* loadBlobs(db, Object.values(state.initial_values))
  return Instructions.renderInitial(instructions, dereference(state.initial_values, blobs))
})

/** The current instruction values, used to seed a fork's baseline. */
export const current = Effect.fn("InstructionState.current")(function* (
  db: DatabaseService,
  sessionID: SessionSchema.ID,
) {
  return (yield* find(db, sessionID))?.current_values
})

/** A rendered notice, keyed and sequenced so the model can tell which statement for that key is newest. */
export interface Notice {
  readonly key: Instructions.Key
  readonly text: string
  /** The `seq` this notice will carry once shipped; undefined for a preview that never reaches a provider. */
  readonly seq?: number
}

/**
 * L4 notices for the in-flight version, as the diff between what the model has already been told and the
 * current instruction values.
 *
 * The baseline (`initial_values`) is the wrong side of this comparison. It stays fixed until the next
 * compaction, so a source that changed once differed from it on every following step, and its notice rode
 * the tail of every request — measured on one session, the Code Mode catalog's 9.3 KB was restated on 10
 * consecutive steps. A notice is a statement the model has now read, so `notified_values` records what was
 * sent and the diff starts from there.
 *
 * Settlement is written back by the caller that actually ships the notice (see `markNotified`), so a step
 * that never reaches the provider does not consume it.
 */
export const notices = Effect.fn("InstructionState.notices")(function* (
  db: DatabaseService,
  sessionID: SessionSchema.ID,
  instructions: Instructions.List,
) {
  const state = yield* find(db, sessionID)
  if (!state) return []
  const changed = Notices.changedKeys(state.notified_values, state.current_values)
  if (changed.length === 0) return []
  const referenced = changed
    .flatMap((key) => [state.notified_values[key], state.current_values[key]])
    .filter((hash): hash is Instructions.Hash => hash !== undefined)
  const blobs = yield* loadBlobs(db, referenced)
  const previous: Record<string, Schema.Json> = {}
  const delta: Record<string, Option.Option<Schema.Json>> = {}
  for (const key of changed) {
    const before = state.notified_values[key]
    const after = state.current_values[key]
    if (before !== undefined) previous[key] = requireBlob(blobs, before)
    delta[key] = after === undefined ? Option.none() : Option.some(requireBlob(blobs, after))
  }
  // Per-source rendering: each notice keeps its key and its per-key sequence so the model can tell
  // which statement for a key is newest.
  // PMT ISSUE [261227]: 差异计算与来源渲染由上下文模块完成，core 只负责从 blob 表还原前后值。
  const rendered: ReadonlyArray<Instructions.Rendered & { readonly seq: number }> = Notices.notices({
    sources: instructions,
    previous,
    delta,
    seq: state.notice_seq ?? {},
  })
  return rendered
})

/**
 * Records that the current instruction values have been announced, so the next assembly's notice diff
 * starts from them. Called by the step that actually ships the notices: a step that fails before its
 * request reaches the provider must not consume them, or the model never learns what changed.
 *
 * `keys` are the notices that actually reached history; each one advances its own sequence. A key whose
 * source rendered no text consumes nothing.
 */
export const markNotified = Effect.fn("InstructionState.markNotified")(function* (
  db: DatabaseService,
  sessionID: SessionSchema.ID,
  keys: ReadonlyArray<string>,
) {
  const state = yield* find(db, sessionID)
  if (!state) return
  // PMT ISSUE [261227]: 通知序号推进规则由上下文模块提供。
  const seq = Notices.nextSeq(state.notice_seq ?? {}, keys)
  yield* db
    .update(InstructionStateTable)
    .set({ notified_values: state.current_values, notice_seq: seq })
    .where(eq(InstructionStateTable.session_id, sessionID))
    .run()
    .pipe(Effect.orDie)
})

/**
 * Records one source value the model has already been shown outside the instruction pipeline, such as a
 * tool result that returned a server's instructions verbatim. Both sides move together: `current_values`
 * so the next observation sees no delta, and `notified_values` so the text is not restated as a notice.
 * Without this the loaded text would arrive twice — once from the tool and once from the ledger.
 */
export const recordValue = Effect.fn("InstructionState.recordValue")(function* (
  db: DatabaseService,
  sessionID: SessionSchema.ID,
  key: string,
  value: Schema.Json,
) {
  const state = yield* find(db, sessionID)
  if (!state) return
  const hash = Instructions.hash(value)
  yield* insertBlobs(db, { [hash]: value })
  yield* db
    .update(InstructionStateTable)
    .set({
      current_values: { ...state.current_values, [key]: hash },
      notified_values: { ...state.notified_values, [key]: hash },
    })
    .where(eq(InstructionStateTable.session_id, sessionID))
    .run()
    .pipe(Effect.orDie)
})

/** The current baseline epoch start seq, the invalidation key for the context snapshot. */
export const epochOf = Effect.fn("InstructionState.epochOf")(function* (
  db: DatabaseService,
  sessionID: SessionSchema.ID,
) {
  const row = yield* db
    .select({ epoch_start: InstructionStateTable.epoch_start })
    .from(InstructionStateTable)
    .where(eq(InstructionStateTable.session_id, sessionID))
    .get()
    .pipe(Effect.orDie)
  return row?.epoch_start
})

// PMT ISSUE [261227]: 预览同时产出按来源的通知，历史预览无需再拼接单串 `core/preview`。
const previewAssembly = Effect.fnUntraced(function* (
  db: DatabaseService,
  sessionID: SessionSchema.ID,
  instructions: Instructions.List,
  observed: Instructions.ReadResult,
) {
  const state = yield* find(db, sessionID)
  const result = yield* observeAgainst(observed, state?.current_values)
  const observedBlobs = new Map<Instructions.Hash, Schema.Json>(
    Object.entries(result.blobs).map(([hash, value]) => [Instructions.Hash.make(hash), value]),
  )
  if (!state) {
    const values = dereference(result.current, observedBlobs)
    return { initial: Instructions.renderInitial(instructions, values), update: "", notices: [] }
  }
  const stored = yield* loadBlobs(db, [...Object.values(state.initial_values), ...Object.values(state.current_values)])
  const notices: ReadonlyArray<{ readonly key: Instructions.Key; readonly text: string }> = Notices.notices({
    sources: instructions,
    previous: dereference(state.current_values, stored),
    delta: dereferenceDelta(result.delta, observedBlobs),
    seq: {},
  })
  return {
    initial: Instructions.renderInitial(instructions, dereference(state.initial_values, stored)),
    update: notices.map((notice) => notice.text).join("\n\n"),
    notices: notices.map((notice) => ({ key: notice.key, text: notice.text })),
  }
})

export const preview = Effect.fn("InstructionState.preview")(function* (
  db: DatabaseService,
  sessionID: SessionSchema.ID,
  instructions: Instructions.List,
  observed: Instructions.ReadResult,
) {
  const assembled = yield* previewAssembly(db, sessionID, instructions, observed)
  return { initial: assembled.initial, update: assembled.update }
})

export const previewNotices = Effect.fn("InstructionState.previewNotices")(function* (
  db: DatabaseService,
  sessionID: SessionSchema.ID,
  instructions: Instructions.List,
  observed: Instructions.ReadResult,
) {
  return yield* previewAssembly(db, sessionID, instructions, observed)
})

const observeAgainst = Effect.fnUntraced(function* (observed: Instructions.ReadResult, previous?: Instructions.Values) {
  const admission = yield* Instructions.diff(observed, previous)
  return {
    current: Instructions.applyHashDelta(previous ?? {}, admission.delta),
    ...admission,
  }
})

const find = Effect.fnUntraced(function* (db: DatabaseService, sessionID: SessionSchema.ID) {
  return yield* db
    .select()
    .from(InstructionStateTable)
    .where(eq(InstructionStateTable.session_id, sessionID))
    .get()
    .pipe(Effect.orDie)
})

const insertBlobs = Effect.fnUntraced(function* (db: DatabaseService, blobs: Readonly<Record<string, Schema.Json>>) {
  const rows = Object.entries(blobs).map(([hash, value]) => ({ hash: Instructions.Hash.make(hash), value }))
  if (rows.length === 0) return
  yield* db.insert(InstructionBlobTable).values(rows).onConflictDoNothing().run().pipe(Effect.orDie)
})

const loadBlobs = Effect.fnUntraced(function* (db: DatabaseService, values: ReadonlyArray<Instructions.Hash>) {
  const hashes = [...new Set(values)]
  const batches = Array.from({ length: Math.ceil(hashes.length / 500) }, (_, index) =>
    hashes.slice(index * 500, (index + 1) * 500),
  )
  const rows = (yield* Effect.forEach(
    batches,
    (batch) =>
      db.select().from(InstructionBlobTable).where(inArray(InstructionBlobTable.hash, batch)).all().pipe(Effect.orDie),
    { concurrency: 4 },
  )).flat()
  const blobs = new Map(rows.map((row) => [row.hash, row.value]))
  for (const hash of hashes) {
    if (!blobs.has(hash)) return yield* Effect.die(new Error(`Instruction blob not found: ${hash}`))
  }
  return blobs
})

function dereference(
  values: Instructions.Values,
  blobs: ReadonlyMap<Instructions.Hash, Schema.Json>,
): Readonly<Record<string, Schema.Json>> {
  return Object.fromEntries(Object.entries(values).map(([key, hash]) => [key, requireBlob(blobs, hash)]))
}

function dereferenceDelta(
  delta: Instructions.Delta,
  blobs: ReadonlyMap<Instructions.Hash, Schema.Json>,
): Readonly<Record<string, Option.Option<Schema.Json>>> {
  return Object.fromEntries(
    Object.entries(delta).map(([key, hash]) => [
      key,
      hash === "removed" ? Option.none() : Option.some(requireBlob(blobs, hash)),
    ]),
  )
}

function requireBlob(blobs: ReadonlyMap<Instructions.Hash, Schema.Json>, hash: Instructions.Hash) {
  const value = blobs.get(hash)
  if (value === undefined) throw new Error(`Instruction blob not found: ${hash}`)
  return value
}
