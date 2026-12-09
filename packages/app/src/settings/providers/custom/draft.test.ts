import { expect, test } from "bun:test"
import { availableProviderID, suggestProviderID } from "./draft"

test("an automatic provider id steps aside when the catalog already offers that name", () => {
  const deepseek = suggestProviderID("https://api.deepseek.com/v1")

  expect(availableProviderID(deepseek, ["deepseek"])).toBe("deepseek-custom")
  expect(availableProviderID(deepseek, ["deepseek", "deepseek-custom"])).toBe("deepseek-custom-2")
  expect(availableProviderID(deepseek, [])).toBe("deepseek")
})
