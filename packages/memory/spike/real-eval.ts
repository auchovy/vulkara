import { Database } from "bun:sqlite"
import {
  DEFAULT_SETTINGS,
  MemoryLifecycle,
  MemoryQuery,
  MemoryReference,
  MemorySubsystem,
} from "../src/index.js"
import type { Embedder, MemoryRecord, MemoryType, Trigger } from "../src/index.js"

/**
 * Real-log retrieval evaluation against the local live database. Read-only: opens
 * `vulkara-local.db` with `readonly: true`, loads the current active memories and their stored
 * vectors, and asks the running llama-server embedder to score real user prompts from
 * `memory_log`. Samples are real prompts selected by seq with explicit expected memory ids
 * (or none); synthetic prompts are filtered out before sample lookup.
 *
 *   bun run spike/real-eval.ts http://127.0.0.1:18081
 */
const baseUrl = process.argv[2] ?? "http://127.0.0.1:18081"
const databasePath = `${process.env.HOME ?? ""}/.local/share/vulkara/vulkara-local.db`
const RECIPE = "bge-small-zh-v1.5-cls-l2-zh-query-prefix-1"
const QUERY_PREFIX = "为这个句子生成表示以用于检索相关文章："
const DIMENSIONS = 512
const BEFORE_THRESHOLD = 0.4

/** Prompts emitted by the harness rather than typed by the user. */
const SYNTHETIC_MARKERS = [
  "⟦cross-session message⟧",
  "⟦跨会话消息⟧",
  "You are a subagent created by another session.",
  "<conversation-checkpoint>",
] as const

interface Sample {
  readonly seq: number
  /** Expected memory ids; empty means no memory is relevant to this prompt. */
  readonly expect: readonly string[]
}

/**
 * 60 real human prompts from `memory_log` (24 relevant, 36 unrelated), covering the previously
 * mis-injected negatives the review called out, the sparse-token positives the old coverage gate
 * dropped, and the single-bigram / tag / path false positives found by sampling the full human
 * log. Expectations name the relevant active rows explicitly.
 */
const SAMPLES: readonly Sample[] = [
  // 文案 → mem_b9625d5e
  { seq: 3876, expect: ["mem_b9625d5e"] },
  { seq: 3879, expect: ["mem_b9625d5e"] },
  { seq: 3880, expect: ["mem_b9625d5e"] },
  { seq: 3884, expect: ["mem_b9625d5e"] },
  { seq: 3896, expect: ["mem_b9625d5e"] },
  // 注释 → mem_e1644f39
  { seq: 4064, expect: ["mem_e1644f39"] },
  // 打包 → mem_15881179
  { seq: 3933, expect: ["mem_15881179"] },
  // 工作区 → mem_5e12c219
  { seq: 4154, expect: ["mem_5e12c219"] },
  { seq: 4241, expect: ["mem_5e12c219"] },
  // pp → mem_5e12c219 + mem_bc3ed9fe
  { seq: 4059, expect: ["mem_5e12c219", "mem_bc3ed9fe"] },
  { seq: 4060, expect: ["mem_5e12c219", "mem_bc3ed9fe"] },
  { seq: 4202, expect: ["mem_5e12c219", "mem_bc3ed9fe"] },
  { seq: 4215, expect: ["mem_5e12c219", "mem_bc3ed9fe"] },
  { seq: 4270, expect: ["mem_5e12c219", "mem_bc3ed9fe"] },
  { seq: 4271, expect: ["mem_5e12c219", "mem_bc3ed9fe"] },
  { seq: 4277, expect: ["mem_5e12c219", "mem_bc3ed9fe"] },
  { seq: 4314, expect: ["mem_5e12c219", "mem_bc3ed9fe"] },
  // OA token/验证码 → mem_0ae15f52
  { seq: 4257, expect: ["mem_0ae15f52"] },
  // 应用部署 / 服务器 / 官网 / chim → mem_2e4afa6c, mem_cb4d4166, mem_1a19071d
  { seq: 3738, expect: ["mem_2e4afa6c"] },
  { seq: 3843, expect: ["mem_2e4afa6c", "mem_cb4d4166"] },
  { seq: 3844, expect: ["mem_2e4afa6c"] },
  { seq: 3853, expect: ["mem_cb4d4166"] },
  { seq: 3659, expect: ["mem_1a19071d"] },
  { seq: 3661, expect: ["mem_2e4afa6c"] },
  // No relevant memory (includes every previously reported false-injection prompt).
  { seq: 4250, expect: [] },
  { seq: 4253, expect: [] },
  { seq: 4268, expect: [] },
  { seq: 4272, expect: [] },
  { seq: 4285, expect: [] },
  { seq: 4290, expect: [] },
  { seq: 4259, expect: [] },
  { seq: 4143, expect: [] },
  { seq: 3948, expect: [] },
  { seq: 3954, expect: [] },
  { seq: 3956, expect: [] },
  { seq: 4007, expect: [] },
  { seq: 4071, expect: [] },
  { seq: 4087, expect: [] },
  { seq: 4107, expect: [] },
  { seq: 4119, expect: [] },
  { seq: 4121, expect: [] },
  { seq: 4137, expect: [] },
  { seq: 4255, expect: [] },
  { seq: 4260, expect: [] },
  { seq: 4291, expect: [] },
  { seq: 4296, expect: [] },
  { seq: 4310, expect: [] },
  { seq: 4316, expect: [] },
  { seq: 4317, expect: [] },
  // Real unrelated prompts that leaked through a single shared bigram / tag / path segment
  // (found by sampling the full human log, not picked to flatter the gate): 删掉+置的,
  // 隔离, 在本, 路径, 多个, 插件, /Users/ekko/Projects path, 对不, 句子+中文, desktop tag, 工作.
  { seq: 3076, expect: [] },
  { seq: 3487, expect: [] },
  { seq: 3504, expect: [] },
  { seq: 3592, expect: [] },
  { seq: 3609, expect: [] },
  { seq: 3678, expect: [] },
  { seq: 3777, expect: [] },
  { seq: 4012, expect: [] },
  { seq: 4044, expect: [] },
  { seq: 4080, expect: [] },
  { seq: 4183, expect: [] },
]

interface MemoryRow {
  readonly id: string
  readonly version: number
  readonly scope: string
  readonly type: string
  readonly status: string
  readonly text: string
  readonly tags: string
  readonly tokens: string
  readonly text_hash: string
  readonly embedding: Uint8Array | null
  readonly embed_version: string | null
  readonly time_created: number
  readonly time_updated: number
}

interface TriggerRow {
  readonly text: string
  readonly memory_id: string
}

interface LogRow {
  readonly seq: number
  readonly query: string
  readonly scope: string
  readonly subagent: number | null
}

const embedder = createEmbedder()

const db = new Database(databasePath, { readonly: true })
const records = (
  db
    .query(
      `select id, version, scope, type, status, text, tags, tokens, text_hash, embedding,
              embed_version, time_created, time_updated
       from memory where status = 'active'`,
    )
    .all() as MemoryRow[]
).map(toRecord)
const triggers = db
  .query(
    `select t.text, t.memory_id
     from memory_trigger t join memory m on m.id = t.memory_id
     where m.status = 'active'`,
  )
  .all() as TriggerRow[]
const store = MemoryReference.createStore({
  records,
  triggers: triggers.map((row): Trigger => ({ memoryID: row.memory_id, text: row.text })),
})
const after = MemorySubsystem.createSubsystem({ store, embedder })

const humanQueries = db
  .query(
    `select l.seq, l.query, l.scope, s.subagent
     from memory_log l left join session s on s.id = l.session_id
     order by l.seq`,
  )
  .all() as LogRow[]
const humanBySeq = new Map(
  humanQueries
    .filter((row) => row.subagent !== 1)
    .filter((row) => row.query.trim() !== "")
    .filter((row) => !SYNTHETIC_MARKERS.some((marker) => row.query.includes(marker)))
    .map((row) => [row.seq, row] as const),
)

const resolved = SAMPLES.map((sample) => {
  const row = humanBySeq.get(sample.seq)
  if (row === undefined) throw new Error(`sample seq ${sample.seq} is missing or synthetic`)
  return {
    seq: sample.seq,
    query: row.query,
    scopes: row.scope.split("+"),
    expect: sample.expect,
  }
})
db.close()

const beforeResults: Result[] = []
const afterResults: Result[] = []
for (const sample of resolved) {
  beforeResults.push({
    injected: await beforeTurn(sample.query, sample.scopes),
    expect: sample.expect,
  })
  const turn = await after.onTurn({ query: sample.query, scopes: sample.scopes })
  afterResults.push({
    injected: turn.entries.map((record) => record.id),
    expect: sample.expect,
  })
}

console.log(
  `active memories: ${records.length}; human logged queries: ${humanBySeq.size}; samples: ${SAMPLES.length} (${SAMPLES.filter((s) => s.expect.length > 0).length} relevant, ${SAMPLES.filter((s) => s.expect.length === 0).length} unrelated)`,
)
report("before (pre-8dcb0f9, threshold 0.4)", beforeResults)
report("after  (trigger+vector merged, gate 0.38)", afterResults)
reportMismatches("before", beforeResults, resolved)
reportMismatches("after ", afterResults, resolved)

interface Result {
  readonly injected: readonly string[]
  readonly expect: readonly string[]
}

/** Pre-8dcb0f9 turn: vector above 0.4 filled top 3 and suppressed trigger entirely; trigger ran
 *  only when the vector channel returned nothing. */
async function beforeTurn(query: string, scopes: readonly string[]): Promise<string[]> {
  const queryEmbedding = await embedder.embed(query)
  const candidates = (
    await Promise.all(
      scopes.map((scope) => store.vectorCandidates(scope, DEFAULT_SETTINGS.vectorScanLimit, RECIPE)),
    )
  ).flat()
  const vectorHits = MemoryQuery.applyThreshold(
    MemoryQuery.rank(
      candidates.map((record) => ({
        record,
        score: MemoryQuery.cosine(queryEmbedding, record.embedding ?? []),
        channel: "vector" as const,
      })),
    ),
    BEFORE_THRESHOLD,
    DEFAULT_SETTINGS.vectorTopK,
  ).hits
  if (vectorHits.length > 0)
    return vectorHits
      .filter((hit) => MemoryLifecycle.isInjectable(hit.record.type))
      .map((hit) => hit.record.id)
  const trigger = await MemoryQuery.triggerRank(store, query, scopes)
  return MemoryQuery.applyThreshold(trigger.ranked, 1, DEFAULT_SETTINGS.vectorTopK).hits
    .filter((hit) => MemoryLifecycle.isInjectable(hit.record.type))
    .map((hit) => hit.record.id)
}

function report(label: string, results: readonly Result[]) {
  let truePositive = 0
  let falsePositive = 0
  let expected = 0
  let injected = 0
  let falseInjection = 0
  let falseQueries = 0
  for (const result of results) {
    const wanted = new Set(result.expect)
    const hits = new Set(result.injected)
    for (const id of hits) {
      injected += 1
      if (wanted.has(id)) truePositive += 1
      else falsePositive += 1
    }
    expected += wanted.size
    if (wanted.size === 0) {
      falseInjection += hits.size
      if (hits.size > 0) falseQueries += 1
    }
  }
  const precision = injected === 0 ? 0 : truePositive / injected
  const recall = expected === 0 ? 0 : truePositive / expected
  console.log(
    `${label}: precision=${precision.toFixed(3)} recall=${recall.toFixed(3)} falseInjection=${falseInjection} (queries=${falseQueries}) meanInjected=${(injected / results.length).toFixed(2)}`,
  )
}

function reportMismatches(label: string, results: readonly Result[], samples: readonly { seq: number }[]) {
  for (const [index, result] of results.entries()) {
    const wanted = new Set(result.expect)
    const missed = result.expect.filter((id) => !result.injected.includes(id))
    const extra = result.injected.filter((id) => !wanted.has(id))
    if (missed.length === 0 && extra.length === 0) continue
    console.log(
      `  ${label} seq=${samples[index]?.seq} injected=[${result.injected.join(",")}] missed=[${missed.join(",")}] extra=[${extra.join(",")}]`,
    )
  }
}

function toRecord(row: MemoryRow): MemoryRecord {
  const embedding = row.embedding
    ? [...new Float32Array(row.embedding.buffer, row.embedding.byteOffset, row.embedding.byteLength / 4)]
    : undefined
  return {
    id: row.id,
    scope: row.scope === "global" ? "global" : "project",
    projectID: row.scope.startsWith("project:") ? row.scope.slice("project:".length) : undefined,
    type: row.type as MemoryType,
    status: "active",
    version: row.version,
    text: row.text,
    tags: JSON.parse(row.tags) as string[],
    textHash: row.text_hash,
    tokens: JSON.parse(row.tokens) as string[],
    embedding,
    embedVersion: row.embed_version ?? undefined,
    createdAt: new Date(row.time_created).toISOString(),
    updatedAt: new Date(row.time_updated).toISOString(),
  }
}

function createEmbedder(): Embedder {
  const cache = new Map<string, number[]>()
  const embed = async (text: string) => {
    const cached = cache.get(text)
    if (cached !== undefined) return cached
    const [vector] = await request([QUERY_PREFIX + text])
    if (vector === undefined) throw new Error("embedder returned no vector")
    cache.set(text, vector)
    return vector
  }
  return {
    dimensions: DIMENSIONS,
    version: RECIPE,
    embed,
    embedAll: async (texts) => Promise.all(texts.map(embed)),
  }
}

async function request(inputs: readonly string[]): Promise<number[][]> {
  const response = await fetch(`${baseUrl}/v1/embeddings`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ input: inputs, model: "bge-small-zh-v1.5" }),
  })
  if (!response.ok) throw new Error(`llama-server ${response.status}: ${(await response.text()).slice(0, 200)}`)
  const body = (await response.json()) as { data: { embedding: number[] }[] }
  return body.data.map((item) => item.embedding)
}
