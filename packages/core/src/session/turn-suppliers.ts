export * as SessionTurnSuppliers from "./turn-suppliers.js"

import { Budget, Suppliers } from "@vulkara/context"
import { MAX_STEPS_PROMPT } from "./runner/max-steps.js"

/**
 * Conservative per-supplier byte ceiling. It bounds only the unbounded-spam case the
 * budgets exist to close, without cutting today's largest legitimate guidance catalogs.
 */
export const DEFAULT_SUPPLIER_BUDGET = 16 * 1024

/**
 * Memory-channel declaration. The subsystem packs the retrieval block in characters
 * (`maxInjectedChars`); the core-side budget speaks UTF-8 bytes (budget.ts), so the cap
 * converts through its worst-case envelope — three bytes per character. A block the
 * subsystem packed correctly always passes; the gate only ever cuts a supplier that
 * overshoots its own declared cap. Tightening the factor would silently drop legitimate
 * CJK blocks, which is the regression this conversion exists to avoid.
 */
export const memoryChannel = (maxInjectedChars: number): Suppliers.SupplierRegistration => {
  const registration: Suppliers.SupplierRegistration = {
    id: "memory",
    budget: maxInjectedChars * 3,
  }
  Suppliers.validateRegistration(registration)
  return registration
}

/**
 * One tail supplier: the registry declaration plus the text the runner injects. The
 * injection position and message shape stay core's; the registry owns the bytes.
 */
export interface TailSupplier {
  readonly registration: Suppliers.SupplierRegistration
  readonly text: string
}

/**
 * The MAX_STEPS text as a tail supplier. Its budget is the constant's exact UTF-8 size:
 * editing max-steps.ts must re-declare this number on purpose, because a tail supplier
 * that grew silently is exactly what the budgets exist to catch.
 */
export const MAX_STEPS: TailSupplier = {
  registration: { id: "max-steps", budget: Budget.measureBytes(MAX_STEPS_PROMPT) },
  text: MAX_STEPS_PROMPT,
}

/** The tail registry, built through `Suppliers.register` so `validateRegistration` runs at load. */
export const tailRegistry = [MAX_STEPS].reduce(
  (registry, supplier) => Suppliers.register(registry, supplier.registration),
  Suppliers.emptyRegistry,
)
