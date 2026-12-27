// PMT ISSUE [261226]: 统一上下文统计/查询产物，让 Step 上报、快照检查、协议线格式与上下文面板共用同一套类型与尺寸口径。

import { Schema } from "effect"
import { measureBytes } from "./budget.js"

/**
 * One record behind a source after content addressing, such as a single instruction file or a
 * retrieved memory. `bytes` is UTF-8 (the assembly metric); `chars` is kept for readers.
 */
export const RecordItem = Schema.Struct({
  name: Schema.String,
  chars: Schema.Number,
  bytes: Schema.Number,
  hash: Schema.String,
})
export type RecordItem = typeof RecordItem.Type

/** One source a Step reported: its identity and size, never its body. */
export const Record = Schema.Struct({
  key: Schema.String,
  chars: Schema.Number,
  bytes: Schema.Number,
  hash: Schema.String,
  items: Schema.optionalKey(Schema.Array(RecordItem)),
})
export type Record = typeof Record.Type

/** One record inside a rendered source, before content addressing. */
export const RenderedItem = Schema.Struct({
  name: Schema.String,
  chars: Schema.Number,
  text: Schema.String,
})
export type RenderedItem = typeof RenderedItem.Type

/** One source a request injected, with the body it contributed. */
export const Rendered = Schema.Struct({
  key: Schema.String,
  chars: Schema.Number,
  text: Schema.String,
  items: Schema.optionalKey(Schema.Array(RenderedItem)),
})
export type Rendered = typeof Rendered.Type

/** One frozen system-prefix row: a volatile part or a baseline source. */
export const Layer = Schema.Struct({
  kind: Schema.String,
  source: Schema.String,
  bytes: Schema.Number,
  text: Schema.String,
})
export type Layer = typeof Layer.Type

/** One frozen tool declaration: its advertised name and serialized schema size. */
export const Tool = Schema.Struct({
  name: Schema.String,
  bytes: Schema.Number,
  source: Schema.String,
})
export type Tool = typeof Tool.Type

/** One snapshot generation, including the frozen prefix's parts, baseline and tool declarations. */
// PMT ISSUE [261226]: 双时钟与谱系删除后，快照只保留自增版本号、重建原因与真实失效键。
export const Snapshot = Schema.Struct({
  version: Schema.Number,
  reason: Schema.Literals(["initial", "advance", "compaction"]),
  baselineEpoch: Schema.Number,
  agentID: Schema.String,
  modelID: Schema.String,
  pendingAdvance: Schema.Boolean,
  layers: Schema.Array(Layer),
  baseline: Schema.Array(Layer),
  tools: Schema.Array(Tool),
})
export type Snapshot = typeof Snapshot.Type

/** One durable message as the model reads it. */
export const HistoryMessage = Schema.Struct({
  id: Schema.String,
  type: Schema.String,
  text: Schema.String,
})

/** One turn of replay history, grouped by the user message that opened it. */
export const HistoryTurn = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  started: Schema.Number,
  messages: Schema.Array(HistoryMessage),
})
export type HistoryTurn = typeof HistoryTurn.Type

/** One instruction key whose current value differs from the epoch baseline. */
export const Notice = Schema.Struct({
  key: Schema.String,
  text: Schema.String,
  bytes: Schema.Number,
})
export type Notice = typeof Notice.Type

/** One record behind a dynamic source, such as a retrieved memory. */
export const DynamicItem = Schema.Struct({
  name: Schema.String,
  bytes: Schema.Number,
})

/** One source the last request appended outside the frozen system segment. */
export const Dynamic = Schema.Struct({
  source: Schema.String,
  bytes: Schema.Number,
  items: Schema.optionalKey(Schema.Array(DynamicItem)),
})
export type Dynamic = typeof Dynamic.Type

/**
 * The unified context report: the frozen prefix snapshot, replay history, pending notices and the
 * last request's dynamic sources. It is produced by one read (`inspect`) and consumed unchanged by
 * the protocol and the context panel.
 */
// PMT ISSUE [261226]: 报告不再携带纯展示的版本谱系。
export const Info = Schema.Struct({
  snapshot: Schema.NullOr(Snapshot),
  history: Schema.Array(HistoryTurn),
  notice: Schema.Array(Notice),
  dynamic: Schema.Array(Dynamic),
})
export type Info = typeof Info.Type

/**
 * Reduces each reported source to its identity and collects the bodies, keyed by the content hash
 * the caller supplies. Hashing stays outside this package because the blob table's identity is the
 * instruction subsystem's canonical-JSON hash; this keeps the module free of runtime-specific hashing.
 */
export const reduce = (
  sources: ReadonlyArray<Rendered>,
  hash: (text: string) => string,
): {
  readonly records: ReadonlyArray<Record>
  readonly bodies: ReadonlyMap<string, string>
} => {
  const bodies = new Map<string, string>()

  const remember = (text: string) => {
    const value = hash(text)
    bodies.set(value, text)
    return value
  }

  const records = sources.map((source) => ({
    key: source.key,
    chars: source.chars,
    bytes: measureBytes(source.text),
    hash: remember(source.text),
    ...(source.items === undefined
      ? {}
      : {
          items: source.items.map((item) => ({
            name: item.name,
            chars: item.chars,
            bytes: measureBytes(item.text),
            hash: remember(item.text),
          })),
        }),
  }))

  return { records, bodies }
}

/**
 * Sources the last request appended outside the frozen system segment, folded per source key so a
 * key's row stays stable across Steps. A source the snapshot already lists is skipped, because the
 * panel reads that segment from the snapshot and counting it here would double its bytes.
 */
export const dynamic = (sent: ReadonlyArray<Record>, frozen: ReadonlySet<string>): ReadonlyArray<Dynamic> => {
  const groups = new Map<string, { source: string; bytes: number; items: Map<string, { name: string; bytes: number }> }>()

  for (const entry of sent) {
    if (frozen.has(entry.key)) continue

    const found = groups.get(entry.key) ?? { source: entry.key, bytes: 0, items: new Map() }
    found.bytes += entry.bytes

    for (const item of entry.items ?? []) found.items.set(item.name, { name: item.name, bytes: item.bytes })

    groups.set(entry.key, found)
  }

  return [...groups.values()].map((group) => ({
    source: group.source,
    bytes: group.bytes,
    // The per-record view, in the order the source reported it; an empty map stays absent so a
    // source without records keeps the wire shape it had.
    ...(group.items.size > 0 ? { items: [...group.items.values()] } : {}),
  }))
}
