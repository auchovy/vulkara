import { expect, test } from "bun:test"
import { parseStepTitle } from "@vulkara/kernel/session/runner/step-title"

test("strips a leading step title from the visible text", () => {
  expect(parseStepTitle("<|STEP|>排查问题</|STEP|>\n正文", false)).toEqual({ title: "排查问题", text: "正文" })
})

test("hides an unfinished tag while streaming and keeps malformed text settled", () => {
  expect(parseStepTitle("<|STEP|>排查", true)).toEqual({ text: "" })
  expect(parseStepTitle("<|STEP|>排查", false)).toEqual({ text: "<|STEP|>排查" })
  expect(parseStepTitle("<|ST", true)).toEqual({ text: "" })
})

test("leaves text without a leading tag untouched", () => {
  expect(parseStepTitle("正文", true)).toEqual({ text: "正文" })
  expect(parseStepTitle("<p>正文", true)).toEqual({ text: "<p>正文" })
})
