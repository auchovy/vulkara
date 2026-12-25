import { describe, expect, test } from "bun:test"
import { translationPrompt } from "./translation"

describe("translationPrompt", () => {
  test("targets the interface language, or the other one when the selection already reads in it", () => {
    const cases = [
      { locale: "zh" as const, text: "Hello world", target: "Simplified Chinese" },
      { locale: "zh" as const, text: "你好，世界", target: "English" },
      {
        locale: "zh" as const,
        text: "我直接用本地密码发送了一次 generate.text，对比 small: true 和不带 small 的返回结果。",
        target: "English",
      },
      { locale: "en" as const, text: "Hello world", target: "Simplified Chinese" },
      { locale: "en" as const, text: "你好，世界", target: "English" },
    ]

    for (const item of cases) {
      const prompt = translationPrompt(item.text, item.locale)

      expect(prompt).toContain(`into ${item.target}.`)
      expect(prompt).toContain(`<text>\n${item.text}\n</text>`)
    }
  })
})
