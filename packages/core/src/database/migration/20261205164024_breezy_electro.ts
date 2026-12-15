import { Effect } from "effect"
import type { DatabaseMigration } from "../migration.js"

const migration: DatabaseMigration.Migration = {
  id: "20261205164024_breezy_electro",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`knowledge_document\` DROP COLUMN \`text\`;`)
    })
  },
}

export default migration
