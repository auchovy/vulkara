export * as SessionContextSnapshot from "./context-snapshot.js"

import { eq } from "drizzle-orm"
// PMT ISSUE [261226]: 双时钟与谱系删除后，快照只依赖统一报告、预算与装配来源键。
// PMT ISSUE [261227]: 快照失效键判断、版本推进与结算键规则统一由上下文模块的 Snapshot 提供。
import { Assemble, Budget, ContextReport, Snapshot } from "@vulkara/context"
import { ToolDefinition } from "@vulkara/ai/effect"
import { DateTime, Effect, Option, Schema } from "effect"
import type { VolatilePart } from "@vulkara/context"
import type { Database } from "../database/database.js"
import { SessionSchema } from "./schema.js"
import { ContextSnapshotTable, InstructionBlobTable, InstructionStateTable } from "./sql.js"
import { SessionHistory } from "./history.js"
import { replays } from "./runner/to-llm-message.js"
import { Instructions } from "../instructions/index.js"
import type { SessionMessage } from "./message.js"

type DatabaseService = Database.Interface["db"]
/** The write surface the snapshot helpers need; a transaction handle satisfies it too. */
type Writer = Pick<DatabaseService, "insert" | "update">

/**
 * The Step records its sources as `metadata.context`, which is the flat source array — not the
 * `{ context: { sources } }` envelope the system part carries internally. Decoding the envelope
 * against a stored message always failed, so every live layer read as empty.
 */
// PMT ISSUE [261226]: 读取 Step 上报来源时直接复用 ContextReport.Record，避免与统一统计类型漂移。
const SentContext = Schema.Struct({
  context: Schema.Array(ContextReport.Record),
})

/** One of the four volatile system-prefix segments captured at build time. */
// PMT ISSUE [261226]: 易变段类型改由统一上下文模块提供，这里仅保留兼容导出。
export type { VolatilePart } from "@vulkara/context"

const ReasonSchema = Schema.Literals(["initial", "advance", "compaction"])
// PMT ISSUE [261226]: 重建原因只有初始、手动推进、压缩三种；删除 epoch/parentVersion 双时钟。
// PMT ISSUE [261227]: 保留可命名的本文字面量联合，避免导出类型引用 context 内部名称触发 TS2883。
export type RebuildReason = typeof ReasonSchema.Type

export interface Resolved {
  readonly parts: ReadonlyArray<VolatilePart>
  // PMT ISSUE [261226]: 清理旧的层级编号注释，直接说明冻结的工具声明。
  /** Tool declarations frozen with the prefix (see `ContextSnapshotTable.tools`). */
  readonly tools: ReadonlyArray<ToolDefinition>
  // PMT ISSUE [261226]: 用单一自增版本和重建原因替代双时钟。
  readonly version: number
  readonly reason: RebuildReason
  readonly rebuilt: boolean
}

export interface AdvanceResult {
  readonly version: number
  readonly reason: RebuildReason
  readonly settled: ReadonlyArray<string>
  readonly rebuiltAt: "pending" | "not-needed"
}

interface ResolveInput {
  readonly sessionID: SessionSchema.ID
  readonly baselineEpoch: number
  readonly agentID: string
  /** Catalog model composite (`provider/id`): switching model rebakes the family-resolved agent part. */
  readonly modelID: string
  /** Live tool declarations; adopted only when this resolve rebuilds the snapshot. */
  readonly tools: ReadonlyArray<ToolDefinition>
  readonly live: ReadonlyArray<VolatilePart>
  /**
   * The epoch instruction baseline, as `InstructionState.initial` rendered it. Frozen with the rest of
   * the prefix: a compaction rebakes it, which is the only time it changes.
   */
  readonly baseline?: ReadonlyArray<Instructions.Rendered>
}

const VolatilePartSchema = Schema.Struct({
  kind: Schema.Literals(["agent", "identity", "project", "session"]),
  text: Schema.String,
})
const StoredPartsSchema = Schema.Struct({
  parts: Schema.Array(VolatilePartSchema),
})
const StoredBaselineSchema = Schema.Struct({
  kind: Schema.String,
  source: Schema.String,
  bytes: Schema.Number,
  text: Schema.String,
})

/**
 * Freezes the volatile system-prefix segments per session. While the invalidation keys
 * (instruction epoch baseline, agent, model and the agent system prompt) hold and no manual
 * advance is pending, the stored bytes are returned verbatim and `input.live` is ignored, keeping
 * the prompt cache prefix stable across steps. A pending advance is treated as a miss: the rebake
 * deferred by {@link advance} happens here, where the live parts are already in hand.
 */
export const resolve = Effect.fn("SessionContextSnapshot.resolve")(function* (
  db: DatabaseService,
  input: ResolveInput,
) {
  // PMT [261231]: 读取旧快照与重建写入放在同一事务里，避免并发 resolve 基于同一旧版本重复重建。
  return yield* db.transaction((tx) =>
    Effect.gen(function* () {
      const row = yield* tx
        .select()
        .from(ContextSnapshotTable)
        .where(eq(ContextSnapshotTable.session_id, input.sessionID))
        .get()
        .pipe(Effect.orDie)
      if (!row) {
        // PMT ISSUE [261226]: 首次建快照固定为 v1，原因为 initial。
        const next = Snapshot.initial
        yield* store(tx, input, next)
        return { parts: input.live, tools: input.tools, ...next, rebuilt: true }
      }
      const storedParts = yield* requireParts(row.parts)
      const storedAgent = storedParts.find((part) => part.kind === "agent")?.text
      const liveAgent = input.live.find((part) => part.kind === "agent")?.text
      // The agent part carries the app's system prompt; a new build's prompt must not stay frozen behind an old
      // snapshot until compaction or a manual advance.
      // PMT ISSUE [261227]: 失效键比较与下一版本由上下文模块的 Snapshot.resolve 决定，core 只读写数据库行。
      const outcome = Snapshot.resolve(
        {
          baselineEpoch: row.baseline_epoch,
          agentID: row.agent_id,
          modelID: row.model_id,
          pendingAdvance: row.pending_advance,
          version: row.version,
          reason: yield* requireReason(row.reason),
          storedAgentText: storedAgent,
          storedTools: row.tools.length,
        },
        {
          baselineEpoch: input.baselineEpoch,
          agentID: input.agentID,
          modelID: input.modelID,
          liveAgentText: liveAgent,
          liveTools: input.tools.length,
        },
      )
      // PMT ISSUE [261227]: 显式收窄为本地 RebuildReason，避免推断类型跨包引用 context 内部类型名。
      const reason: RebuildReason = outcome.reason
      if (!outcome.rebuilt)
        return {
          parts: storedParts,
          tools: yield* requireTools(row.tools),
          // PMT ISSUE [261226]: 命中时回放存储的版本与原因。
          version: outcome.version,
          reason,
          rebuilt: false,
        }
      // A pending advance keeps the epoch key, so it joins the agent and model switches in the "advance" bucket.
      // PMT ISSUE [261226]: 每次重建版本 +1，原因只区分压缩重建与其余失效。
      const next: { readonly version: number; readonly reason: RebuildReason } = { version: outcome.version, reason }
      yield* store(tx, input, next)
      return { parts: input.live, tools: input.tools, ...next, rebuilt: true }
    }),
  ).pipe(Effect.orDie)
})

/**
 * Reads the stored snapshot and the live layer occupancy for the context panel.
 * Nothing here writes: a session without a snapshot reports `snapshot: null` instead of building one,
 * because opening a panel must never move the prompt prefix.
 *
 * Every layer reports the text it actually contributes to the request, so the panel can show the
 * assembly rather than a summary of it.
 */
export const inspect = Effect.fn("SessionContextSnapshot.inspect")(function* (
  db: DatabaseService,
  sessionID: SessionSchema.ID,
) {
  const row = yield* db
    .select()
    .from(ContextSnapshotTable)
    .where(eq(ContextSnapshotTable.session_id, sessionID))
    .get()
    .pipe(Effect.orDie)
  const state = yield* db
    .select()
    .from(InstructionStateTable)
    .where(eq(InstructionStateTable.session_id, sessionID))
    .get()
    .pipe(Effect.orDie)
  // PMT ISSUE [261226]: 清理旧的层级编号注释。
  // The durable transcript from the newest compaction on — the same rows the next request rewrites.
  const history = yield* SessionHistory.load(db, sessionID, "latest")
  // History is grouped by the user message that opened the turn, and only rows that actually produce
  // request content are listed: these are the bytes the model reads, not the wider durable log.
  const turns = history
    .filter((message) => replays(message))
    .reduce<Array<{ id: string; label: string; started: number; messages: Array<{ type: string; id: string; text: string }> }>>(
      (groups, message) => {
        const entry = { type: message.type, id: message.id, text: messageText(message) }
        if (message.type === "user") {
          groups.push({
            id: message.id,
            label: message.text || `[${message.type}]`,
            started: DateTime.toEpochMillis(message.time.created),
            messages: [entry],
          })
          return groups
        }
        const current = groups.at(-1)
        // Rows before the first user message (a checkpoint, a system notice) form their own group.
        if (!current) {
          groups.push({ id: message.id, label: entry.text, started: DateTime.toEpochMillis(message.time.created), messages: [entry] })
          return groups
        }
        current.messages.push(entry)
        return groups
      },
      [],
    )
  // The last request that actually went out. Every system part and hook injection reported its
  // sources into the Step, so this is the real occupancy rather than a re-derivation of it.
  const sent = history.reduce<ReadonlyArray<ContextReport.Record>>((found, message) => {
    const decoded = Option.getOrUndefined(Schema.decodeUnknownOption(SentContext)(message.metadata))
    return decoded === undefined ? found : decoded.context
  }, [])
  return {
    snapshot: row
      ? {
          // PMT ISSUE [261226]: 报告只保留版本号与重建原因，不再暴露双时钟与谱系。
          version: row.version,
          reason: yield* requireReason(row.reason),
          baselineEpoch: row.baseline_epoch,
          agentID: row.agent_id,
          modelID: row.model_id,
          pendingAdvance: row.pending_advance,
          layers: parts(row.parts),
          // PMT ISSUE [261226]: 清理旧的层级编号注释。
          // The epoch baseline never enters `parts`: those four volatile segments are only the
          // sections with no other frozen home. It is frozen here at bake time instead of
          // re-rendered on read, which would replay every instruction source — MCP flush
          // included — just to open a view.
          baseline: storedBaseline(row.baseline),
          tools: tools(row.tools),
        }
      : null,
    history: [...turns].reverse(),
    // The pending state declarations, keyed, with the value each source currently holds. The key
    // alone tells a reader that something changed without saying what, which is the one question the
    // panel exists to answer, so the current value is resolved from the instruction blob table.
    notice: state
      ? yield* Effect.forEach(
          [
            ...new Set([...Object.keys(state.initial_values), ...Object.keys(state.current_values)]),
          ].filter((key) => state.initial_values[key] !== state.current_values[key]),
          (key) => {
            const hash = state.current_values[key]
            if (hash === undefined)
              return Effect.succeed({ key, text: "removed", bytes: 7 })
            return Effect.gen(function* () {
              const blob = yield* db
                .select({ value: InstructionBlobTable.value })
                .from(InstructionBlobTable)
                .where(eq(InstructionBlobTable.hash, hash))
                .get()
                .pipe(Effect.orDie)
              // A blob that no longer decodes is still a pending change; name the key without inventing text.
              // The stored value is JSON — a Code Mode catalog object, a skill list — so it is rendered as
              // such: `String(value)` on an object is the literal text "[object Object]", which is what the
              // panel was showing for every structured instruction notice source.
              const text = blob === undefined ? "unavailable" : JSON.stringify(blob.value, undefined, 2)
              // PMT ISSUE [261226]: 所有统计行统一使用 Budget.measureBytes 的 UTF-8 口径。
              return { key, text, bytes: Budget.measureBytes(text) }
            })
          },
        )
      : [],
    // Sources the last request appended outside the frozen system segment, read from the request itself
    // rather than re-derived. The frozen segments already have a home in the snapshot, so their keys are
    // excluded here and only what the request added on top survives.
    // PMT ISSUE [261226]: 动态来源折叠口径统一由 ContextReport.dynamic 提供。
    dynamic: ContextReport.dynamic(
      sent,
      new Set([
        ...parts(row?.parts).map((part) => part.source),
        ...storedBaseline(row?.baseline).map((entry) => entry.source),
      ]),
    ),
    // PMT ISSUE [261226]: 检查结果按统一 ContextReport.Info 校验，与协议和面板同源。
  } satisfies ContextReport.Info
})

/** Readable text of one durable message, for the panel's history list — the same bytes the model reads. */
const messageText = (message: SessionMessage.Info): string => {
  if (message.type === "user" || message.type === "synthetic" || message.type === "skill" || message.type === "system")
    return message.text
  // A shell result reaches the model wrapped in this prompt, not as the bare command.
  if (message.type === "shell")
    return `The user ran the following shell command:\n\nCommand:\n${message.command}\n\nOutput:\n${message.output?.output ?? ""}`
  if (message.type === "assistant")
    return message.content
      .map((part) => {
        if (part.type === "tool") return toolText(part)
        return part.text
      })
      .filter((text) => text !== "")
      .join("\n\n")
  // Compaction replays as the checkpoint block rather than a one-word label.
  if (message.type === "compaction") return message.status === "completed" ? message.summary : ""
  return ""
}

/**
 * One tool part as the model sees it: the call with its real input, then the real result or error.
 * Nothing is summarized — a label like "[tool shell completed]" would show the reader something the
 * model never receives.
 */
const toolText = (part: SessionMessage.AssistantTool): string => {
  const call = `Tool call: ${part.name}\n${JSON.stringify(part.state.status === "streaming" ? part.state.input : part.state.input, null, 2)}`
  if (part.executed !== true) return call
  if (part.state.status === "completed") {
    const content = part.state.content
      .map((item) => (item.type === "text" ? item.text : `[${item.type} ${item.uri ?? item.mime ?? ""}]`))
      .join("\n")
    return `${call}\n\nTool result:\n${content}`
  }
  if (part.state.status === "error") return `${call}\n\nTool error:\n${part.state.error.message}`
  return call
}

/**
 * The baseline frozen at bake time, in the shape the panel lists. It is part of the frozen system segment,
 * so every rendered source belongs here.
 */
const baselineRows = (rendered: ReadonlyArray<Instructions.Rendered> = []) =>
  rendered.map((source) => ({
    kind: "baseline",
    source: source.key,
    // PMT ISSUE [261226]: 基线行尺寸统一使用 Budget.measureBytes。
    bytes: Budget.measureBytes(source.text),
    text: source.text,
  }))

const decodeStoredBaseline = Schema.decodeUnknownOption(Schema.Array(StoredBaselineSchema))

const storedBaseline = (value: unknown) => Option.getOrUndefined(decodeStoredBaseline(value)) ?? []

/**
 * The request-audit source key of one frozen volatile segment. The panel and the Step's own audit
 * have to agree on the name for the same bytes, so the mapping lives in the unified assembly module
 * rather than being re-derived per reader.
 */
// PMT ISSUE [261226]: 冻结节来源键统一取自 ContextAssemble，避免与请求组装各自维护一份映射。
export const partSourceKey = (kind: VolatilePart["kind"]) => Assemble.frozenSourceKey(kind)

/** Volatile frozen segments as the panel lists them. */
const parts = (value: unknown) =>
  Option.getOrUndefined(decodeStoredParts(value))?.parts.map((part) => ({
    kind: part.kind,
    source: partSourceKey(part.kind),
    // PMT ISSUE [261226]: 易变段行尺寸统一使用 Budget.measureBytes。
    bytes: Budget.measureBytes(part.text),
    text: part.text,
  })) ?? []

/** Tool declarations as the panel lists them: the advertised name and its serialized schema size. */
const tools = (value: unknown) =>
  Option.getOrUndefined(decodeStoredTools(value))?.map((tool) => ({
    name: tool.name,
    // PMT ISSUE [261226]: 工具声明尺寸统一使用 Budget.measureBytes。
    bytes: Budget.measureBytes(JSON.stringify(tool.inputSchema)),
    source: "tool-registry",
  })) ?? []

/**
 * Manual advance: the user explicitly commits the pending instruction changes. Settles the
 * ledger (`initial_values = current_values`) without touching `epoch_start`, then flags the stored
 * snapshot so the rebake happens on the next resolve, where the live parts are already in hand.
 * The returned version is a preview: the stored row is left unbumped, so the deferred rebuild
 * writes exactly these coordinates.
 */
export const advance = Effect.fn("SessionContextSnapshot.advance")(function* (
  db: DatabaseService,
  sessionID: SessionSchema.ID,
) {
  return yield* db
    .transaction((tx) =>
      Effect.gen(function* () {
        const state = yield* tx
          .select()
          .from(InstructionStateTable)
          .where(eq(InstructionStateTable.session_id, sessionID))
          .get()
          .pipe(Effect.orDie)
        const settled = yield* settleLedger(tx, sessionID, state)
        const row = yield* tx
          .select()
          .from(ContextSnapshotTable)
          .where(eq(ContextSnapshotTable.session_id, sessionID))
          .get()
          .pipe(Effect.orDie)
        // Without a snapshot there is nothing to flag: the next resolve builds v1 lazily anyway.
        // PMT ISSUE [261226]: 删除双时钟后，advance 预览的是快照的下一个版本。
        // PMT ISSUE [261227]: 推进后的版本与原因规则统一由上下文模块的 Snapshot.advancePreview 提供。
        const preview: Omit<AdvanceResult, "settled"> = Snapshot.advancePreview(row?.version)
        if (!row) return { ...preview, settled } satisfies AdvanceResult
        yield* tx
          .update(ContextSnapshotTable)
          .set({ pending_advance: true })
          .where(eq(ContextSnapshotTable.session_id, sessionID))
          .run()
          .pipe(Effect.orDie)
        return { ...preview, settled } satisfies AdvanceResult
      }),
    )
    .pipe(Effect.orDie)
})

/**
 * Net per-key diff between the epoch baseline and the current values — the keys the
 * advance takes effect on — then rewrites the baseline to current. `epoch_start` stays.
 */
const settleLedger = Effect.fnUntraced(function* (
  db: Writer,
  sessionID: SessionSchema.ID,
  state: typeof InstructionStateTable.$inferSelect | undefined,
) {
  if (!state) return []
  // PMT ISSUE [261227]: 结算键差异规则由上下文模块提供。
  const settled = Snapshot.settledKeys(state.initial_values, state.current_values)
  yield* db
    .update(InstructionStateTable)
    .set({
      initial_values: state.current_values,
      // A rebake folds the live values into the new baseline, so they are also what the model has been
      // told: leaving the previous watermark behind would make the settled diff reappear as a notice.
      notified_values: state.current_values,
    })
    .where(eq(InstructionStateTable.session_id, sessionID))
    .run()
    .pipe(Effect.orDie)
  return settled
})

const store = Effect.fnUntraced(function* (
  db: Writer,
  input: ResolveInput,
  next: { readonly version: number; readonly reason: RebuildReason },
) {
  const parts = yield* requireLive(input.live)
  const values = {
    // PMT ISSUE [261226]: 快照表只记录版本号、重建原因与真实失效键，不再写谱系归档。
    version: next.version,
    reason: next.reason,
    baseline_epoch: input.baselineEpoch,
    agent_id: input.agentID,
    model_id: input.modelID,
    // Writing the rebake is what consumes a pending advance flag.
    pending_advance: false,
    parts: { parts },
    tools: input.tools,
    baseline: baselineRows(input.baseline ?? []),
  }
  yield* db
    .insert(ContextSnapshotTable)
    .values({ session_id: input.sessionID, ...values })
    .onConflictDoUpdate({ target: ContextSnapshotTable.session_id, set: values })
    .run()
    .pipe(Effect.orDie)
})

const decodeStoredParts = Schema.decodeUnknownOption(StoredPartsSchema)
const decodeStoredTools = Schema.decodeUnknownOption(Schema.Array(ToolDefinition))
const decodeReason = Schema.decodeUnknownOption(ReasonSchema)
const decodeLiveParts = Schema.decodeUnknownOption(Schema.Array(VolatilePartSchema))

const requireReason = (value: string) =>
  Effect.gen(function* () {
    return yield* orDie("reason", decodeReason(value), value)
  })

const requireParts = (value: unknown) =>
  Effect.gen(function* () {
    return (yield* orDie("parts", decodeStoredParts(value), value)).parts
  })

const requireTools = (value: unknown) =>
  Effect.gen(function* () {
    return yield* orDie("tools", decodeStoredTools(value), value)
  })

const requireLive = (live: ReadonlyArray<VolatilePart>) =>
  Effect.gen(function* () {
    return yield* orDie("live parts", decodeLiveParts(live), live)
  })

function orDie<A>(label: string, decoded: Option.Option<A>, value: unknown) {
  return Effect.gen(function* () {
    if (Option.isSome(decoded)) return decoded.value
    return yield* Effect.die(new Error(`Corrupt context snapshot ${label}: ${JSON.stringify(value)}`))
  })
}
