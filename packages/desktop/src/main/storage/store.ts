import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { Option, Schema } from "effect"
import electron from "electron"

import { SETTINGS_STORE } from "./keys"

/** The JSON object electron-store wrote before the settings moved into SQLite. */
const LegacyFile = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))

/** A stored value is JSON text; a row that no longer decodes reads as absent. */
const StoredValue = Schema.fromJsonString(Schema.Json)

const Row = Schema.Struct({ value: Schema.String })

/** Set once a legacy file is imported, so a file whose removal failed is never imported again over a deleted key. */
const IMPORTED = "$legacyImported"

const cache = new Map<string, SettingsStore>()

export type SettingsStore = ReturnType<typeof createSettingsStore>

// Main-process settings only (onboarding, default server, window list, appearance, plugin storage). Each write is a
// small committed transaction, so a crash keeps every earlier value and no whole-file rewrite or rename is needed.
// Windows refuses to rename over a file that a scanner still holds; SQLite never renames anything.
//
// The store opens on first use, after app.setPath("userData", ...) has run, so the path is never the default one
// (e.g. bad: %APPDATA%\@vulkara\desktop\vulkara.settings vs good: %APPDATA%\changhong.vulkara.desktop.dev\...).
export function getStore(name = SETTINGS_STORE) {
  const cached = cache.get(name)

  if (cached) return cached
  const userData = electron.app.getPath("userData")
  const next = createSettingsStore({ file: path.join(userData, `${name}.sqlite`), legacy: path.join(userData, name) })
  cache.set(name, next)

  return next
}

export function createSettingsStore(input: { readonly file: string; readonly legacy: string }) {
  mkdirSync(path.dirname(input.file), { recursive: true })
  const db = new DatabaseSync(input.file)
  // Writes come from user actions and reads at startup, so NORMAL sync is the same trade the other stores make.
  db.exec(
    "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; CREATE TABLE IF NOT EXISTS setting (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)",
  )
  importLegacy(db, input.legacy)
  const read = db.prepare("SELECT value FROM setting WHERE key = ?")

  const upsert = db.prepare(
    "INSERT INTO setting (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  )

  const remove = db.prepare("DELETE FROM setting WHERE key = ?")

  return {
    path: input.file,
    get(key: string): Schema.Json | undefined {
      const row = Option.getOrUndefined(Schema.decodeUnknownOption(Row)(read.get(key)))

      if (row === undefined) return undefined

      return Option.getOrUndefined(Schema.decodeUnknownOption(StoredValue)(row.value))
    },
    set(key: string, value: Schema.Json) {
      if (value === undefined) throw new TypeError(`Use \`delete()\` to clear values: ${key}`)
      upsert.run(key, JSON.stringify(value))
    },
    delete(key: string) {
      remove.run(key)
    },
    close() {
      db.close()
    },
  }
}

// Imports the JSON profile once. Rows already in SQLite win, so a value written since the last launch is never
// overwritten. An unreadable file is left in place untouched.
function importLegacy(db: DatabaseSync, legacy: string) {
  if (!existsSync(legacy)) return

  if (db.prepare("SELECT 1 FROM setting WHERE key = ?").get(IMPORTED) === undefined) {
    const parsed = Option.getOrUndefined(Schema.decodeUnknownOption(LegacyFile)(readFileSync(legacy, "utf8")))

    if (parsed === undefined) return
    const insert = db.prepare("INSERT OR IGNORE INTO setting (key, value) VALUES (?, ?)")
    db.exec("BEGIN")
    Object.entries(parsed).forEach(([key, value]) => insert.run(key, JSON.stringify(value)))
    insert.run(IMPORTED, "true")
    db.exec("COMMIT")
  }

  removeLegacy(legacy)
}

// Best effort: the marker already keeps a file that survives removal from being imported again, so a file a scanner
// still holds costs nothing but its disk space until the next launch.
function removeLegacy(legacy: string) {
  try {
    rmSync(legacy, { force: true, maxRetries: 5, retryDelay: 100 })
  } catch {
    // Left for the next launch; see above.
  }
}
