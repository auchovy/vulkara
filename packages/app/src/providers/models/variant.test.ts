import { describe, expect, test } from "bun:test"
import { cycleModelVariant, getConfiguredAgentVariant, resolveModelVariant } from "./variant"

const variants = ["low", "high", "xhigh"]

describe("model variant", () => {
  test.each([
    { name: "applies when the model matches", providerID: "openai", modelID: "gpt-5.2", expected: "xhigh" },
    { name: "is ignored for another model", providerID: "anthropic", modelID: "claude-sonnet-4", expected: undefined },
  ])("the configured agent variant $name", ({ providerID, modelID, expected }) => {
    const value = getConfiguredAgentVariant({
      agent: { model: { providerID: "openai", modelID: "gpt-5.2" }, variant: "xhigh" },
      model: { providerID, modelID, variants: { low: {}, high: {}, xhigh: {} } },
    })

    expect(value).toBe(expected)
  })

  test.each([
    { name: "prefers the selected variant over configuration", selected: "high", configured: "xhigh", expected: "high" },
    // PMT ISSUE [261230]: default 档已移除，未选档位回落到配置；没有配置时默认 low
    { name: "falls back to configuration without a selection", selected: null, configured: "xhigh", expected: "xhigh" },
    { name: "defaults to low with no selection or configuration", selected: undefined, configured: undefined, expected: "low" },
  ])("resolve $name", ({ selected, configured, expected }) => {
    expect(resolveModelVariant({ variants, selected, configured })).toBe(expected)
  })

  test.each([
    { name: "a configured variant to the next", selected: undefined, configured: "high", expected: "xhigh" },
    // PMT ISSUE [261230]: 去掉 default 后变体循环绕回第一个档位
    { name: "the configured last variant to the first", selected: undefined, configured: "xhigh", expected: "low" },
  ])("cycles from $name", ({ selected, configured, expected }) => {
    expect<string | undefined>(cycleModelVariant({ variants, selected, configured })).toBe(expected)
  })

  test("prefers a saved variant to configuration", () => {
    const input = { variants: ["low", "high"], selected: undefined, configured: "high" }
    expect(resolveModelVariant({ ...input, preferred: "low" })).toBe("low")
    // PMT ISSUE [261230]: default 不再是有效档位，按未选处理并回落到 low
    expect(resolveModelVariant({ ...input, preferred: "default" })).toBe("low")
    expect(resolveModelVariant({ ...input, preferred: "low", selected: null })).toBe("low")
    expect(resolveModelVariant({ ...input, preferred: "low", selected: "high" })).toBe("high")
    expect(cycleModelVariant({ ...input, preferred: "high" })).toBe("low")
    expect(cycleModelVariant({ ...input, preferred: "default" })).toBe("high")
  })

  test("falls back to low for unavailable selections", () => {
    expect(resolveModelVariant({ variants: ["low"], selected: "high", configured: "low" })).toBe("low")
    expect(
      resolveModelVariant({ variants: ["low"], selected: undefined, preferred: "high", configured: "low" }),
    ).toBe("low")
    expect(cycleModelVariant({ variants: [], selected: undefined, configured: undefined })).toBeUndefined()
  })

  // PMT ISSUE [261230]: 没有 low 档的模型（toggle / budget）取第一个非 none 档
  test("uses the first non-none variant when the model has no low", () => {
    expect(resolveModelVariant({ variants: ["none", "thinking"], selected: undefined, configured: undefined })).toBe(
      "thinking",
    )
    expect(resolveModelVariant({ variants: ["high", "max"], selected: undefined, configured: undefined })).toBe("high")
  })
})
