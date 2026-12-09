import { describe, expect, test } from "bun:test"
import { Budget, ContextViolation, Gates, Suppliers, type ContextEntry } from "@vulkara/context"
import { SessionTurnSuppliers } from "@vulkara/core/session/turn-suppliers"

const measureBytes = Budget.measureBytes

const entry = (id: string, text: string): ContextEntry => ({ id, source: "hook", text })

describe("budget", () => {
  test("an over-budget entry is dropped whole, audited, never cut mid-text", () => {
    const outcome = Budget.applyBudget([entry("b", "fits"), entry("a", "0123456789AB")], 10)
    expect(outcome.truncated).toBe(true)
    expect(outcome.audit.droppedKeys).toEqual(["a"])
    expect(outcome.kept.map((kept) => kept.id)).toEqual(["b"])
  })
})

describe("memory channel", () => {
  test("declares the char cap through its 3× UTF-8 byte envelope", () => {
    const channel = SessionTurnSuppliers.memoryChannel(100)
    expect(channel).toEqual({ id: "memory", budget: 300 })
  })

  test("a CJK block the subsystem packed within maxInjectedChars always fits", () => {
    const channel = SessionTurnSuppliers.memoryChannel(100)
    const block = "记".repeat(100) // 100 chars, 300 UTF-8 bytes = exactly the budget
    expect(measureBytes(block)).toBe(300)
    expect(Budget.applyBudget([entry("memory", block)], channel.budget).truncated).toBe(false)
  })

  test("a block that overshoots its own cap is dropped whole", () => {
    const channel = SessionTurnSuppliers.memoryChannel(100)
    const outcome = Budget.applyBudget([entry("memory", "记".repeat(101))], channel.budget)
    expect(outcome.kept).toEqual([])
    expect(outcome.audit.droppedKeys).toEqual(["memory"])
  })
})

describe("MAX_STEPS supplier", () => {
  test("registers the constant text as its exact byte budget", () => {
    expect(SessionTurnSuppliers.MAX_STEPS.registration.budget).toBe(
      measureBytes(SessionTurnSuppliers.MAX_STEPS.text),
    )
  })

  test("the tail registry is built through register so validateRegistration runs at load", () => {
    expect(SessionTurnSuppliers.tailRegistry).toEqual([SessionTurnSuppliers.MAX_STEPS.registration])
  })

  test("a non-positive budget is refused", () => {
    expect(() => Suppliers.validateRegistration({ id: "spam", budget: 0 })).toThrow(ContextViolation)
  })
})

describe("tail gate", () => {
  const frozen = [entry("system", "agent prompt"), entry("baseline", "ledger baseline")]

  test("appending after the frozen segment is legal and passes", () => {
    expect(() => Gates.checkTailOnly(frozen, [...frozen, entry("hook", "dynamic tail")])).not.toThrow()
  })

  test("rewriting a frozen part is a violation that refuses the request", () => {
    expect(() => Gates.checkTailOnly(frozen, [{ ...frozen[0]!, text: "TAMPERED" }, frozen[1]!])).toThrow(
      ContextViolation,
    )
    expect(() => Gates.checkTailOnly(frozen, [frozen[0]!])).toThrow(ContextViolation)
  })
})
