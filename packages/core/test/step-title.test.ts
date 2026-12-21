import { expect, test } from "bun:test"
import { parseStepTitle } from "@vulkara/core/session/runner/step-title"

test("strips a leading step title from the visible text", () => {
  expect(parseStepTitle("<step>排查问题</step>\n正文", false)).toEqual({ title: "排查问题", text: "正文" })
})

test("hides an unfinished tag while streaming and keeps malformed text settled", () => {
  expect(parseStepTitle("<step>排查", true)).toEqual({ text: "" })
  expect(parseStepTitle("<step>排查", false)).toEqual({ text: "<step>排查" })
  expect(parseStepTitle("<st", true)).toEqual({ text: "" })
})

test("leaves text without a leading tag untouched", () => {
  expect(parseStepTitle("正文", true)).toEqual({ text: "正文" })
  expect(parseStepTitle("<p>正文", true)).toEqual({ text: "<p>正文" })
})
