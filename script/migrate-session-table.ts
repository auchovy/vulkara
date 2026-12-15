#!/usr/bin/env bun
/**
 * Migrate a Vulkara SQLite database from the legacy `session_v2` table name to `session`.
 *
 * Usage:
 *   bun script/migrate-session-table.ts <database-path>
 *
 * Close the running client before running this script. The script is idempotent: if the
 * database has already been migrated it verifies the indexes and exits successfully.
 */
import { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"

const INPUT = process.argv[2]
const MIGRATION_ID = "20261215090000_rename_session"
const requiredColumns = ["id", "project_id", "workspace_id", "parent_id", "time_suspended", "time_trashed"]
const legacyArchiveTable = "session_v1_legacy"
const legacyIndexes = [
  "session_v2_project_idx",
  "session_v2_workspace_idx",
  "session_v2_parent_idx",
  "session_v2_time_suspended_idx",
  "session_v2_time_trashed_idx",
]

if (!INPUT) {
  console.error("Usage: bun script/migrate-session-table.ts <database-path>")
  process.exit(1)
}

const filename = path.resolve(INPUT.replace(/^~(?=$|\/)/, homedir()))
if (!existsSync(filename)) {
  console.error(`Database not found: ${filename}`)
  process.exit(1)
}

const db = new Database(filename)
try {
  db.exec("PRAGMA busy_timeout = 5000")
  // SQLite only rewrites child REFERENCES clauses on ALTER TABLE RENAME when
  // foreign keys are enabled; the transaction below fails if any remain stale.
  db.exec("PRAGMA foreign_keys = ON")

  const hasTable = (name: string) =>
    db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== null
  const columnsOf = (name: string) =>
    new Set(
      (db.query(`SELECT name FROM pragma_table_info('${name}')`).all() as Array<{ name: string }>).map(
        (column) => column.name,
      ),
    )
  const missingColumns = (columns: Set<string>) => requiredColumns.filter((column) => !columns.has(column))
  const v2 = hasTable("session_v2")
  const current = hasTable("session")
  if (!v2 && !current) throw new Error(`Neither session nor session_v2 table exists in ${filename}`)

  let archiveLegacy = false
  if (v2 && current) {
    const v2Missing = missingColumns(columnsOf("session_v2"))
    const currentMissing = missingColumns(columnsOf("session"))
    if (v2Missing.length || currentMissing.length === 0)
      throw new Error(`Both session and session_v2 tables exist in ${filename} and cannot be safely distinguished`)
    if (!hasTable("kv"))
      throw new Error(
        `Legacy session table remains in ${filename} without a completed V1 migration; refusing to archive it`,
      )
    const completed = db
      .query("SELECT 1 FROM kv WHERE key = 'migration.v1-v2' AND json_extract(value, '$.phase') = 'completed' LIMIT 1")
      .get()
    if (!completed)
      throw new Error(
        `Legacy session table remains in ${filename} after an incomplete V1 migration; refusing to archive it`,
      )
    const unimported = db.query("SELECT id FROM session WHERE id NOT IN (SELECT id FROM session_v2) LIMIT 1").get()
    if (unimported)
      throw new Error(
        `Legacy session table in ${filename} contains rows missing from session_v2; refusing to archive it`,
      )
    if (hasTable(legacyArchiveTable))
      throw new Error(`Archive table ${legacyArchiveTable} already exists in ${filename}`)
    archiveLegacy = true
  }

  const source = v2 ? "session_v2" : "session"
  const missing = missingColumns(columnsOf(source))
  if (missing.length)
    throw new Error(`Legacy ${source} table in ${filename} is missing required columns: ${missing.join(", ")}`)

  const outcome = db.transaction(() => {
    const before = (db.query(`SELECT count(*) AS count FROM \`${source}\``).get() as { count: number }).count

    if (archiveLegacy) {
      const legacySessionIndexes = db
        .query(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'session' AND name NOT LIKE 'sqlite_%'",
        )
        .all() as Array<{ name: string }>
      for (const index of legacySessionIndexes) db.exec(`DROP INDEX IF EXISTS \`${index.name}\``)
      db.exec(`ALTER TABLE \`session\` RENAME TO \`${legacyArchiveTable}\``)
    }
    if (source === "session_v2") db.exec("ALTER TABLE `session_v2` RENAME TO `session`")
    for (const index of legacyIndexes) db.exec(`DROP INDEX IF EXISTS \`${index}\``)
    db.exec("CREATE INDEX IF NOT EXISTS `session_project_idx` ON `session` (`project_id`)")
    db.exec("CREATE INDEX IF NOT EXISTS `session_workspace_idx` ON `session` (`workspace_id`)")
    db.exec("CREATE INDEX IF NOT EXISTS `session_parent_idx` ON `session` (`parent_id`)")
    db.exec(
      'CREATE INDEX IF NOT EXISTS `session_time_suspended_idx` ON `session` (`time_suspended`) WHERE "session"."time_suspended" is not null',
    )
    db.exec(
      'CREATE INDEX IF NOT EXISTS `session_time_trashed_idx` ON `session` (`time_trashed`) WHERE "session"."time_trashed" is not null',
    )

    const after = (db.query("SELECT count(*) AS count FROM `session`").get() as { count: number }).count
    if (after !== before) throw new Error(`Session row count changed during migration: ${before} -> ${after}`)

    const tables = db
      .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string }>
    const stale = tables
      .filter((item) => {
        const references = db
          .query(`SELECT "table" AS ref FROM pragma_foreign_key_list('${item.name}')`)
          .all() as Array<{ ref: string }>
        return references.some((reference) => reference.ref === "session_v2")
      })
      .map((item) => item.name)
    if (stale.length) throw new Error(`Foreign key references to session_v2 were not rewritten in: ${stale.join(", ")}`)

    const violations = db.query("PRAGMA foreign_key_check").all()
    if (violations.length) throw new Error(`Foreign key check failed: ${JSON.stringify(violations)}`)

    db.exec("CREATE TABLE IF NOT EXISTS `migration` (`id` TEXT PRIMARY KEY, `time_completed` INTEGER NOT NULL)")
    db.query("INSERT OR IGNORE INTO `migration` (`id`, `time_completed`) VALUES (?, ?)").run(MIGRATION_ID, Date.now())
    return { after }
  })()

  console.log(
    source === "session_v2"
      ? `Migrated ${filename}: session_v2 -> session (${outcome.after} rows preserved)`
      : `Already migrated ${filename}: session table present (${outcome.after} rows)`,
  )
} finally {
  db.close()
}
