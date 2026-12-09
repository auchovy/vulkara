import { ContextViolation } from "./errors.js"

/**
 * Registration of one turn supplier.
 */
export interface SupplierRegistration {
  readonly id: string
  /**
   * Byte ceiling for everything this supplier contributes in one turn.
   * Unit is UTF-8 bytes (`measureBytes` in budget.ts), the same metric the audit reports
   * — not character count: CJK text is 3 bytes per character, so a mixed-unit budget
   * would silently triple a supplier's allowance. A manifest that speaks tokens converts
   * before registering.
   */
  readonly budget: number
}

/**
 * Gate for the turn-supplier registration channel.
 *
 * Governs `budget_exceeded`: a budget that is not a positive finite number. Zero/negative
 * means "contribute nothing" (deregister instead) and `Infinity` is the exact
 * unbounded-spam case budgets exist to close.
 * Throws instead of returning a result: `ContextViolation` is a defect, not a business
 * outcome the caller should branch on.
 */
export const validateRegistration = (registration: SupplierRegistration): void => {
  if (!Number.isFinite(registration.budget) || registration.budget <= 0)
    throw new ContextViolation(
      "budget_exceeded",
      `supplier ${registration.id} declares a non-finite or non-positive budget (${registration.budget})`,
    )
}

/**
 * The declared supplier set for one assembly point. An immutable value — every
 * operation returns a new array, fold style (see journal.ts).
 */
export type SupplierRegistry = ReadonlyArray<SupplierRegistration>

export const emptyRegistry: SupplierRegistry = []

/**
 * Register a supplier, or re-dress an existing id with a new declaration.
 *
 * A repeated id replaces the entry **in place**, keeping its original position:
 * declaration order is assembly order, and a supplier's slot in that order is part of
 * its identity. Moving the new declaration to the tail would let a config reload or a
 * late registration silently re-shuffle the tail text of every following turn — the
 * non-determinism the frozen prefix exists to prevent. In-place replacement makes
 * `register` idempotent and order-independent for an unchanged declaration.
 */
export const register = (
  registry: SupplierRegistry,
  registration: SupplierRegistration,
): SupplierRegistry => {
  validateRegistration(registration)
  const index = registry.findIndex((existing) => existing.id === registration.id)
  if (index < 0) return [...registry, registration]
  return [...registry.slice(0, index), registration, ...registry.slice(index + 1)]
}

/** Remove a supplier. Unknown id is a no-op returning the same value (idempotent teardown). */
export const unregister = (registry: SupplierRegistry, id: string): SupplierRegistry => {
  const index = registry.findIndex((existing) => existing.id === id)
  if (index < 0) return registry
  return [...registry.slice(0, index), ...registry.slice(index + 1)]
}
