export * as MemoryTokens from "./tokens.js"

import genericCjk from "./generic_cjk.txt" with { type: "text" }
import genericAscii from "./generic_ascii.txt" with { type: "text" }

const CJK = /[\p{Script=Han}]/u
const ASCII_WORD = /[a-z0-9_]+/gu

export function normalize(input: string): string {
  return input.normalize("NFKC").toLowerCase()
}

/**
 * CJK runs become character bigrams (a lone run of one contributes the single character),
 * ASCII runs become word tokens. Both sides — write and query — must use this exact
 * function, otherwise the precomputed `tokens` column and query tokens never meet.
 * The tokenizer exists because the bundled SQLite has no icu/simple tokenizer and
 * unicode61 matches zero CJK queries shorter than its word split (measured 2026-11).
 */
export function tokenize(input: string): string[] {
  const text = normalize(input)
  const out = new Set<string>()
  let run = ""
  const flushRun = () => {
    if (run.length === 0) return
    if (run.length === 1) out.add(run)
    for (let i = 0; i + 1 < run.length; i++) out.add(run.slice(i, i + 2))
    run = ""
  }
  for (const char of text) {
    if (CJK.test(char)) {
      run += char
      continue
    }
    flushRun()
  }
  flushRun()
  for (const match of text.matchAll(ASCII_WORD)) out.add(match[0])
  return [...out]
}

/** A bare ASCII form a user could type as one token: `pp`, `zh.ts`, `bge-small-zh-v1.5`. */
const ASCII_FORM = new RegExp("[a-z0-9][a-z0-9_.+#/-]{1,23}", "g")
/** A phrase the entry itself marks as a name: 「pp」, 『分支命名』, "push code". */
const QUOTED_FORM = new RegExp("[「『]([^」』]{2,24})[」』]|[\"“']([^\"”']{2,24})[\"”']", "g")

function quoted(input: string): string[] {
  return [...normalize(input).matchAll(QUOTED_FORM)]
    .map((match) => (match[1] ?? match[2] ?? "").trim())
    .filter((form) => form.length >= 2)
}

/**
 * Everything the user might type as one token: bare ASCII forms plus quoted phrases. The query
 * side matches triggers on these. Deliberately never splits CJK — "帮我pp一下" yields `pp`,
 * while a sentence containing 继续 yields nothing, which is what keeps the fallback precise.
 */
export function surfaceForms(input: string): string[] {
  const text = normalize(input)
  const forms = new Set<string>()
  for (const match of text.matchAll(ASCII_FORM)) forms.add(match[0])
  for (const form of quoted(text)) forms.add(form)
  return [...forms]
}

const CJK_TOKEN = /^[\p{Script=Han}]+$/u
/** A bare numeral is a list marker or a measurement, never an identity: every entry that numbers its
 *  points carries "1", "2" and "3" as tokens, so treating one as a word would inject the corpus on a
 *  typed digit. Only tokens holding a letter or underscore count. */
const WORD_TOKEN = /[\p{L}_]/u

/** 回合自动注入的词汇佐证门槛：`evidenceCount` 排除单个 bigram 巧合，`tokenOverlap` 排除
 *  长句里零星命中「用户」「会话」这类通用词——真实库中这类命中会把无关长句抬进注入块。 */
export const TURN_MIN_EVIDENCE = 2
export const TURN_MIN_OVERLAP = 0.2

/**
 * Tokens that say nothing about which entry a turn is asking for. Suppressed from the turn's
 * distinctive-evidence gate so an unrelated sentence sharing only 「不要」「用户」「会话」
 * cannot corroborate a memory. Deliberately a static list, not corpus DF: the live corpus has
 * 14 active entries, where DF cannot tell generic from specific（「一个」has DF=1 there, the
 * same as 「文案」）. Words that identify real entries (文案、注释、打包、工作区、应用、部署、
 * 分支、官网、验收、token、pp…) stay out of the list.
 */
const GENERIC_CJK = new Set(genericCjk.split(/\s+/).filter(Boolean))
const GENERIC_ASCII = new Set(genericAscii.split(/\s+/).filter(Boolean))

/** 自动注入的区分度门槛：正文证据与标签证据合计至少 2，且正文至少 1。真实库的正例往往只与
 *  记忆共享一个领域 bigram（例如整句只共享「文案」或「注释」），所以这类词需要记忆标签补足
 *  另一半；而「删掉」「置的」「对不」「路径」这类单个 bigram 只是长句里的偶合，不能单凭它
 *  放行。通用词表在 generic_cjk.txt / generic_ascii.txt，便于按真实日志增补。 */
export const TURN_MIN_DISTINCTIVE = 2

/**
 * Evidence toward turn auto-injection, not a ranking score. CJK runs tokenize to
 * segmentation-free bigrams, so one shared bigram ("继续" inside "…气泡下方继续") is a
 * coincidence — the live corpus injected a work note on every "继续" for a week. A whole
 * word token ("pp", "consul") carries identity on its own. Generic bigrams and words carry
 * none. Weighted so a turn hit needs either one word token or one distinctive CJK bigram.
 */
export function distinctiveEvidence(queryTokens: ReadonlySet<string>, entryTokens: readonly string[]): number {
  let evidence = 0
  for (const token of entryTokens) {
    if (!queryTokens.has(token)) continue
    if (CJK_TOKEN.test(token)) {
      if (token.length >= 2 && !GENERIC_CJK.has(token)) evidence += 1
      continue
    }
    if (WORD_TOKEN.test(token) && token.length >= 2 && !GENERIC_ASCII.has(token)) evidence += 2
  }
  return evidence
}

/**
 * Evidence toward turn auto-injection, not a ranking score. CJK runs tokenize to
 * segmentation-free bigrams, so one shared bigram ("继续" inside "…气泡下方继续") is a
 * coincidence — the live corpus injected a work note on every "继续" for a week. A whole
 * word token ("pp", "consul") carries identity on its own. Weighted so a turn hit needs
 * either one word token or two bigram coincidences.
 */
export function evidenceCount(queryTokens: ReadonlySet<string>, entryTokens: readonly string[]): number {
  let evidence = 0
  for (const token of entryTokens) {
    if (!queryTokens.has(token)) continue
    evidence += CJK_TOKEN.test(token) ? 1 : WORD_TOKEN.test(token) ? 2 : 0
  }
  return evidence
}

/**
 * The bge context is 512 tokens and the adapter prepends a 19-token Chinese query prefix. One
 * token per Unicode code point is a safe upper bound for both CJK and latin BPE, so 450 code
 * points plus the prefix stays inside the window. Truncation is at code points so a surrogate
 * pair is never split.
 */
export const EMBEDDING_QUERY_LIMIT = 450

/** Only the text sent to the embedder is clipped; trigger lookup and lexical search keep the
 *  whole query. */
export function embeddingQuery(input: string): string {
  const chars = Array.from(input)
  return chars.length <= EMBEDDING_QUERY_LIMIT ? input : chars.slice(0, EMBEDDING_QUERY_LIMIT).join("")
}

/** Query-normalized overlap: |intersection| / |query tokens|. Answers "how much of what the
 *  user asked is present in the entry", which stays meaningful for terse queries. */
export function tokenOverlap(queryTokens: ReadonlySet<string>, entryTokens: readonly string[]): number {
  if (queryTokens.size === 0) return 0
  let hits = 0
  for (const token of entryTokens) if (queryTokens.has(token)) hits += 1
  return Math.min(hits / queryTokens.size, 1)
}
