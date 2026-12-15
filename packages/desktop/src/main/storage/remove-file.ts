import { existsSync } from "node:fs"
import { rm } from "node:fs/promises"

// Recursive is what enables the bounded retry: Node only honours maxRetries while removing a tree, and Windows can
// hold a file briefly while a scanner or indexer reads it.
const OPTIONS = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 } as const

/** Removes one file, retrying a brief Windows lock, and reports whether it is gone afterwards. */
export async function removeFile(file: string) {
  try {
    await rm(file, OPTIONS)
  } catch {
    // Checked below: a locked file is left for the next launch.
  }

  return !existsSync(file)
}
