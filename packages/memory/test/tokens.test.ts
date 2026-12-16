import { describe, expect, test } from "bun:test"
import { MemoryTokens } from "../src/index.js"

describe("tokenize", () => {
  test("CJK runs produce adjacent bigrams — the two-character query case unicode61 cannot match", () => {
    const tokens = MemoryTokens.tokenize("字体栈采用")
    expect(tokens).toContain("字体")
    expect(tokens).toContain("体栈")
    expect(tokens).toContain("栈采")
    expect(tokens).toContain("采用")
    expect(tokens).not.toContain("字")
  })

  test("a lone CJK character contributes itself", () => {
    expect(MemoryTokens.tokenize("用 户")).toEqual(expect.arrayContaining(["用", "户"]))
  })

  test("ASCII words are kept whole, lowercased through NFKC", () => {
    const tokens = MemoryTokens.tokenize("Push CODE to remote_1")
    expect(tokens).toContain("push")
    expect(tokens).toContain("code")
    expect(tokens).toContain("remote_1")
  })

  test("mixed text routes both scripts without losing either", () => {
    const tokens = MemoryTokens.tokenize("commit 字体栈")
    expect(tokens).toContain("commit")
    expect(tokens).toContain("字体")
  })

  test("tokens are deduplicated", () => {
    const tokens = MemoryTokens.tokenize("字体字体")
    expect(tokens.filter((token) => token === "字体")).toHaveLength(1)
  })
})

describe("distinctiveEvidence", () => {
  test("generic CJK bigrams carry no weight, distinctive ones do", () => {
    expect(MemoryTokens.distinctiveEvidence(new Set(["不要", "一个", "用户", "文案"]), ["不要", "一个", "用户", "文案"]))
      .toBe(1)
  })

  test("a word token is strong evidence, generic ASCII is not", () => {
    expect(MemoryTokens.distinctiveEvidence(new Set(["pp"]), ["pp"])).toBe(2)
    expect(MemoryTokens.distinctiveEvidence(new Set(["app"]), ["app"])).toBe(0)
  })

  test("a single distinctive CJK bigram is one unit below the turn floor", () => {
    expect(MemoryTokens.distinctiveEvidence(new Set(["注释"]), ["注释"])).toBe(1)
    expect(MemoryTokens.TURN_MIN_DISTINCTIVE).toBe(2)
  })
})

describe("embeddingQuery", () => {
  test("keeps short text unchanged and clips long text at a code point boundary", () => {
    expect(MemoryTokens.embeddingQuery("分支命名规范")).toBe("分支命名规范")
    const long = "字".repeat(MemoryTokens.EMBEDDING_QUERY_LIMIT + 10)
    expect([...MemoryTokens.embeddingQuery(long)]).toHaveLength(MemoryTokens.EMBEDDING_QUERY_LIMIT)
    const emoji = "😀".repeat(MemoryTokens.EMBEDDING_QUERY_LIMIT + 1)
    expect([...MemoryTokens.embeddingQuery(emoji)]).toEqual(Array.from({ length: MemoryTokens.EMBEDDING_QUERY_LIMIT }, () => "😀"))
  })
})

describe("evidenceCount", () => {
  test("a typed digit carries no evidence, even though numbered entries tokenize to it", () => {
    expect(MemoryTokens.evidenceCount(new Set(["1"]), ["1", "2", "3"])).toBe(0)
  })

  test("a word token carries identity on its own", () => {
    expect(MemoryTokens.evidenceCount(new Set(["pp"]), ["pp"])).toBe(2)
  })

  test("two shared bigrams reach the turn floor", () => {
    expect(MemoryTokens.evidenceCount(new Set(["继续", "续做"]), ["继续", "续做"])).toBe(2)
  })
})

describe("tokenOverlap", () => {
  test("query-normalized: half the query tokens present scores 0.5", () => {
    expect(MemoryTokens.tokenOverlap(new Set(["字体", "体栈"]), ["默认", "认字", "字体", "库大"]))
      .toBeCloseTo(0.5)
  })

  test("empty query never matches", () => {
    expect(MemoryTokens.tokenOverlap(new Set(), ["字体"])).toBe(0)
  })
})
