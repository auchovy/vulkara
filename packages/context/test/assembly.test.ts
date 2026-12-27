// PMT ISSUE [261226]: 删除账本、双时钟与供给者注册后，测试只覆盖真实运行的预算、门禁与装配规则。
import { describe, expect, test } from "bun:test"
import { Assemble, Budget, Gates, type ContextEntry } from "@vulkara/context"

const entry = (id: string, text: string): ContextEntry => ({ id, source: "hook", text })

describe("budget", () => {
  test("UTF-8 bytes is the metric: CJK text costs three bytes per character", () => {
    expect(Budget.measureBytes("记")).toBe(3)
    expect(Budget.measureBytes("abc")).toBe(3)
  })

  test("an over-budget entry is dropped whole, audited, never cut mid-text", () => {
    const outcome = Budget.applyBudget([entry("b", "fits"), entry("a", "0123456789AB")], 10)
    expect(outcome.truncated).toBe(true)
    expect(outcome.audit.droppedKeys).toEqual(["a"])
    expect(outcome.kept.map((kept) => kept.id)).toEqual(["b"])
  })

  test("the cut is a contiguous prefix: nothing behind a misfit entry survives", () => {
    const outcome = Budget.applyBudget([entry("big", "0123456789AB"), entry("small", "x")], 10)
    expect(outcome.kept).toEqual([])
    expect(outcome.dropped).toEqual(["big", "small"])
  })
})

describe("tail gate", () => {
  const frozen = [entry("system", "agent prompt"), entry("baseline", "ledger baseline")]

  test("appending after the frozen segment is legal and passes", () => {
    expect(() => Gates.checkTailOnly(frozen, [...frozen, entry("hook", "dynamic tail")])).not.toThrow()
  })

  test("rewriting or truncating the frozen segment throws", () => {
    expect(() => Gates.checkTailOnly(frozen, [{ ...frozen[0]!, text: "rewritten" }, frozen[1]!])).toThrow(
      /\[frozen_slot\]/,
    )
    expect(() => Gates.checkTailOnly(frozen, [frozen[0]!])).toThrow(/\[frozen_slot\]/)
  })
})

describe("assembly rules", () => {
  test("volatile segments stay in cache order and absent segments are dropped", () => {
    const parts = Assemble.volatileParts({
      agent: "agent",
      session: "session",
      project: "project",
      identity: "identity",
    })
    expect(parts.map((part) => part.kind)).toEqual(["agent", "identity", "project", "session"])
    expect(Assemble.volatileParts({ agent: "agent" }).map((part) => part.kind)).toEqual(["agent"])
  })

  test("frozen sources register stable, unique audit keys", () => {
    const keys = Object.values(Assemble.sourceKeys)
    expect(new Set(keys).size).toBe(keys.length)
    expect(Assemble.sourceKeys.identity).toBe("core/model-identity")
    expect(Assemble.sourceKeys.project).toBe("core/project")
  })

  test("notices render as keyed system reminders with an optional sequence", () => {
    expect(Assemble.renderNotices([{ key: "core/date", text: "today", seq: 2 }])).toBe(
      '<system-reminder key="core/date" seq="2">\ntoday\n</system-reminder>',
    )
    expect(Assemble.renderNotices([{ key: "core/date", text: "today" }])).toBe(
      '<system-reminder key="core/date">\ntoday\n</system-reminder>',
    )
  })
})
