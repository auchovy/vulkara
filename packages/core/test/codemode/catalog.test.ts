import { describe, expect, test } from "bun:test"
import { CodeModeCatalog } from "@vulkara/core/codemode/catalog"
import { CodeModeInstructions } from "@vulkara/core/codemode/instructions"

const entry = (path: string, description: string, signature?: string, pinned = false): CodeModeCatalog.Tool => ({
  type: "tool",
  name: path,
  description,
  signature: signature ?? `tools.${path}({\n  q: string,\n}): Promise<string>`,
  pinned,
})

const lookup = entry(
  "orders.lookup",
  "Look up an order by ID",
  "tools.orders.lookup({\n  id: string,\n}): Promise<{\n  id: string,\n  status: string,\n}>",
)

const render = (tools: CodeModeCatalog.Inventory["tools"]) =>
  CodeModeInstructions.render(CodeModeCatalog.summarize({ tools }))

const update = (previous: CodeModeCatalog.Inventory["tools"], current: CodeModeCatalog.Inventory["tools"]) =>
  CodeModeInstructions.update(CodeModeCatalog.summarize({ tools: previous }), CodeModeCatalog.summarize({ tools: current }))

describe("CodeModeCatalog.summarize", () => {
  test("names every namespace with its tool count and no signatures", () => {
    // The catalog answers "what exists", not "how do I call it": signatures are what `search` is for, and
    // listing them cost ~8 KB of prompt on every step.
    const catalog = CodeModeCatalog.summarize({
      tools: [entry("alpha.one", "One"), entry("alpha.two", "Two"), entry("beta.three", "Three")],
    })

    expect(catalog).toEqual({
      total: 3,
      namespaces: [
        { name: "alpha", count: 2 },
        { name: "beta", count: 1 },
      ],
    })
  })

  test("keeps every namespace however many tools they hold", () => {
    // No budget to compete for: a 10 000-tool namespace must not squeeze out its neighbours, which is the
    // reshuffle that used to rewrite the block whenever a large server connected mid-session.
    const catalog = CodeModeCatalog.summarize({
      tools: [
        ...Array.from({ length: 10_000 }, (_, index) => entry(`bulk.tool${index}`, `Tool ${index}`)),
        entry("tiny.one", "One"),
      ],
    })

    expect(catalog.total).toBe(10_001)
    expect(catalog.namespaces.map((namespace) => namespace.name)).toEqual(["bulk", "tiny"])
  })

  test("carries the namespace description through", () => {
    const catalog = CodeModeCatalog.summarize({
      tools: [{ type: "namespace", name: "notes", description: "Note taking", tools: [entry("notes.echo", "Echo")] }],
    })

    expect(catalog.namespaces[0]?.description).toBe("Note taking")
  })
})

describe("CodeModeInstructions.render", () => {
  test("lists namespaces and points at search instead of inlining signatures", () => {
    const instructions = render([lookup])

    expect(instructions).toContain("## 代码模式工具（只能在 `execute` 内调用）")
    expect(instructions).toContain("- orders (1 个工具)")
    // The signature is reachable through `search`, so the catalog must not carry it.
    expect(instructions).not.toContain(lookup.signature)
    expect(instructions).not.toContain("Look up an order by ID")
    expect(instructions).toContain("- search({")
    expect(instructions).toContain("目录列出的是存在哪些工具，而不是如何调用。")
  })

  test("says the same thing for one namespace and for many", () => {
    // The old text switched between "complete" and "partial" as the budget moved, so the same catalog read
    // differently from one step to the next. One shape removes that whole class of churn.
    const one = render([lookup])
    const many = render([lookup, entry("beta.other", "Other")])

    expect(one).toContain("目录列出的是存在哪些工具")
    expect(many).toContain("目录列出的是存在哪些工具")
    expect(one).not.toContain("The catalog is partial")
    expect(one).not.toContain("The catalog is complete")
  })

  test("renders only the no-tools notice for an empty catalog", () => {
    expect(render([])).toBe(
      "当前没有可用的代码模式工具。后续代码模式目录更新可能会增加或移除工具。除非至少有一个可用的代码模式工具，否则不要调用 `execute`。",
    )
  })
})

describe("CodeModeInstructions.update", () => {
  const echo = entry("notes.echo", "Echo text")

  test("announces a namespace that appeared, and nothing else", () => {
    const text = update([echo], [echo, entry("browser.open", "Open a tab"), entry("browser.close", "Close")])

    expect(text).toContain("代码模式工具目录已变更。")
    expect(text).toContain("有新的工具命名空间可用")
    expect(text).toContain("- browser (2 个工具)")
    // The namespace that did not change is not restated.
    expect(text).not.toContain("- notes")
  })

  test("announces a namespace that changed size", () => {
    const text = update([echo], [echo, entry("notes.list", "List")])

    expect(text).toContain("`notes` 现在有 2 个工具")
    expect(text).toContain("重新搜索")
  })

  test("announces a namespace that disappeared", () => {
    const text = update([echo, entry("gone.one", "Gone")], [echo])

    expect(text).toContain("`gone`")
    expect(text).toContain("不再可用")
  })

  test("stays silent when a tool is added inside an existing namespace without changing its line", () => {
    // Only namespaces are listed, so a namespace gaining a tool inside it does change its count — but a
    // catalog where nothing visible moved must not restate the block.
    const text = update([echo], [echo])

    expect(text).toContain("本目录取代之前的代码模式工具目录。")
  })

  test("keeps a large removal to the namespace line instead of restating the catalog", () => {
    // 200 tools leaving in one namespace is one line of notice now, not a 200-entry diff: the signatures were
    // never in the block to remove.
    const previous = [
      ...Array.from({ length: 200 }, (_, index) => entry(`bulk.tool${index}`, `Tool ${index}`)),
      echo,
    ]
    const text = update(previous, [echo])

    expect(text).toContain("以下工具命名空间不再可用")
    expect(text).toContain("`bulk`")
    expect(text.length).toBeLessThan(400)
    expect(text).not.toContain("tools.bulk.tool0(")
  })
})
