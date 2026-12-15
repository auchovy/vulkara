import { sql } from "drizzle-orm"
import { Effect } from "effect"
import type { DatabaseMigration } from "../migration.js"

const requiredColumns = ["id", "project_id", "workspace_id", "parent_id", "time_suspended", "time_trashed"] as const
const legacyArchiveTable = "session_v1_legacy"
const legacyIndexes = [
  "session_v2_project_idx",
  "session_v2_workspace_idx",
  "session_v2_parent_idx",
  "session_v2_time_suspended_idx",
  "session_v2_time_trashed_idx",
]

const migration: DatabaseMigration.Migration = {
  id: "20261215090000_rename_session",
  up(tx) {
    return Effect.gen(function* () {
      const findTable = (name: string) =>
        tx.get<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${name}`)
      const columnsOf = (name: string) =>
        tx
          .all<{ name: string }>(sql`SELECT name FROM pragma_table_info(${name})`)
          .pipe(Effect.map((columns) => new Set(columns.map((column) => column.name))))
      const missingColumns = (columns: Set<string>) => requiredColumns.filter((column) => !columns.has(column))
      const v2 = yield* findTable("session_v2")
      const current = yield* findTable("session")
      if (!v2 && !current) return yield* Effect.die(new Error("Neither session nor session_v2 table exists"))

      if (v2 && current) {
        const v2Missing = missingColumns(yield* columnsOf("session_v2"))
        const currentMissing = missingColumns(yield* columnsOf("session"))
        // Old V1Migration users keep the legacy v1 `session` table alongside the live
        // `session_v2` table. Only a current-shaped session_v2 next to a non-current
        // legacy session is that known state; two current-shaped tables are ambiguous.
        if (v2Missing.length || currentMissing.length === 0)
          return yield* Effect.die(
            new Error("Both session and session_v2 tables exist and cannot be safely distinguished"),
          )
        if (!(yield* findTable("kv")))
          return yield* Effect.die(
            new Error("Legacy session table remains without a completed V1 migration; refusing to archive it"),
          )
        const completed = yield* tx.get(
          sql`SELECT 1 FROM kv WHERE key = 'migration.v1-v2' AND json_extract(value, '$.phase') = 'completed' LIMIT 1`,
        )
        if (!completed)
          return yield* Effect.die(
            new Error("Legacy session table remains after an incomplete V1 migration; refusing to archive it"),
          )
        const unimported = yield* tx.get(
          sql`SELECT id FROM session WHERE id NOT IN (SELECT id FROM session_v2) LIMIT 1`,
        )
        if (unimported)
          return yield* Effect.die(
            new Error("Legacy session table contains rows missing from session_v2; refusing to archive it"),
          )
        if (yield* findTable(legacyArchiveTable))
          return yield* Effect.die(new Error(`Archive table ${legacyArchiveTable} already exists`))
        const legacySessionIndexes = yield* tx.all<{ name: string }>(
          sql`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'session' AND name NOT LIKE 'sqlite_%'`,
        )
        for (const index of legacySessionIndexes) yield* tx.run(`DROP INDEX IF EXISTS \`${index.name}\`;`)
        // FK=ON makes SQLite rewrite the old v1 child tables to reference the archive.
        yield* tx.run(`ALTER TABLE \`session\` RENAME TO \`${legacyArchiveTable}\`;`)
      }

      const source = v2 ? "session_v2" : "session"
      const missing = missingColumns(yield* columnsOf(source))
      if (missing.length)
        return yield* Effect.die(new Error(`Legacy ${source} table is missing required columns: ${missing.join(", ")}`))

      // SQLite only rewrites child REFERENCES clauses on ALTER TABLE RENAME when
      // foreign keys are enabled. The connection sets PRAGMA foreign_keys = ON;
      // fail and roll back instead of committing dangling child references.
      if (source === "session_v2") yield* tx.run(`ALTER TABLE \`session_v2\` RENAME TO \`session\`;`)
      const tables = yield* tx.all<{ name: string }>(
        sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`,
      )
      const stale = yield* Effect.forEach(tables, (table) =>
        tx
          .all<{ table: string }>(sql`SELECT "table" FROM pragma_foreign_key_list(${table.name})`)
          .pipe(
            Effect.map((references) =>
              references.some((reference) => reference.table === "session_v2") ? [table.name] : [],
            ),
          ),
      ).pipe(Effect.map((names) => names.flat()))
      if (stale.length)
        return yield* Effect.die(
          new Error(`Foreign key references to session_v2 were not rewritten in: ${stale.join(", ")}`),
        )

      for (const index of legacyIndexes) yield* tx.run(`DROP INDEX IF EXISTS \`${index}\`;`)
      yield* tx.run(`CREATE INDEX IF NOT EXISTS \`session_project_idx\` ON \`session\` (\`project_id\`);`)
      yield* tx.run(`CREATE INDEX IF NOT EXISTS \`session_workspace_idx\` ON \`session\` (\`workspace_id\`);`)
      yield* tx.run(`CREATE INDEX IF NOT EXISTS \`session_parent_idx\` ON \`session\` (\`parent_id\`);`)
      yield* tx.run(
        `CREATE INDEX IF NOT EXISTS \`session_time_suspended_idx\` ON \`session\` (\`time_suspended\`) WHERE "session"."time_suspended" is not null;`,
      )
      yield* tx.run(
        `CREATE INDEX IF NOT EXISTS \`session_time_trashed_idx\` ON \`session\` (\`time_trashed\`) WHERE "session"."time_trashed" is not null;`,
      )
    })
  },
}

export default migration
