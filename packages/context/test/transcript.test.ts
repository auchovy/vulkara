// PMT ISSUE [261227]: 为迁入上下文模块的历史文本序列化与工具输出截断规则补充回归测试。
import { describe, expect, test } from "bun:test"
import { Transcript } from "@vulkara/context"

describe("transcript", () => {
  test("serializes tool content text and attached media placeholders", () => {
    expect(
      Transcript.serializeToolContent([
        { type: "text", text: "hello" },
        { type: "file", mime: "image/png", name: "shot.png" },
      ]),
    ).toBe("hello\n[Attached image/png: shot.png]")
  })

  test("truncates long tool output without splitting surrogate pairs", () => {
    const value = "😀".repeat(2_000)
    const truncated = Transcript.truncateToolOutput(value)
    expect(truncated.endsWith("\n[truncated]")).toBe(true)
    expect(truncated).not.toContain("�")
    expect(Transcript.truncateToolOutput("short")).toBe("short")
  })
})
