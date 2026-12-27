// PMT ISSUE [261226]: 精简内核后更新公共表面契约；验证报告、归约与错误类型。
import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import path from "path"
import { ContextReport, ContextViolation } from "@vulkara/context"

const root = path.resolve(import.meta.dirname, "..")

describe("public surface", () => {
  test("exports whitelist exposes only the root entry", async () => {
    const pkg = await Bun.file(path.join(root, "package.json")).json()
    expect(Object.keys(pkg.exports)).toEqual(["."])
    const context = await import("@vulkara/context")
    expect(context.ContextReport.Info).toBeDefined()
    expect(typeof context.Budget.measureBytes).toBe("function")
  })

  test("internal modules are not importable from outside", async () => {
    // 经变量寻址，避开 TS 编译期解析；验证的是运行时 exports 白名单。
    const hidden = "@vulkara/context/src/gates"
    await expect(import(hidden)).rejects.toThrow()
  })
})

describe("unified report", () => {
  test("ContextReport decodes a report without bodies", () => {
    const report = {
      snapshot: null,
      history: [],
      notice: [],
      dynamic: [{ source: "memory", bytes: 6, items: [{ name: "mem_1", bytes: 6 }] }],
    }
    expect(Schema.decodeUnknownSync(ContextReport.Info)(report)).toEqual(report)
  })

  test("ContextViolation carries the code in its message", () => {
    const violation = new ContextViolation("frozen_slot", "plugin wrote the frozen segment")
    expect(violation.message).toContain("[frozen_slot]")
    expect(violation.code).toBe("frozen_slot")
  })

  test("ContextReport.reduce records identities without repeating bodies", () => {
    const source = { key: "memory", chars: 3, text: "abc" }
    const first = ContextReport.reduce([source], (text) => `hash:${text}`)
    const second = ContextReport.reduce([source], (text) => `hash:${text}`)
    expect(first.records).toEqual([{ key: "memory", chars: 3, bytes: 3, hash: "hash:abc" }])
    expect(second.bodies).toEqual(first.bodies)
  })

  test("ContextReport.dynamic folds per source and skips frozen keys", () => {
    const rows = [
      { key: "memory", chars: 3, bytes: 3, hash: "a" },
      { key: "system", chars: 1, bytes: 1, hash: "b" },
      { key: "memory", chars: 3, bytes: 3, hash: "c" },
    ]
    expect(ContextReport.dynamic(rows, new Set(["system"]))).toEqual([{ source: "memory", bytes: 6 }])
  })
})
