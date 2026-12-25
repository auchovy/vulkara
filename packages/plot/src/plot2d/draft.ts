// PMT ISSUE [261225]: code block props are read-only, so edits live in a local draft keyed by session and source.
// The store stays in plugin storage instead of component state so reopening a session restores the expressions.
import { Schema } from "effect"
import type { Persisted, Storage } from "@vulkara/vkx/gui"

export const PlotDraft = Schema.Struct({
  items: Schema.Array(Schema.Struct({ latex: Schema.String })),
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

/** A draft is per session and per source text, so an agent rewriting the block starts from the new source. */
export function openDraft(storage: Storage, source: string, sessionKey: string | undefined): PlotDraftStore {
  const key = `draft:${hash(sessionKey ?? "shared")}:${hash(source)}:${source.length}`

  return storage.store(key, { schema: PlotDraft, initial: { items: [] } })
}
