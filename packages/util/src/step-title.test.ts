import { expect, test } from "bun:test"
import { parseStepTitle } from "./step-title.js"

test("strips a leading step title from the visible text", () => {
  expect(parseStepTitle("<|STEP|>排查问题</|STEP|>\n正文", false)).toEqual({ title: "排查问题", text: "正文" })
})

test("hides an unfinished leading tag while streaming and keeps malformed text settled", () => {
  expect(parseStepTitle("<|STEP|>排查", true)).toEqual({ text: "" })
  expect(parseStepTitle("<|STEP|>排查", false)).toEqual({ text: "<|STEP|>排查" })
  expect(parseStepTitle("<|STEP|>排查\n正文", true)).toEqual({ text: "<|STEP|>排查\n正文" })
  expect(parseStepTitle("<|STEP|>排查\n正文", false)).toEqual({ text: "<|STEP|>排查\n正文" })
  expect(parseStepTitle("<|ST", true)).toEqual({ text: "" })
  expect(parseStepTitle("<|STEP|></|STEP|>\n正文", false)).toEqual({ text: "正文" })
})

test("leaves a tag that does not start the first line as body text", () => {
  expect(parseStepTitle("正文", true)).toEqual({ text: "正文" })
  expect(parseStepTitle("<p>正文", true)).toEqual({ text: "<p>正文" })
  expect(parseStepTitle("  <|STEP|>排查</|STEP|>\n正文", false)).toEqual({ text: "  <|STEP|>排查</|STEP|>\n正文" })
  expect(parseStepTitle("`<|STEP|>排查问题</|STEP|>`\n正文", false)).toEqual({
    text: "`<|STEP|>排查问题</|STEP|>`\n正文",
  })
  expect(parseStepTitle("**<|STEP|>排查问题</|STEP|>**\n正文", false)).toEqual({
    text: "**<|STEP|>排查问题</|STEP|>**\n正文",
  })
})

test("leaves a tag anywhere after the first line as body text", () => {
  expect(parseStepTitle("先看匹配。\n<|STEP|>正在搜索代码</|STEP|>\n继续。", false)).toEqual({
    text: "先看匹配。\n<|STEP|>正在搜索代码</|STEP|>\n继续。",
  })
  expect(parseStepTitle("正文<|STEP|>搜索</|STEP|>代码", false)).toEqual({ text: "正文<|STEP|>搜索</|STEP|>代码" })
  expect(parseStepTitle("<|STEP|>一\n</|STEP|>", false)).toEqual({ text: "<|STEP|>一\n</|STEP|>" })
})
