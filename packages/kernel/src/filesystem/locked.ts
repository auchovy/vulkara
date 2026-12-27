import { rename } from "node:fs/promises"

// Windows refuses to rename a file for a moment while antivirus scanners or search indexers have it open, and it
// fails the same way on a plain overwrite. The lock is brief, so a short bounded retry clears it; an error that
// keeps coming back is a real failure and is thrown as it was.
const LOCKED = new Set(["EPERM", "EBUSY"])

const ATTEMPTS = 8

export async function renameLocked(from: string, to: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(from, to)
    } catch (error) {
      if (attempt >= ATTEMPTS || !isLocked(error)) throw error
      await Bun.sleep(attempt * 50)
    }
  }
}

function isLocked(error: unknown) {
  return error instanceof Error && "code" in error && typeof error.code === "string" && LOCKED.has(error.code)
}
