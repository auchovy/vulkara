import { describe, expect, test } from "bun:test"
import { Cache } from "../src/index.js"

const anthropicMessages = {
  tools: true,
  system: true,
  messages: { tail: 1 },
}

describe("Cache.plan", () => {
  test("defaults to auto placement", () => {
    expect(Cache.plan({ route: "anthropic-messages", modelID: "claude-sonnet-4-5" })).toEqual(anthropicMessages)
  })

  test("ttl-only object keeps auto placement", () => {
    expect(Cache.plan({ route: "anthropic-messages", modelID: "claude-sonnet-4-5", cache: { ttl: "1h" } })).toEqual(
      anthropicMessages,
    )
  })

  test("none places no markers", () => {
    const plan = Cache.plan({ route: "anthropic-messages", modelID: "claude-sonnet-4-5", cache: "none" })
    expect(plan).toEqual({ tools: false, system: false })
    expect(Cache.placesMarkers(plan)).toBe(false)
  })

  test("object form applies only the declared placements", () => {
    const plan = Cache.plan({
      route: "anthropic-messages",
      modelID: "claude-sonnet-4-5",
      cache: { system: true, messages: "latest-user-message" },
    })
    expect(plan).toEqual({ tools: false, system: true, messages: "latest-user-message" })
    expect(Cache.placesMarkers(plan)).toBe(true)
  })

  test("routes without inline markers skip auto placement", () => {
    expect(Cache.plan({ route: "openai-chat", modelID: "gpt-5" })).toEqual({ tools: false, system: false })
  })

  test("explicit cacheFormat overrides route allowlist", () => {
    expect(
      Cache.plan({
        route: "openai-chat",
        modelID: "custom-model",
        cacheFormat: "anthropic",
      }),
    ).toEqual(anthropicMessages)
    expect(
      Cache.plan({
        route: "openai-chat",
        modelID: "qwen3-coder",
        cacheFormat: "alibaba",
      }),
    ).toEqual({ tools: false, system: true, messages: { tail: 1 } })
  })

  test("alibaba format keeps manual message placement but drops tools", () => {
    expect(
      Cache.plan({
        route: "alibaba-chat",
        modelID: "my-model",
        cacheFormat: "alibaba",
        cache: { tools: true, system: true, messages: "latest-assistant" },
      }),
    ).toEqual({ tools: false, system: true, messages: "latest-assistant" })
  })

  test("gateway routes select by upstream model family", () => {
    expect(Cache.plan({ route: "openrouter", modelID: "~anthropic/claude-sonnet-latest" })).toEqual(anthropicMessages)
    expect(Cache.plan({ route: "openrouter", modelID: "qwen/qwen3-coder" })).toEqual({
      tools: false,
      system: true,
      messages: { tail: 1 },
    })
    expect(Cache.plan({ route: "vercel-ai-gateway-messages", modelID: "alibaba/qwen3-max" })).toEqual({
      tools: false,
      system: true,
      messages: { tail: 1 },
    })
    expect(Cache.plan({ route: "vercel-ai-gateway-messages", modelID: "openai/gpt-5" })).toEqual({
      tools: false,
      system: false,
    })
  })

  test("alibaba-chat enables caching only for qwen models", () => {
    expect(Cache.plan({ route: "alibaba-chat", modelID: "Qwen3-Coder" })).toEqual({
      tools: false,
      system: true,
      messages: { tail: 1 },
    })
    expect(Cache.plan({ route: "alibaba-chat", modelID: "deepseek-v3" })).toEqual({ tools: false, system: false })
  })

  test("breakpoint budget stays four", () => {
    expect(Cache.BREAKPOINT_CAP).toBe(4)
  })
})
