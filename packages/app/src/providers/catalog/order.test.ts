import { describe, expect, test } from "bun:test"
import { isPopularProvider, popularProviders, providerRank } from "./order"

describe("provider order", () => {
  test("pins the providers the client recommends", () => {
    expect([...popularProviders]).toEqual([
      "opencode-go",
      "anthropic",
      "openai",
      "google",
      "deepseek",
      "github-copilot",
      "zhipuai",
      "alibaba",
      "alibaba-cn",
      "moonshotai",
      "moonshotai-cn",
    ])
  })

  test("ranks a pinned provider by its position", () => {
    expect(providerRank("openai")).toBe(popularProviders.indexOf("openai"))
  })

  test("keeps the Mainland China providers in the pinned set", () => {
    expect(isPopularProvider("deepseek")).toBe(true)
    expect(isPopularProvider("moonshotai-cn")).toBe(true)
    expect(isPopularProvider("zhipuai")).toBe(true)
  })

  test("hides the OpenCode Console provider while keeping OpenCode Go", () => {
    expect(isPopularProvider("opencode")).toBe(false)
    expect(isPopularProvider("opencode-go")).toBe(true)
  })

  test("ranks a provider outside the pinned set last", () => {
    expect(providerRank("groq")).toBe(Number.MAX_SAFE_INTEGER)
    expect(isPopularProvider("groq")).toBe(false)
  })
})
