import { describe, expect } from "bun:test"
import { CodeModeCatalog } from "@vulkara/core/codemode/catalog"
import { CodeModeInstructions } from "@vulkara/core/codemode/instructions"
import { AppNodeBuilder } from "@vulkara/core/effect/app-node-builder"
import { Location } from "@vulkara/core/location"
import { AbsolutePath } from "@vulkara/core/schema"
import { Tool } from "@vulkara/core/tool"
import { Effect, Schema } from "effect"
import { it } from "../lib/effect"
import { readInitial, readUpdate } from "../lib/instructions"

const echo: CodeModeCatalog.Tool = {
  type: "tool",
  name: "notes.echo",
  description: "Echo text",
  signature: "tools.notes.echo({\n  text: string,\n}): Promise<string>",
}

const lookup: CodeModeCatalog.Tool = {
  type: "tool",
  name: "orders.lookup",
  description: "Look up an order",
  signature: "tools.orders.lookup({\n  id: string,\n}): Promise<unknown>",
}

describe("CodeModeInstructions", () => {
  it.effect("instructs the model not to call execute while the catalog is empty", () =>
    Effect.gen(function* () {
      const initialized = yield* readInitial(CodeModeInstructions.make({ tools: [] }))
      expect(initialized.text).toBe(
        "当前没有可用的代码模式工具。后续代码模式目录更新可能会增加或移除工具。除非至少有一个可用的代码模式工具，否则不要调用 `execute`。",
      )

      const added = yield* readUpdate(CodeModeInstructions.make({ tools: [echo] }), initialized)
      expect(added.text).toContain("有新的工具命名空间可用")
      expect(added.text).toContain("- notes (1 个工具)")
      // The signature is the model's to fetch: the catalog names what exists.
      expect(added.text).not.toContain(echo.signature)

      expect(yield* readUpdate(CodeModeInstructions.make({ tools: [] }), { values: added.values })).toMatchObject({
        text:
          "代码模式工具目录已变更。本目录取代之前的代码模式工具目录。\n\n" +
          "当前没有可用的代码模式工具。后续代码模式目录更新可能会增加或移除工具。除非至少有一个可用的代码模式工具，否则不要调用 `execute`。",
      })
    }),
  )

  it.effect("renders namespaces and semantic deltas without inlining signatures", () =>
    Effect.gen(function* () {
      const initialized = yield* readInitial(CodeModeInstructions.make({ tools: [echo] }))
      expect(initialized.text).toContain("目录列出的是存在哪些工具，而不是如何调用。")
      expect(initialized.text).toContain("都是原生工具：直接在回复中调用。")
      expect(initialized.text).toContain("## 代码模式工具（只能在 `execute` 内调用）")
      expect(initialized.text).toContain("- notes (1 个工具)")
      expect(initialized.text).not.toContain(echo.signature)
      expect(initialized.text).not.toContain("Echo text")

      // A second namespace appearing is announced by its own line, not by every tool inside it.
      const added = yield* readUpdate(CodeModeInstructions.make({ tools: [echo, lookup] }), initialized)
      expect(added.text).toContain("代码模式工具目录已变更。")
      expect(added.text).toContain("有新的工具命名空间可用")
      expect(added.text).toContain("- orders (1 个工具)")
      expect(added.text).not.toContain(lookup.signature)
      expect(added.text).not.toContain("## 代码模式工具（只能在 `execute` 内调用）")

      const removed = yield* readUpdate(CodeModeInstructions.make({ tools: [echo] }), { values: added.values })
      expect(removed.text).toBe(
        "代码模式工具目录已变更。\n\n" + "以下工具命名空间不再可用，禁止使用：`orders`。",
      )

      expect(yield* readUpdate(CodeModeInstructions.make(), initialized)).toMatchObject({
        text: "代码模式工具不再可用。不要使用任何之前列出的代码模式工具。",
      })
    }),
  )

  it.effect("stores a canonical sorted snapshot so registration order does not churn history", () => {
    const alpha = {
      name: "alpha",
      description: "Alpha tool",
      input: Schema.Struct({}),
      output: Schema.String,
      execute: () => Effect.succeed({ output: "alpha" }),
    }
    const zeta = {
      name: "zeta",
      description: "Zeta tool",
      input: Schema.Struct({}),
      output: Schema.String,
      execute: () => Effect.succeed({ output: "zeta" }),
    }
    const layer = AppNodeBuilder.build(Tool.node, [
      Location.node.replace(Location.boundNode({ directory: AbsolutePath.make("/project") })),
    ])

    return Effect.gen(function* () {
      const tools = yield* Tool.Service
      const initialized = yield* Effect.scoped(
        Effect.gen(function* () {
          yield* tools.transform((editor) => {
            editor.namespace({ name: "tools", description: "Project utilities" })
            editor.add({ ...zeta, options: { namespace: "tools" } })
            editor.add({ ...alpha, options: { namespace: "tools" } })
          })
          const snapshot = yield* tools.snapshot()
          return yield* readInitial(CodeModeInstructions.make(snapshot.codeModeCatalog))
        }),
      )
      const reordered = yield* Effect.scoped(
        Effect.gen(function* () {
          yield* tools.transform((editor) => {
            editor.namespace({ name: "tools", description: "Project utilities" })
            editor.add({ ...alpha, options: { namespace: "tools" } })
            editor.add({ ...zeta, options: { namespace: "tools" } })
          })
          const snapshot = yield* tools.snapshot()
          return yield* readUpdate(CodeModeInstructions.make(snapshot.codeModeCatalog), initialized)
        }),
      )

      expect(initialized.text).toContain("- tools (2 个工具) // Project utilities")
      expect(reordered.changed).toBe(false)
      expect(reordered.text).toBe("")
    }).pipe(Effect.provide(layer))
  })
})
