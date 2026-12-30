import { expect, test } from "bun:test"
import { parseStepTitle } from "./step-title.js"

test("strips a leading step title from the visible text", () => {
  expect(parseStepTitle("<|STEP|>排查问题</|STEP|>\n正文", false)).toEqual({ title: "排查问题", text: "正文" })
})

test("strips a step title wrapped in inline code or emphasis", () => {
  expect(parseStepTitle("`<|STEP|>排查问题</|STEP|>`\n正文", false)).toEqual({ title: "排查问题", text: "正文" })
  expect(parseStepTitle("**<|STEP|>排查问题</|STEP|>**\n正文", false)).toEqual({ title: "排查问题", text: "正文" })
  expect(parseStepTitle("`<|STEP|>排查问题</|STEP|>`正文", false)).toEqual({ title: "排查问题", text: "正文" })
})

test("hides an unfinished tag while streaming and recovers an unclosed title at the line end", () => {
  expect(parseStepTitle("<|STEP|>排查", true)).toEqual({ text: "" })
  expect(parseStepTitle("<|STEP|>排查", false)).toEqual({ text: "<|STEP|>排查" })
  expect(parseStepTitle("<|STEP|>排查\n正文", false)).toEqual({ title: "排查", text: "正文" })
  expect(parseStepTitle("<|STEP|>排查\n正文", true)).toEqual({ title: "排查", text: "正文" })
  // PMT ISSUE [261230]: 恢复只认行首 column 0 的标签，带前导空格的缩进标签不做行尾截断
  expect(parseStepTitle("  <|STEP|>排查\n正文", false)).toEqual({ text: "  <|STEP|>排查\n正文" })
  expect(parseStepTitle("<|STEP|>\n正文", false)).toEqual({ text: "正文" })
  expect(parseStepTitle("<|ST", true)).toEqual({ text: "" })
  expect(parseStepTitle("`<|STEP|>排查", true)).toEqual({ text: "" })
  expect(parseStepTitle("`<|ST", true)).toEqual({ text: "" })
  expect(parseStepTitle("**<|STEP|>排查", true)).toEqual({ text: "" })
})

test("leaves text without a leading tag untouched", () => {
  expect(parseStepTitle("正文", true)).toEqual({ text: "正文" })
  expect(parseStepTitle("<p>正文", true)).toEqual({ text: "<p>正文" })
  expect(parseStepTitle("`正文`", true)).toEqual({ text: "`正文`" })
})

test("strips step title tags from anywhere in the body", () => {
  expect(parseStepTitle("先看匹配。\n<|STEP|>正在搜索代码</|STEP|>\n继续。", false)).toEqual({
    title: "正在搜索代码",
    text: "先看匹配。\n继续。",
  })
  expect(parseStepTitle("先看<|STEP|>搜索</|STEP|>代码", false)).toEqual({ title: "搜索", text: "先看代码" })
  expect(parseStepTitle("<|STEP|>一</|STEP|>正文<|STEP|>二</|STEP|>", false)).toEqual({
    title: "一",
    text: "正文",
  })
})

test("hides a mid-text tag while streaming and emits it once closed", () => {
  expect(parseStepTitle("正文<|ST", true)).toEqual({ text: "正文" })
  expect(parseStepTitle("正文<|STEP|>标题", true)).toEqual({ text: "正文" })
  expect(parseStepTitle("正文<|STEP|>标题</|STEP|>\n后续", true)).toEqual({ title: "标题", text: "正文后续" })
  expect(parseStepTitle("正文<|STEP|>标题", false)).toEqual({ text: "正文<|STEP|>标题" })
  // PMT ISSUE [261230]: 文中未闭合的标签不再行尾截断，否则正文里偶然出现的 `<|STEP|>` 会把后续文字当标题吃掉
  expect(parseStepTitle("正文<|STEP|>标题\n后续", false)).toEqual({ text: "正文<|STEP|>标题\n后续" })
  expect(parseStepTitle("正文<|STEP|>标题\n后续", true)).toEqual({ text: "正文" })
})
