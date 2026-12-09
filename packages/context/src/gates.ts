import type { ContextEntry, StateClaim } from "./entry.js"
import { ContextViolation } from "./errors.js"

/**
 * Tail-channel gate for the `session.context` hook: the hook receives the assembled
 * product and may only append to, or rewrite, everything after the frozen segment.
 * `frozenBefore` is the assembly's frozen prefix segment as the kernel produced it;
 * `after` is the hook's output. The first `frozenBefore.length` entries of `after` must
 * be byte-identical to it.
 *
 * Comparison is field-by-field over the entries rather than a digest of the whole
 * prefix: field equality *is* the byte fingerprint, and it lets the violation name the
 * index and the entry that drifted instead of reporting an opaque "prefix_drift" that
 * core would have to bisect.
 */
export const checkTailOnly = (
  frozenBefore: ReadonlyArray<ContextEntry>,
  after: ReadonlyArray<ContextEntry>,
): void => {
  if (after.length < frozenBefore.length)
    throw new ContextViolation(
      "frozen_slot",
      `tail hook truncated the frozen segment: ${frozenBefore.length} entries assembled, ${after.length} returned (first lost index ${after.length}, id ${frozenBefore[after.length].id})`,
    )
  const index = frozenBefore.findIndex((entry, i) => !sameEntry(entry, after[i]))
  if (index < 0) return
  throw new ContextViolation(
    "frozen_slot",
    `tail hook rewrote the frozen segment at index ${index} (id ${frozenBefore[index].id})`,
  )
}

const sameEntry = (before: ContextEntry, after: ContextEntry): boolean =>
  before.id === after.id && before.source === after.source && before.text === after.text

/** State-claim merge policy. */
export interface ClaimsPolicy {
  /**
   * Default `true`: plugin-declared `StateClaim`s are refused wholesale, keeping the
   * state channel to the system ledger (the guard against a second prefix resurrecting
   * through plugin claims). Open it only once the supplier budget is enforced upstream,
   * so a refused flood cannot be replaced by an accepted flood.
   */
  readonly rejectPluginClaims?: boolean
}

export interface ClaimsAudit {
  /** Keys refused because the policy keeps state claims ledger-only. */
  readonly rejectedPluginKeys: ReadonlyArray<string>
  /** Keys refused because the ledger already states that key (replacement semantics). */
  readonly overriddenPluginKeys: ReadonlyArray<string>
}

export interface MergedClaims {
  readonly claims: ReadonlyArray<StateClaim>
  readonly audit: ClaimsAudit
}

/**
 * Merge the ledger-rendered state claims with a turn's plugin claims under the
 * replacement invariant and the capacity boundary.
 *
 * The ledger is the reproducible source of state (it folds from durable events), a
 * plugin claim is an unverified assertion, so the ledger always wins a key and — by
 * default — no plugin claim enters the state channel at all. Both refusals are listed
 * in the audit rather than dropped silently, so an over-talking plugin is attributable.
 *
 * Each side is de-duplicated last-wins by key before merging (replacement semantics,
 * same rule and same positional stability journal.ts's `fold` uses). Output order is
 * ledger order, then accepted plugin order.
 */
export const mergeClaims = (
  ledger: ReadonlyArray<StateClaim>,
  extra: ReadonlyArray<StateClaim>,
  policy: ClaimsPolicy = {},
): MergedClaims => {
  const settled = dedupeLatest(ledger)
  const declared = dedupeLatest(extra)
  if (policy.rejectPluginClaims ?? true)
    return {
      claims: settled,
      audit: { rejectedPluginKeys: declared.map((claim) => claim.key), overriddenPluginKeys: [] },
    }
  const taken = new Set(settled.map((claim) => claim.key))
  const blocked = declared.filter((claim) => taken.has(claim.key))
  const accepted = declared.filter((claim) => !taken.has(claim.key))
  return {
    claims: [...settled, ...accepted],
    audit: { rejectedPluginKeys: [], overriddenPluginKeys: blocked.map((claim) => claim.key) },
  }
}

function dedupeLatest(claims: ReadonlyArray<StateClaim>): ReadonlyArray<StateClaim> {
  const byKey = new Map<string, StateClaim>()
  for (const claim of claims) byKey.set(claim.key, claim)
  return [...byKey.values()]
}
