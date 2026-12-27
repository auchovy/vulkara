export * as MemoryService from "./service.js"

import {
  DEFAULT_SETTINGS,
  createSubsystem,
  resolveSettings,
  type Settings,
  type Store,
  type Subsystem,
  type TurnDecision,
} from "@vulkara/memory"
import { ConfigMemory } from "@vulkara/schema/config/memory"
import { Cause, Context, Effect, Layer } from "effect"
import { makeLocationNode } from "@vulkara/util/effect/app-node"
import { Config } from "../config.js"
import { Database } from "../database/database.js"
import { KV } from "../kv.js"
import { MemoryEmbedding } from "./embedding.js"
import { migrateKv } from "./migrate.js"
import { createSqlStore, absentIDs, detailsOf, insertTurnLog, topicsOf, type MemoryDetails } from "./store.js"

/**
 * The Effect service that wires the `@vulkara/memory` decision core to the host: the SQL store
 * over the backend's main database, the optional llama-server embedder, and the one-time import
 * of the legacy kv entries. Everything it decides — channels, thresholds, rendering — lives in
 * the subsystem; this layer only provides its ports and its lifecycle.
 */
export interface Interface {
  readonly subsystem: Subsystem
  readonly store: Store
  readonly settings: Settings
  /** Whether the vector channel booted; false means trigger + lexical only. */
  readonly vectorChannel: boolean
  /**
   * Which of `ids` are gone, in one query.
   *
   * Only reads. A caller that folded these memories into its own transcript needs to know when one stops
   * being retrievable — "not in this retrieval" is relevance, not deletion, so the question has to be asked
   * of the store itself. An id is gone when it has no active row left: `remove` deletes the rows, and a
   * `supersede` that pointed the id at a replacement retires it the same way the retrieval rules do.
   */
  readonly absent: (ids: readonly string[]) => Effect.Effect<ReadonlyArray<string>>
  /**
   * The exact surface forms that pull each of `ids` into a turn, keyed by id.
   *
   * This is what a settled memory is filed under. `topic` in the transcript has to be the word the user
   * actually says — that is how a later turn finds the record by matching what was typed, and it is the same
   * string the trigger channel already uses to retrieve it.
   */
  readonly topics: (ids: readonly string[]) => Effect.Effect<ReadonlyMap<string, ReadonlyArray<string>>>
  /**
   * The active body, tags and scope of `ids`, keyed by id.
   *
   * A settled row states a memory in the transcript; the reader needs the memory itself — its body as
   * markdown, its tags and where it applies — not just the id the block carried.
   */
  readonly details: (ids: readonly string[]) => Effect.Effect<ReadonlyMap<string, MemoryDetails>>
  /** One `memory_log` row per real retrieval; never fails the caller. */
  readonly logTurn: (decision: TurnDecision, sessionID: string | undefined) => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@vulkara/kernel/MemoryService") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const kv = yield* KV.Service
    const config = yield* Config.Service
    const store = createSqlStore(db)

    // The runtime is shared by every Location, by knowledge and by the server's own boot step, and it
    // belongs to the process. This layer is rebuilt whenever a Location is evicted or reopened, so it
    // must never stop the server: doing that killed the vector channel out from under everyone else.
    const embedding = yield* Effect.tryPromise(() => MemoryEmbedding.ensureEmbedder()).pipe(
      Effect.catchCause((cause) =>
        Effect.logError("memory embedding unavailable; vector channel disabled", { cause: Cause.pretty(cause) }).pipe(
          Effect.as(undefined),
        ),
      ),
    )

    const settings = fromConfig(Config.latest(config.snapshot(), "memory"))
    const subsystem = createSubsystem({
      store,
      embedder: embedding?.embedder,
      settings,
      clock: () => new Date().toISOString(),
    })

    // The kv import runs once per boot. Ids carry over, so a half-applied import finishes on the
    // next one; failures only warn because the old kernel's rows remain readable by the migrator
    // even while the tools already write to SQL.
    yield* migrateKv(kv, store, db).pipe(
      Effect.tap((result) =>
        Effect.logInfo("memory kv import", { imported: result.imported, skipped: result.skipped }),
      ),
      Effect.catchCause((cause) => Effect.logWarning("memory kv import failed", { cause: Cause.pretty(cause) })),
    )

    return {
      subsystem,
      store,
      settings,
      vectorChannel: embedding !== undefined,
      absent: (ids) => absentIDs(db, ids).pipe(Effect.orDie),
      topics: (ids) => topicsOf(db, ids).pipe(Effect.orDie),
      details: (ids) => detailsOf(db, ids).pipe(Effect.orDie),
      logTurn: (decision, sessionID) =>
        Effect.tryPromise(() => insertTurnLog(db, decision, sessionID)).pipe(
          Effect.catch((cause) => Effect.logWarning("memory turn log failed", { cause })),
        ),
    }
  }),
)

export const node = makeLocationNode({ service: Service, layer, deps: [Database.node, KV.node, Config.node] })

/**
 * Maps the user-facing config onto subsystem settings. The config's `vector` mode is the
 * subsystem's `trigger+vector`: a semantic hit never rides a request without the exact-trigger
 * channel that precedes it. `ConfigNormalize` has already turned a legacy boolean into one of
 * the three modes by the time it reaches here.
 */
function fromConfig(info: ConfigMemory.Info | undefined): Settings {
  return resolveSettings({
    ...DEFAULT_SETTINGS,
    inject: info?.auto_inject === "off" ? "off" : info?.auto_inject === "trigger" ? "trigger" : "trigger+vector",
    maxInjectedChars: info?.max_injected_chars,
    maxEntries: info?.max_entries,
  })
}
