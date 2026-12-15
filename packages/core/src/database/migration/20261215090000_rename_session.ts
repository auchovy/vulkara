import { sql } from "drizzle-orm"
import { Effect } from "effect"
import type { DatabaseMigration } from "../migration.js"

const migration: DatabaseMigration.Migration = {
  id: "20261215090000_rename_session",
  up(tx) {
    return Effect.gen(function* () {
      const legacy = yield* tx.get<{ name: string }>(
        sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'session_v2'`,
      )
      const current = yield* tx.get<{ name: string }>(
        sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'session'`,
      )
      if (!legacy && !current) return yield* Effect.die(new Error("Neither session nor session_v2 table exists"))
      if (legacy) yield* tx.run(`ALTER TABLE \`session_v2\` RENAME TO \`session\`;`)
      for (const index of [
        "session_v2_project_idx",
        "session_v2_workspace_idx",
        "session_v2_parent_idx",
        "session_v2_time_suspended_idx",
        "session_v2_time_trashed_idx",
      ])
        yield* tx.run(`DROP INDEX IF EXISTS \`${index}\`;`)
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
