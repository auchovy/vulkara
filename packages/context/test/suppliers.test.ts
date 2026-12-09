import { describe, expect, test } from "bun:test"
import { Budget, Gates, Suppliers, type ContextEntry } from "@vulkara/context"

const entry = (id: string, bytes: number): ContextEntry => ({ id, source: `source:${id}`, text: "x".repeat(bytes) })

const registration = (id: string, budget = 64): Suppliers.SupplierRegistration => ({ id, budget })

describe("registration: the budget gate", () => {
  test("a positive finite budget passes", () => {
    expect(() => Suppliers.register(Suppliers.emptyRegistry, registration("plugin"))).not.toThrow()
  })

  test("zero, negative and unbounded budgets are refused", () => {
    for (const budget of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => Suppliers.validateRegistration(registration("plugin", budget))).toThrow(/\[budget_exceeded\]/)
    }
  })
})

describe("supplier registry", () => {
  const base = () =>
    Suppliers.register(Suppliers.register(Suppliers.emptyRegistry, registration("memory", 100)), registration("skill"))

  test("a repeated id re-dresses in place and keeps its slot", () => {
    const redressed = Suppliers.register(base(), registration("memory", 32))
    expect(redressed).toEqual([
      { id: "memory", budget: 32 },
      { id: "skill", budget: 64 },
    ])
  })

  test("unregister removes by id and is idempotent", () => {
    const removed = Suppliers.unregister(base(), "memory")
    expect(removed.map((entry) => entry.id)).toEqual(["skill"])
    expect(Suppliers.unregister(removed, "memory")).toBe(removed)
  })
})

describe("budget", () => {
  test("drops a misfit entry whole and reports the cut", () => {
    const outcome = Budget.applyBudget([entry("a", 4), entry("b", 400)], 64)
    expect(outcome.kept.map((item) => item.id)).toEqual(["a"])
    expect(outcome.audit.droppedKeys).toEqual(["b"])
    expect(outcome.truncated).toBe(true)
  })
})

describe("tail gate", () => {
  test("accepts an unchanged frozen prefix and rejects a rewrite", () => {
    const before = [entry("a", 4)]
    expect(() => Gates.checkTailOnly(before, [entry("a", 4), entry("b", 4)])).not.toThrow()
    expect(() => Gates.checkTailOnly(before, [{ ...entry("a", 4), text: "xx" }])).toThrow(/\[frozen_slot\]/)
  })
})
