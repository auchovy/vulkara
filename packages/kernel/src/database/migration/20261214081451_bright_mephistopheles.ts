import { Effect } from "effect"
import type { DatabaseMigration } from "../migration.js"

const migration: DatabaseMigration.Migration = {
  id: "20261214081451_bright_mephistopheles",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`session_v2\` ADD \`time_trashed\` integer;`)
      yield* tx.run(
        `CREATE INDEX \`session_v2_time_trashed_idx\` ON \`session_v2\` (\`time_trashed\`) WHERE "session_v2"."time_trashed" is not null;`,
      )
    })
  },
}

export default migration
