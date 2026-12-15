import type { KnowledgeDiscardReason } from "@/runtime/platform/platform"
import type { KnowledgeFile } from "./store"

const DISCARD_GROUPS = ["duplicate", "similar", "ignored"] as const

/** The three reasons a library explains in one list each. */
export type DiscardGroup = (typeof DISCARD_GROUPS)[number]

export { DISCARD_GROUPS }

/** Duplicates and near-duplicates are explained one by one; everything else shares one list. */
export function discardGroup(reason: KnowledgeDiscardReason): DiscardGroup {
  if (reason === "duplicate" || reason === "similar") return reason

  return "ignored"
}

/** Converted documents are stored as Markdown, so their library name differs from the original. */
export function isConverted(file: KnowledgeFile) {
  const name = file.name.toLowerCase()
  const source = file.source.toLowerCase()

  return name.endsWith(".md") && !source.endsWith(".md")
}

/** The last folder in a library path: the imported root already names the library. */
export function groupLabel(directory: string) {
  return directory.split("/").filter(Boolean).pop() ?? directory
}
