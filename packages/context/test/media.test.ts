// PMT ISSUE [261227]: 为迁入上下文模块的媒体替换与图片体积预算规则补充回归测试。
import { describe, expect, test } from "bun:test"
import { Media, type ContextMessage } from "@vulkara/context"

const image = (data: string, mime = "image/png") => ({
  type: "media" as const,
  media: { mediaType: mime, source: { type: "base64" as const, data } },
})

// PMT ISSUE [261227]: 替换后的消息内容是文本或媒体联合，helper 需按内容联合声明才能比较替换结果。
const user = (content: ContextMessage["content"]): ContextMessage => ({ role: "user", content })

describe("media", () => {
  test("replaces unsupported media with visible text and keeps untouched messages", () => {
    const untouched = user([image("AAAA")])
    const unsupported = user([image("AAAA", "image/gif")])
    const result = Media.unsupportedParts([untouched, unsupported], { input: ["image/png"] }, "xai")
    expect(result[0]).toBe(untouched)
    expect(result[1]?.content).toEqual([
      { type: "text", text: 'ERROR: Cannot read image (this model does not support image/gif input). Inform the user.' },
    ])
  })

  test("oldest images are dropped until the retained payload reaches the target", () => {
    const big = "a".repeat(14 * 1024 * 1024)
    const first = user([image(big)])
    const second = user([image(big)])
    const result = Media.boundImages([first, second])
    expect(result[0]?.content).toEqual([{ type: "text", text: Media.IMAGE_REMOVED }])
    expect(result[1]).toBe(second)
  })

  test("keeps original references while total image payload is under the trigger", () => {
    const messages = [user([image("AAAA")]), user([image("BBBB")])]
    const result = Media.boundImages(messages)
    expect(result[0]).toBe(messages[0]!)
    expect(result[1]).toBe(messages[1]!)
  })
})
