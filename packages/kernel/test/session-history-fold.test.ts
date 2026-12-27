import { describe, expect, test } from "bun:test"
import { foldEpochText } from "@vulkara/kernel/session/history"

describe("foldEpochText", () => {
  test("drops instruction notices, which the new epoch states through its frozen baseline", () => {
    const text = [
      '<system-reminder key="core/codemode" seq="2">',
      "catalog changed",
      "</system-reminder>",
      "",
      "the user asked something",
    ].join("\n")
    expect(foldEpochText(text)).toBe("\n\nthe user asked something")
  })

  test("keeps the newest statement per memory id", () => {
    const text = [
      "<memory>",
      '<mem id="m1" seq="1">old body</mem>',
      '<mem id="m2" seq="2">other</mem>',
      '<mem id="m1" seq="3">new body</mem>',
      "</memory>",
    ].join("\n")
    expect(foldEpochText(text)).toBe(
      ["<memory>", '<mem id="m1" seq="3">new body</mem>', '<mem id="m2" seq="2">other</mem>', "</memory>"].join(
        "\n",
      ),
    )
  })

  test("a removal drops the whole id", () => {
    const text = [
      "<memory>",
      '<mem id="m1" seq="1">body</mem>',
      '<mem id="m1" seq="2" state="removed"/>',
      "</memory>",
    ].join("\n")
    expect(foldEpochText(text)).toBe("")
  })

  test("leaves text without notices or memory untouched", () => {
    expect(foldEpochText("plain history")).toBe("plain history")
  })
})
