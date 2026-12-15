import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs"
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

const MigrationRow = Schema.Struct({ id: Schema.String })

const MIGRATIONS = [
  {
    id: "settings-v1",
    statements: [
      "CREATE TABLE IF NOT EXISTS setting (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)",
      "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)",
    ],
  },
] as const

const LEGACY_IMPORTED = "legacy-imported"

const WINDOW_STATE_IMPORTED = "window-state-imported:"

const cache = new Map<string, SettingsStore>()

export type SettingsStore = ReturnType<typeof createSettingsStore>

// Main-process settings only (onboarding, default server, window list, appearance, plugin storage). Each write is a
// small committed transaction, so a crash keeps every earlier value and no whole-file rewrite or rename is needed.
// Windows refuses to rename over a file that a scanner still holds; SQLite never renames anything.
//
// Opening a store reads but does not create its file: the first-launch check scans userData before the storage layer
// starts, and a file created by that read would look like evidence of an earlier launch.
//
// The store opens on first use, after app.setPath("userData", ...) has run, so the path is never the default one
// (e.g. bad: %APPDATA%\@vulkara\desktop\vulkara.settings vs good: %APPDATA%\changhong.vulkara.desktop.dev\...).
export function getStore(name = SETTINGS_STORE) {
  const cached = cache.get(name)

  if (cached) return cached
  const userData = electron.app.getPath("userData")

  const next = createSettingsStore({
    file: path.join(userData, `${name}.sqlite`),
    legacy: path.join(userData, name),
    windowStatesDir: name === SETTINGS_STORE ? userData : undefined,
  })

  cache.set(name, next)

  return next
}

export function createSettingsStore(input: {
  readonly file: string
  readonly legacy: string
  readonly windowStatesDir?: string
}) {
  let database: DatabaseSync | undefined
  let readStatement: ReturnType<DatabaseSync["prepare"]> | undefined
  let upsertStatement: ReturnType<DatabaseSync["prepare"]> | undefined
  let removeStatement: ReturnType<DatabaseSync["prepare"]> | undefined
  let legacyRead: LegacyRead | undefined

  const legacy = () => (legacyRead ??= readLegacyFile(input.legacy))

  const open = () => {
    if (database) return database

    mkdirSync(path.dirname(input.file), { recursive: true })
    const db = new DatabaseSync(input.file)
    // Writes come from user actions and reads at startup, so NORMAL sync is the same trade the other stores make.
    db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL")
    migrate(db)
    importLegacy(db, input.legacy)

    if (input.windowStatesDir !== undefined) importWindowStates(db, input.windowStatesDir)
    database = db
    readStatement = db.prepare("SELECT value FROM setting WHERE key = ?")
    upsertStatement = db.prepare(
      "INSERT INTO setting (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    removeStatement = db.prepare("DELETE FROM setting WHERE key = ?")

    return db
  }

  return {
    path: input.file,
    get(key: string): Schema.Json | undefined {
      if (existsSync(input.file)) {
        open()
        const row = Option.getOrUndefined(Schema.decodeUnknownOption(Row)(readStatement!.get(key)))

        if (row === undefined) return undefined

        return Option.getOrUndefined(Schema.decodeUnknownOption(StoredValue)(row.value))
      }

      if (input.windowStatesDir !== undefined && key.startsWith("windowState:")) {
        const id = key.slice("windowState:".length)
        const state = readLegacyFile(path.join(input.windowStatesDir, `window-state-${id}.json`))

        if (state.status === "ok") return state.value
      }

      const values = legacy()

      if (values.status !== "ok") return undefined

      return Object.hasOwn(values.value, key) ? values.value[key] : undefined
    },
    set(key: string, value: Schema.Json) {
      if (value === undefined) throw new TypeError(`Use \`delete()\` to clear values: ${key}`)
      open()
      upsertStatement!.run(key, JSON.stringify(value))
    },
    delete(key: string) {
      open()
      removeStatement!.run(key)
    },
    close() {
      database?.close()
      database = undefined
      readStatement = undefined
      upsertStatement = undefined
      removeStatement = undefined
      legacyRead = undefined
    },
  }
}

type LegacyRead =
  | { readonly status: "absent" }
  | { readonly status: "unreadable" }
  | { readonly status: "corrupt" }
  | { readonly status: "ok"; readonly value: Record<string, Schema.Json> }

function readLegacyFile(file: string): LegacyRead {
  if (!existsSync(file)) return { status: "absent" }

  let raw: string

  try {
    raw = readFileSync(file, "utf8")
  } catch (error) {
    console.warn("[settings] legacy store is unreadable, retrying on the next launch", { file, error })

    return { status: "unreadable" }
  }

  const parsed = Option.getOrUndefined(Schema.decodeUnknownOption(LegacyFile)(raw))

  if (parsed === undefined) {
    setAsideCorrupt(file)

    return { status: "corrupt" }
  }

  return { status: "ok", value: parsed }
}

function setAsideCorrupt(file: string) {
  try {
    renameSync(file, `${file}.corrupt`)
    console.warn("[settings] legacy store is not valid JSON, set aside", { file: `${file}.corrupt` })
  } catch (error) {
    console.warn("[settings] legacy store is not valid JSON and could not be set aside", { file, error })
  }
}

function migrate(db: DatabaseSync) {
  db.exec("CREATE TABLE IF NOT EXISTS migration (id TEXT PRIMARY KEY, time_completed INTEGER NOT NULL)")

  const recorded = Option.getOrElse(
    Schema.decodeUnknownOption(Schema.Array(MigrationRow))(db.prepare("SELECT id FROM migration").all()),
    () => [],
  )

  const applied = new Set(recorded.map((row) => row.id))
  const pending = MIGRATIONS.filter((migration) => !applied.has(migration.id))

  if (pending.length === 0) return
  db.exec("BEGIN")

  try {
    const record = db.prepare("INSERT INTO migration (id, time_completed) VALUES (?, ?)")
    pending.forEach((migration) => {
      migration.statements.forEach((statement) => db.exec(statement))
      record.run(migration.id, Date.now())
    })
    db.exec("COMMIT")
  } catch (error) {
    db.exec("ROLLBACK")
    throw error
  }
}

function metaGet(db: DatabaseSync, key: string) {
  const row = Option.getOrUndefined(
    Schema.decodeUnknownOption(Row)(db.prepare("SELECT value FROM meta WHERE key = ?").get(key)),
  )

  return row?.value
}

function metaSet(db: DatabaseSync, key: string, value: string) {
  db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(
    key,
    value,
  )
}

function transaction(db: DatabaseSync, work: () => void) {
  db.exec("BEGIN")

  try {
    work()
    db.exec("COMMIT")
  } catch (error) {
    db.exec("ROLLBACK")
    throw error
  }
}

// Imports the JSON profile once. Rows already in SQLite win, so a value written since the last launch is never
// overwritten. A file a scanner holds is left in place and retried on the next launch.
function importLegacy(db: DatabaseSync, file: string) {
  if (!existsSync(file)) return

  if (metaGet(db, LEGACY_IMPORTED) === undefined) {
    const read = readLegacyFile(file)

    if (read.status === "unreadable") return

    if (read.status === "ok") {
      const insert = db.prepare("INSERT OR IGNORE INTO setting (key, value) VALUES (?, ?)")

      transaction(db, () => {
        Object.entries(read.value).forEach(([key, value]) => insert.run(key, JSON.stringify(value)))
        metaSet(db, LEGACY_IMPORTED, "true")
      })
    }
  }

  removeFile(file)
}

// One settings row per window, imported from the JSON files electron-window-state wrote. The marker survives a
// removal that failed, so a file left behind is removed on a later launch and never imported again.
function importWindowStates(db: DatabaseSync, directory: string) {
  let names: string[]

  try {
    names = readdirSync(directory)
  } catch {
    return
  }

  for (const name of names.filter((entry) => /^window-state-.+\.json$/.test(entry))) {
    const file = path.join(directory, name)
    const marker = `${WINDOW_STATE_IMPORTED}${name}`

    if (metaGet(db, marker) === undefined) {
      const read = readLegacyFile(file)

      if (read.status === "unreadable" || read.status === "absent") continue

      if (read.status === "ok") {
        const id = name.slice("window-state-".length, -".json".length)
        const key = `windowState:${id}`

        transaction(db, () => {
          db.prepare("INSERT OR IGNORE INTO setting (key, value) VALUES (?, ?)").run(key, JSON.stringify(read.value))
          metaSet(db, marker, "true")
        })
      }
    }

    removeFile(file)
  }
}

// Best effort with a bounded retry: a scanner may hold the file for a moment, and the import marker keeps a file that
// survives from being imported again.
function removeFile(file: string) {
  try {
    rmSync(file, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch {
    // Left for the next launch; see above.
  }
}
