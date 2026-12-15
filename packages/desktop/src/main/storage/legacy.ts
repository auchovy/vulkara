import { eq } from "drizzle-orm"
import { Effect, FileSystem, Option, Path, Schema } from "effect"
import type { Database } from "./database"
import { removeFile } from "./remove-file"
import { state } from "./schema"

/** The namespace of one marker row per imported file; the renderer never asks for it. */
const IMPORTED = "$legacy"

const DRAFT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

const DRAFT_KEEP_RECENT = 100

const Entries = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))

const decode = Schema.decodeUnknownOption(Entries)

type Candidate = { name: string; path: string; modified: number; entries: Record<string, unknown> }

// Before the state table existed, every namespace the renderer persisted was an electron-store
// JSON file in userData. Copy them into SQLite once and remove them; this is the only place the
// storage layer touches the filesystem, and it runs before the first renderer request.
export const importLegacyStores = Effect.fn("DesktopStorage.importLegacyStores")(function* (
  db: Database,
  userData: string,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const names = (yield* fs.readDirectory(userData).pipe(Effect.orElseSucceed(() => []))).filter(isStoreFile)

  const files = yield* Effect.forEach(
    names,
    Effect.fnUntraced(function* (name) {
      const file = path.join(userData, name)
      const stats = yield* fs.stat(file).pipe(Effect.orElseSucceed(() => undefined))

      if (stats?.type !== "File") return
      const raw = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => undefined))

      if (raw === undefined) return
      const entries = decode(raw)

      if (Option.isNone(entries)) {
        yield* Effect.logWarning("legacy store is not readable, leaving it in place", { name })

        return
      }

      return {
        name,
        path: file,
        modified: Option.getOrElse(stats.mtime, () => new Date(0)).getTime(),
        entries: entries.value,
      } satisfies Candidate
    }),
    { concurrency: 5 },
  )

  const candidates = files.filter((file) => !!file)

  // A file imported earlier is only still here because its removal failed. Importing it again would bring back the
  // keys the user has since deleted, so it is skipped.
  const done = new Set(
    db
      .select({ key: state.key })
      .from(state)
      .where(eq(state.name, IMPORTED))
      .all()
      .map((row) => row.key),
  )

  const pending = candidates.filter((file) => !done.has(file.name))

  const kept = new Set(
    pending
      .filter((file) => isDraft(file.name) && Object.keys(file.entries).length > 0)
      .filter((file) => Date.now() - file.modified <= DRAFT_RETENTION_MS)
      .sort((a, b) => b.modified - a.modified)
      .slice(0, DRAFT_KEEP_RECENT)
      .map((file) => file.name),
  )

  const rows = pending
    .filter((file) => !isDraft(file.name) || kept.has(file.name))
    .flatMap((file) =>
      Object.entries(file.entries).map(([key, value]) => ({
        name: file.name,
        key,
        value: typeof value === "string" ? value : JSON.stringify(value),
        updated_at: file.modified,
      })),
    )

  const markers = pending.map((file) => ({ name: IMPORTED, key: file.name, value: "", updated_at: Date.now() }))

  // Existing rows win: a file left behind by an interrupted import must not overwrite newer state.
  db.transaction((tx) => {
    rows.forEach((row) => tx.insert(state).values(row).onConflictDoNothing().run())
    markers.forEach((marker) => tx.insert(state).values(marker).onConflictDoNothing().run())
  })

  // Best effort: Windows can refuse to delete a file another process still holds, and the marker keeps the next launch
  // from importing it again.
  const removed = yield* Effect.forEach(
    candidates,
    (file) =>
      Effect.gen(function* () {
        const gone = yield* Effect.promise(() => removeFile(file.path))

        if (gone) return file.name
        yield* Effect.logWarning("legacy store is still in use, left in place", { name: file.name })

        return undefined
      }),
    { concurrency: "unbounded" },
  )

  return {
    imported: rows.length,
    removed: removed.filter((name): name is string => name !== undefined),
  }
})

// Store files written before the rename keep the `vulkara.` prefix, so both spellings are imported.
function isStoreFile(name: string) {
  return name === "default.dat" || /^(?:vulkara|vulkara)\..+\.dat$/.test(name)
}

function isDraft(name: string) {
  return name.startsWith("vulkara.draft.") || name.startsWith("vulkara.draft.")
}
