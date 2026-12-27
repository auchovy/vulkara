// PMT ISSUE [261227]: 为迁入上下文模块的输出预算、系统段装配与通知追加规则补充回归测试。
import { describe, expect, test } from "bun:test"
import { Request } from "@vulkara/context"

describe("output budget", () => {
  test("fits the output limit to the room the prompt leaves", () => {
    const limit = { context: 100_000, output: 32_000 }
    expect(Request.outputLimit({ context: 100_000, output: 0 })).toBe(32_000)
    expect(Request.outputLimit({ context: 100_000, output: 400_000 })).toBe(256_000)
    expect(Request.outputLimit(limit, { measured: 90_000, estimated: 0 })).toBe(10_000)
    expect(Request.outputLimit(limit, { measured: 90_000, estimated: 0 }, Request.WINDOW_HEADROOM)).toBe(9_000)
    expect(Request.outputLimit({ context: 0, output: 8_000 }, { measured: 10, estimated: 0 })).toBe(8_000)
  })
})

describe("system assembly", () => {
  test("emits frozen parts before the baseline with audited source metadata", () => {
    const initial = [
      { key: "core/date", text: "Today is 2026-12-27." },
      { key: "core/env", text: "Platform: darwin.", parts: [{ name: "os", text: "darwin" }] },
    ]
    const system = Request.assembleSystem(
      [
        { kind: "agent", text: "agent prompt" },
        { kind: "project", text: "" },
      ],
      initial,
    )
    expect(system.map((part) => part.text)).toEqual([
      "agent prompt",
      "Today is 2026-12-27.\n\nPlatform: darwin.",
    ])
    // PMT ISSUE [261227]: 来源记录按实际文本长度计算 chars，修正手算偏差。
    expect(Request.contextSources(system)).toEqual([
      { key: "system", chars: 12, text: "agent prompt" },
      { key: "core/date", chars: 20, text: "Today is 2026-12-27." },
      {
        key: "core/env",
        chars: 17,
        text: "Platform: darwin.",
        items: [{ name: "os", chars: 6, text: "darwin" }],
      },
    ])
    expect(system[1]?.metadata).toMatchObject({ experimental: { instructions: initial } })
  })

  test("appends notices as a user message without touching earlier messages", () => {
    // PMT ISSUE [261227]: 追加后的消息与新通知消息是同一联合类型，显式声明内容字段供断言使用。
    type NoticeMessage = { readonly id: string; readonly content?: string }
    const messages: ReadonlyArray<NoticeMessage> = [{ id: "m1" }]
    expect(Request.withNotices(messages, [], (text) => ({ id: text }))).toBe(messages)
    const result = Request.withNotices<NoticeMessage>(
      messages,
      [{ key: "core/date", text: "today", seq: 2 }],
      (text) => ({
        id: "notice",
        content: text,
      }),
    )
    expect(result[0]).toBe(messages[0]!)
    expect(result[1]).toEqual({
      id: "notice",
      content: '<system-reminder key="core/date" seq="2">\ntoday\n</system-reminder>',
    })
  })
})
