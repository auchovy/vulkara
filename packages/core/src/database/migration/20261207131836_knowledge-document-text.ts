import { Effect } from "effect"
import type { DatabaseMigration } from "../migration.js"

const migration: DatabaseMigration.Migration = {
  id: "20261207131836_knowledge-document-text",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE \`knowledge_document_text\` (
          \`library_id\` text NOT NULL,
          \`path\` text NOT NULL,
          \`text\` text NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL,
          CONSTRAINT \`knowledge_document_text_pk\` PRIMARY KEY(\`library_id\`, \`path\`),
          CONSTRAINT \`fk_knowledge_document_text_library_id_knowledge_library_id_fk\` FOREIGN KEY (\`library_id\`) REFERENCES \`knowledge_library\`(\`id\`) ON DELETE CASCADE
        );
      `)
    })
  },
}

export default migration
