import { sql } from "drizzle-orm"
import { Effect } from "effect"
import type { DatabaseMigration } from "../migration.js"

const requiredColumns = ["id", "project_id", "workspace_id", "parent_id", "time_suspended", "time_trashed"] as const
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
      const legacy = yield* findTable("session_v2")
      const current = yield* findTable("session")
      if (!legacy && !current) return yield* Effect.die(new Error("Neither session nor session_v2 table exists"))
      if (legacy && current)
        return yield* Effect.die(
          new Error("Both session and session_v2 tables exist; refusing to guess which table is live"),
        )

      const table = legacy ? "session_v2" : "session"
      const columns = new Set(
        (yield* tx.all<{ name: string }>(sql`SELECT name FROM pragma_table_info(${table})`)).map(
          (column) => column.name,
        ),
      )
      const missing = requiredColumns.filter((column) => !columns.has(column))
      if (missing.length)
        return yield* Effect.die(new Error(`Legacy ${table} table is missing required columns: ${missing.join(", ")}`))

      // SQLite only rewrites child REFERENCES clauses on ALTER TABLE RENAME when
      // foreign keys are enabled. The connection sets PRAGMA foreign_keys = ON;
      // fail and roll back instead of committing dangling child references.
      if (legacy) yield* tx.run(`ALTER TABLE \`session_v2\` RENAME TO \`session\`;`)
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
