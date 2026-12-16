import type { DatabaseMigration } from "../migration.js"

// Cached turn diff bodies may have compared normalized and raw line endings across snapshots.
const migration: DatabaseMigration.Migration = {
  id: "20261216235000_clear_turn_diff",
  up(tx) {
    return tx.run(`DELETE FROM \`session_turn_diff\`;`)
  },
}

export default migration
