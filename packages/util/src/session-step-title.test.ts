import { expect, test } from "bun:test"
import { parseStepTitle } from "./session-step-title.js"

test("strips a valid step title and keeps the commentary body", () => {
  expect(parseStepTitle("<step>正在搜索 Foo 代码</step>\n先看 grep 结果。")).toEqual({
    title: "正在搜索 Foo 代码",
    text: "先看 grep 结果。",
  })
  expect(parseStepTitle("  <step>正在读取配置</step>")).toEqual({ title: "正在读取配置", text: "" })
})

test("keeps ordinary text untouched", () => {
  expect(parseStepTitle("普通正文\n第二行")).toEqual({ text: "普通正文\n第二行" })
})

test("keeps a streaming step title hidden until its tag closes", () => {
  expect(parseStepTitle("<step>正在分", true)).toEqual({ pending: true, text: "" })
  expect(parseStepTitle("<st", true)).toEqual({ pending: true, text: "" })
  expect(parseStepTitle("正在写正文", true)).toEqual({ text: "正在写正文" })
})

test("drops markup from malformed titles without losing the visible text", () => {
  expect(parseStepTitle("<step></step>\n正文")).toEqual({ text: "正文" })
  expect(parseStepTitle("<step>第一行\n第二行</step>\n正文")).toEqual({ text: "第一行\n第二行\n正文" })
  expect(parseStepTitle(`<step>${"长".repeat(33)}</step>\n正文`)).toEqual({
    text: `${"长".repeat(33)}\n正文`,
  })
  expect(parseStepTitle("<step>没有闭合\n正文")).toEqual({ text: "没有闭合\n正文" })
})
