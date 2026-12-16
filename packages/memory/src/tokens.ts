export * as MemoryTokens from "./tokens.js"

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
const GENERIC_CJK = new Set(
  `我们 你们 他们 她们 它们 自己 大家 用户 一个 一些 一下 一起 一直 一样 这种 那种 这个 那个 这些 那些 这里 那里 什么 怎么 怎样 如何 是否 不是 不要 不会 不能 可以 可能 应该 必须 需要 不用 没有 还没 已经 正在 现在 今天 明天 昨天 时候 时间 之间 之后 之前 以后 以前 然后 而且 并且 以及 或者 还是 但是 不过 因为 所以 因此 如果 虽然 只有 只是 就是 而是 的话 来说 而言 比如 例如 包括 等等 对于 关于 通过 根据 按照 使用 利用 进行 完成 开始 结束 继续 操作 处理 文件 配置 本地 本机 服务 务器 器的 保持 真实 反复 直接 覆盖 说明 要求 描述 信息 数据 问题 内容 情况 地方 东西 部分 方式 方法 方面 方向 过程 结果 原因 一点 很多 非常 比较 特别 主要 一般 通常 默认 发布 颜色 切换 改完 改动 修改 改变 要改 到服 会话 话会 的会 的业 的工 的服 的用 的实 的操 的时 的项 的配 的设 的部 的建 的完 的修 的提 的插 的是 个会 个工 个用 个应 个项 个配 个实 个操 个时 个一 所有 启动 避免 项目 仓库 开发 提交 检查 提示 命令 后面 前面 上面 下面 里面 外面 为什么 多少 哪些 哪个 有没有 是不是 能不能 要不要 行不行`.split(/\s+/),
)

const GENERIC_ASCII = new Set(
  `app git com ai src main index http https api url json html css ts js master dev branch origin code file files diff check change changes commit push pull the and for with from that this you your are not have has will can all any only more into when what which would there their about just like them then than been were also some such most other over very much make does done each must need use used using remove against please should could to of in on is it be by as an at or if no do we they he she his her its our out up down new old one two`.split(/\s+/),
)

/** 自动注入的区分度门槛：一个词 token（权重 2）或一个非通用 CJK bigram（权重 1）即可通过。
 *  真实库里的正例经常只与记忆共享一个领域 bigram（例如整句只共享「文案」或「注释」），
 *  旧的 query-token 覆盖率门槛把这些正例全部挡掉。 */
export const TURN_MIN_DISTINCTIVE = 1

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
