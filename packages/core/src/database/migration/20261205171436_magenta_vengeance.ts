import { Effect } from "effect"
import type { DatabaseMigration } from "../migration.js"

const migration: DatabaseMigration.Migration = {
  id: "20261205171436_magenta_vengeance",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`knowledge_library\` DROP COLUMN \`summary\`;`)
      yield* tx.run(`ALTER TABLE \`knowledge_library\` DROP COLUMN \`keywords\`;`)
      yield* tx.run(`ALTER TABLE \`knowledge_library\` DROP COLUMN \`model\`;`)
    })
  },
}

export default migration
