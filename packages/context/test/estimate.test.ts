// PMT ISSUE [261227]: 为迁入上下文模块的 token 与请求规模估算规则补充回归测试。
import { describe, expect, test } from "bun:test"
import { Estimate } from "@vulkara/context"

describe("estimate", () => {
  test("approximates text at four characters per token and media by part kind", () => {
    expect(Estimate.estimate("abcdefgh")).toBe(2)
    expect(Estimate.estimateMedia("image/png")).toBe(Estimate.IMAGE_TOKEN_ESTIMATE)
    expect(Estimate.estimateMedia("application/pdf")).toBe(Estimate.PDF_TOKEN_ESTIMATE)
    expect(Estimate.estimateMedia("audio/mpeg")).toBe(0)
  })

  test("sizes a request from system, tools and messages", () => {
    const size = Estimate.estimateRequest({
      system: [{ text: "abcd" }],
      tools: [{ type: "tool", name: "read", description: "d", inputSchema: {} }],
      messages: [{ role: "user", content: [{ type: "text", text: "abcdefgh" }] }],
    })
    expect(size).toBe(1 + Estimate.estimate("readd{}") + 2)
  })

  test("counts measured prompt tokens including cache reads and writes", () => {
    expect(Estimate.promptTokens({ input: 10, cache: { read: 3, write: 2 } })).toBe(15)
    expect(Estimate.total({ measured: 10, estimated: 4 })).toBe(14)
  })
})
