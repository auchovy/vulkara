import { afterEach, describe, expect, test } from "bun:test"
import { translateSelection, translationPrompt } from "./translation"

describe("translateSelection", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")

  afterEach(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original)
    else Object.defineProperty(globalThis, "localStorage", { value: undefined, configurable: true })
  })

  test("reuses a cached translation without calling the model again", async () => {
    const values = new Map<string, string>()

    const storage = {
      get length() {
        return values.size
      },
      key: (index: number) => [...values.keys()][index] ?? null,
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value)
      },
      removeItem: (key: string) => {
        values.delete(key)
      },
    }

    Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true })

    const prompts: string[] = []

    const generate = async (prompt: string) => {
      prompts.push(prompt)

      return `translation ${prompts.length}`
    }

    // PMT ISSUE [261228]: the same selection and locale must hit the local KV on the second call.
    expect(await translateSelection("你好，世界", "en", generate)).toBe("translation 1")
    expect(await translateSelection("你好，世界", "en", generate)).toBe("translation 1")
    expect(prompts).toHaveLength(1)

    // PMT ISSUE [261228]: another interface language targets a different language, so it must call the model.
    expect(await translateSelection("你好，世界", "zh", generate)).toBe("translation 2")
    expect(prompts).toHaveLength(2)
  })
})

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
