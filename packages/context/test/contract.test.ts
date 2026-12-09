import { describe, expect, test } from "bun:test"
import path from "path"
import { Effect } from "effect"
import { ContextViolation, makeAPI, type AssembleInput, type ContextDeps } from "@vulkara/context"

const root = path.resolve(import.meta.dirname, "..")

const deps: ContextDeps = {
  store: { load: () => Effect.succeed(undefined), save: () => Effect.void },
  sources: { staticSources: () => Effect.succeed({ system: [], tools: [] }), journal: () => Effect.succeed([]) },
}

const input: AssembleInput = { sessionID: "ses_test", history: [], turn: { role: "user", content: [] } }

describe("public surface", () => {
  test("exports whitelist exposes only the root entry", async () => {
    const pkg = await Bun.file(path.join(root, "package.json")).json()
    expect(Object.keys(pkg.exports)).toEqual(["."])
    const context = await import("@vulkara/context")
    expect(typeof context.makeAPI).toBe("function")
  })

  test("internal modules are not importable from outside", async () => {
    // 经变量寻址，避开 TS 编译期解析；验证的是运行时 exports 白名单。
    const hidden = "@vulkara/context/src/suppliers"
    await expect(import(hidden)).rejects.toThrow()
  })
})

describe("P0 stubs", () => {
  test("assemble fails as a not_implemented defect, not a silent pass", () => {
    expect(() => Effect.runSync(makeAPI(deps).assemble(input))).toThrow(/not_implemented/)
  })

  test("ContextViolation carries the code in its message", () => {
    const violation = new ContextViolation("frozen_slot", "plugin wrote the frozen segment")
    expect(violation.message).toContain("[frozen_slot]")
    expect(violation.code).toBe("frozen_slot")
  })
})
