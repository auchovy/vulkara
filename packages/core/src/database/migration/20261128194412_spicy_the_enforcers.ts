import { Effect } from "effect"
import type { DatabaseMigration } from "../migration.js"

const migration: DatabaseMigration.Migration = {
  id: "20261128194412_spicy_the_enforcers",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE \`context_delivery\` (
          \`session_id\` text NOT NULL,
          \`entry\` text NOT NULL,
          \`text_hash\` text NOT NULL,
          \`epoch\` integer NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL,
          CONSTRAINT \`context_delivery_pk\` PRIMARY KEY(\`session_id\`, \`entry\`)
        );
      `)
      yield* tx.run(
        `CREATE INDEX \`context_delivery_session_epoch_idx\` ON \`context_delivery\` (\`session_id\`,\`epoch\`);`,
      )
    })
  },
}

export default migration
