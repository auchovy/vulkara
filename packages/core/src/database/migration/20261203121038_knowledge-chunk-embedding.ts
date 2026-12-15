import { Effect } from "effect"
import type { DatabaseMigration } from "../migration.js"

const migration: DatabaseMigration.Migration = {
  id: "20261203121038_knowledge-chunk-embedding",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`knowledge_chunk\` ADD \`embedding\` blob;`)
      yield* tx.run(`ALTER TABLE \`knowledge_chunk\` ADD \`embed_version\` text;`)
    })
  },
}

export default migration
