import type {
  KnownDocument,
  KnowledgeDiscard,
  KnowledgeDocument,
  KnowledgeImportStats,
  Platform,
} from "@/runtime/platform/platform"

const EMPTY_STATS: KnowledgeImportStats = { scanned: 0, kept: 0, duplicates: 0, similar: 0, skipped: 0 }

/**
 * Opens the desktop picker, which accepts folders and files in one panel and several at a time.
 * The web build has no filesystem access, so it returns nothing and the UI explains why.
 */
export async function pickKnowledgeSources(platform: Platform) {
  const picked = await platform.pickKnowledgeSources?.()

  return picked?.paths ?? []
}

/**
 * Hands the chosen paths to the desktop main process. The kept documents' text comes back once and
 * goes straight to the server, which is the only place it is stored; content already present is
 * skipped. The folders are only read, never written to, and `known` is what the server already
 * holds, so a first import on this machine still recognises its content.
 */
export async function importKnowledge(input: {
  platform: Platform
  libraryID: string
  paths: ReadonlyArray<string>
  known: ReadonlyArray<KnownDocument>
}): Promise<
  | {
      documents: ReadonlyArray<KnowledgeDocument>
      stats: KnowledgeImportStats
      discards: ReadonlyArray<KnowledgeDiscard>
    }
  | undefined
> {
  if (input.platform.platform !== "desktop") return undefined

  const imported = await input.platform.importKnowledgePaths?.({
    libraryID: input.libraryID,
    paths: [...input.paths],
    known: [...input.known],
  })
  if (!imported) return undefined

  return {
    documents: imported.documents,
    stats: imported.stats ?? EMPTY_STATS,
    discards: imported.discards ?? [],
  }
}
