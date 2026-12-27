// PMT ISSUE [261227]: 为迁入上下文模块的压缩预算与转录缩短规则补充回归测试。
import { describe, expect, test } from "bun:test"
import { Compaction } from "@vulkara/context"

describe("compaction budget", () => {
  const limit = { context: 200_000, input: 180_000, output: 8_000 }

  test("inputWindow prefers the smaller of input and context limits", () => {
    expect(Compaction.inputWindow(limit)).toBe(180_000)
    expect(Compaction.inputWindow({ context: 200_000, output: 8_000 })).toBe(200_000)
    expect(Compaction.inputWindow({ context: 0, output: 8_000 })).toBe(0)
  })

  test("calculateCeiling reserves 15% or 16k and ignores unusable buffers", () => {
    // PMT ISSUE [261227]: 默认余量取 share 与最小值的较大者，180k 窗口的 15% 为 27k。
    expect(Compaction.calculateCeiling(limit, undefined)).toBe(180_000 - 27_000)
    expect(Compaction.calculateCeiling(limit, 1_000)).toBe(179_000)
    expect(Compaction.calculateCeiling(limit, "10%")).toBe(162_000)
    expect(Compaction.calculateCeiling(limit, 500_000)).toBe(180_000 - 27_000)
    expect(Compaction.calculateCeiling({ context: 0, output: 8_000 }, undefined)).toBe(Number.POSITIVE_INFINITY)
  })

  test("summaryRoom leaves the reserve for the summary itself", () => {
    expect(Compaction.summaryRoom(limit)).toBe(180_000 - 16_000)
    expect(Compaction.summaryRoom(limit, 4_000)).toBe(180_000 - 4_000)
    expect(Compaction.summaryRoom({ context: 0, output: 0 })).toBe(0)
  })

  test("fitOutput lowers the output limit to the room the request leaves", () => {
    const request = { maxTokens: 8_000, system: [], tools: [], messages: [] }
    // PMT ISSUE [261227]: 输入占满 195k 时窗口只剩 5k，输出上限应降为 5k。
    expect(Compaction.fitOutput(request, limit, { measured: 195_000, estimated: 0 }).maxTokens).toBe(5_000)
    expect(Compaction.fitOutput(request, limit, { measured: 0, estimated: 0 })).toBe(request)
  })

  test("cacheLifetime parses ttl strings and falls back to five minutes", () => {
    expect(Compaction.cacheLifetime("5m")).toBe(5 * 60_000)
    expect(Compaction.cacheLifetime("1h")).toBe(3_600_000)
    expect(Compaction.cacheLifetime(undefined)).toBe(Compaction.CACHE_LIFETIME)
  })
})

describe("compaction transcript rules", () => {
  test("oldestToDrop keeps the newest suffix within budget", () => {
    // PMT ISSUE [261227]: 下标 1 起的 3+2+1 恰好 6，所以从 1 开始保留。
    expect(Compaction.oldestToDrop([4, 3, 2, 1], (value) => value, 6)).toBe(1)
    expect(Compaction.oldestToDrop([5], (value) => value, 1)).toBe(1)
  })

  test("recentStart prefers a user boundary and falls back to the latest exchange", () => {
    const entries = [
      { message: { type: "user" }, text: "aaaaaaaa" },
      { message: { type: "assistant" }, text: "bbbbbbbb" },
      { message: { type: "user" }, text: "cccccccc" },
      { message: { type: "assistant" }, text: "dddddddd" },
    ]
    // PMT ISSUE [261227]: 全部放得下时保留最新交换（下标 2），而不从 0 开始。
    expect(Compaction.recentStart(entries, 3_000, true)).toBe(2)
    expect(Compaction.recentStart(entries, 3, false)).toBe(2)
    expect(Compaction.recentStart(entries.slice(0, 2), 3, false)).toBe(2)
    expect(Compaction.recentStart(entries.slice(0, 2), 3, true)).toBe(0)
  })

  test("flattenMessage shortens or omits parts level by level", () => {
    const message = {
      role: "assistant",
      content: [
        { type: "text" as const, text: "answer" },
        { type: "reasoning" as const, text: "thinking" },
        { type: "tool-call" as const, name: "read", input: { file: "a" } },
      ],
    }
    expect(Compaction.flattenMessage(message, 0)).toContain("[Assistant]: answer")
    expect(Compaction.flattenMessage(message, Compaction.OUTPUTS_CLIPPED)).toContain("[Assistant thinking]: thinking")
    expect(Compaction.flattenMessage(message, Compaction.OUTPUTS_REMOVED)).toContain("[Assistant thinking omitted]")
    expect(Compaction.flattenMessage(message, Compaction.USER_ONLY)).toBe("")
    expect(Compaction.flattenMessage(message, Compaction.OMITTED)).toBe("")
  })

  test("clip keeps both ends without splitting surrogate pairs", () => {
    // PMT ISSUE [261227]: 截断口径按字符计数，需要超过 TRANSCRIPT_CLIP 个字符才会裁剪。
    const value = "😀".repeat(Compaction.TRANSCRIPT_CLIP + 10)
    const clipped = Compaction.clip(value)
    expect(clipped).toContain("characters omitted")
    expect(clipped.startsWith("😀")).toBe(true)
    expect(clipped.endsWith("😀")).toBe(true)
    expect(Compaction.clip("short")).toBe("short")
  })

  test("hasMeasuredPrompt trusts only the current provider's settled assistant turn", () => {
    const model = { providerID: "provider" }
    const tokens = { input: 5, cache: { read: 5, write: 0 } }
    expect(
      Compaction.hasMeasuredPrompt({ type: "assistant", model, tokens }, model),
    ).toBe(true)
    expect(
      Compaction.hasMeasuredPrompt({ type: "assistant", model: { providerID: "other" }, tokens }, model),
    ).toBe(false)
    expect(
      Compaction.hasMeasuredPrompt({ type: "assistant", model, tokens, error: "failed" }, model),
    ).toBe(false)
  })
})
