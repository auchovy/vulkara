import { Effect } from "effect"
import type { DatabaseMigration } from "../migration.js"

const migration: DatabaseMigration.Migration = {
  id: "20261212150000_inbox-delivery-kinbox",
  up(tx) {
    return Effect.gen(function* () {
      // The queued delivery mode was renamed; pending rows keep meaning "after the current work".
      yield* tx.run(`UPDATE \`session_inbox\` SET \`delivery\` = 'kinbox' WHERE \`delivery\` = 'queue';`)
    })
  },
}

export default migration
