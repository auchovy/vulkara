import { describe, expect, test } from "bun:test"
import { createStepTitleStream, parseStepTitle } from "../src/session/runner/step-title.js"

describe("parseStepTitle", () => {
  test("strips a valid title and keeps the body", () => {
    expect(parseStepTitle("<step>正在搜索 Foo 代码</step>\n先看 grep 结果。")).toEqual({
      title: "正在搜索 Foo 代码",
      text: "先看 grep 结果。",
    })
    expect(parseStepTitle("  <step>正在读取配置</step>")).toEqual({ title: "正在读取配置", text: "" })
  })

  test("leaves ordinary text untouched", () => {
    expect(parseStepTitle("普通正文\n第二行")).toEqual({ text: "普通正文\n第二行" })
  })

  test("drops malformed tags without losing visible text", () => {
    expect(parseStepTitle("<step></step>\n正文")).toEqual({ text: "正文" })
    expect(parseStepTitle("<step>第一行\n第二行</step>\n正文")).toEqual({ text: "第一行\n第二行\n正文" })
    expect(parseStepTitle(`<step>${"长".repeat(33)}</step>\n正文`)).toEqual({
      text: `${"长".repeat(33)}\n正文`,
    })
    expect(parseStepTitle("<step>没有闭合\n正文")).toEqual({ text: "没有闭合\n正文" })
  })
})

describe("createStepTitleStream", () => {
  test("strips a split title and body without exposing markup", () => {
    const stream = createStepTitleStream()

    expect(stream.push("<st")).toEqual({ text: "" })
    expect(stream.push("ep>正在")).toEqual({ text: "" })
    expect(stream.push("搜索 Foo 代码</st")).toEqual({ text: "" })
    expect(stream.push("ep>\n先看")).toEqual({ text: "先看", title: "正在搜索 Foo 代码" })
    expect(stream.push(" grep 结果。")).toEqual({ text: " grep 结果。" })
    expect(stream.finish()).toEqual({ title: "正在搜索 Foo 代码", text: "先看 grep 结果。" })
  })

  test("resolves a title-only block without waiting for body text", () => {
    const stream = createStepTitleStream()

    expect(stream.push("<step>正在读取</step>")).toEqual({ text: "", title: "正在读取" })
    expect(stream.finish()).toEqual({ title: "正在读取", text: "" })
  })

  test("forwards ordinary text immediately", () => {
    const stream = createStepTitleStream()

    expect(stream.push("普通")).toEqual({ text: "普通" })
    expect(stream.push(" <step>不算标题</step>")).toEqual({ text: " <step>不算标题</step>" })
    expect(stream.finish()).toEqual({ text: "普通 <step>不算标题</step>" })
  })

  test("releases leading whitespace and a partial tag that never completes", () => {
    const stream = createStepTitleStream()

    expect(stream.push("  <s")).toEqual({ text: "" })
    expect(stream.push("omething")).toEqual({ text: "  <something" })
    expect(stream.finish()).toEqual({ text: "  <something" })
  })

  test("degrades malformed titles without dropping text", () => {
    const empty = createStepTitleStream()
    expect(empty.push("<step></step>\n正文")).toEqual({ text: "正文" })
    expect(empty.finish()).toEqual({ text: "正文" })

    const multiline = createStepTitleStream()
    expect(multiline.push("<step>第一行\n第二行</st")).toEqual({ text: "第一行\n第二行" })
    expect(multiline.push("ep>\n正文")).toEqual({ text: "\n正文" })
    expect(multiline.finish()).toEqual({ text: "第一行\n第二行\n正文" })

    const overlong = createStepTitleStream()
    expect(overlong.push(`<step>${"长".repeat(33)}</step>\n正文`)).toEqual({
      text: `${"长".repeat(33)}\n正文`,
    })
    expect(overlong.finish()).toEqual({ text: `${"长".repeat(33)}\n正文` })

    const unclosed = createStepTitleStream()
    expect(unclosed.push("<step>没有闭合\n正文")).toEqual({ text: "没有闭合\n正文" })
    expect(unclosed.finish()).toEqual({ text: "没有闭合\n正文" })
  })

  test("uses the provider's full text when the end event reports it", () => {
    const stream = createStepTitleStream()

    stream.push("<step>旧</step>")
    expect(stream.finish("<step>新标题</step>\n最终正文")).toEqual({ title: "新标题", text: "最终正文" })
  })

  test("keeps trailing body whitespace identical to the settled parse", () => {
    const raw = "<step>标题</step>\n正文  \n"
    const stream = createStepTitleStream()

    expect(stream.push("<step>标题</step>")).toEqual({ text: "", title: "标题" })
    expect(stream.push("\n正文  \n")).toEqual({ text: "正文  \n" })
    expect(stream.finish()).toEqual({ title: "标题", text: "正文  \n" })
    expect(parseStepTitle(raw)).toEqual({ title: "标题", text: "正文  \n" })
  })
})
