// PMT ISSUE [261225]: code block props are read-only, so edits and slider overrides live in a local draft keyed by
// session, block and source. The store stays in plugin storage instead of component state so reopening restores both.
import { Schema } from "effect"
import type { Persisted, Storage } from "@vulkara/vkx/gui"

export const PlotDraft = Schema.Struct({
  items: Schema.Array(Schema.Struct({ latex: Schema.String })),
  // PMT ISSUE [261225]: persist parameter overrides with the expressions, so slider and dragged values survive reopening.
  values: Schema.Record(Schema.String, Schema.Number),
  // PMT ISSUE [261225]: persist hidden formulas as one-based row numbers so reopening restores the eye state; older
  // drafts without this field fall back to the empty initial array.
  hidden: Schema.Array(Schema.Number),
})

export type PlotDraftValue = typeof PlotDraft.Type

export type PlotDraftStore = Persisted<PlotDraftValue>

function hash(text: string): string {
  let value = 0x811c9dc5

  for (let index = 0; index < text.length; index++) {
    value ^= text.charCodeAt(index)
    value = Math.imul(value, 0x01000193)
  }

  return (value >>> 0).toString(36)
}

/** A draft is per session, block and source text, so one block's edits never move to another block. */
export function openDraft(
  storage: Storage,
  source: string,
  sessionKey: string | undefined,
  blockId: string,
): PlotDraftStore {
  // PMT ISSUE [261225]: the host's stable block id keeps same-source blocks in one message on separate drafts.
  const key = `draft:${hash(sessionKey ?? "shared")}:${hash(blockId)}:${hash(source)}:${source.length}`

  return storage.store(key, { schema: PlotDraft, initial: { items: [], values: {}, hidden: [] } })
}
