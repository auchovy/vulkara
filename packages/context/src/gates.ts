import type { ContextEntry } from "./entry.js"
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
