import { describe, expect, test } from "bun:test"
import { storedLocaleValue } from "./locale-value"

describe("desktop stored locale", () => {
  test("extracts the current locale field and ignores missing locale data", () => {
    expect(storedLocaleValue('{"locale":"zh"}')).toBe("zh")
    expect(storedLocaleValue('{"other":true,"locale" : "en"}')).toBe("en")
    expect(storedLocaleValue(null)).toBeUndefined()
    expect(storedLocaleValue("{}")).toBeUndefined()
  })
})
