import { Effect } from "effect"
import type { DatabaseMigration } from "../migration.js"

const migration: DatabaseMigration.Migration = {
  id: "20261206081028_knowledge-library-state",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE \`knowledge_discard\` (
          \`library_id\` text NOT NULL,
          \`reason\` text NOT NULL,
          \`path\` text NOT NULL,
          \`name\` text NOT NULL,
          \`matched\` text,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL,
          CONSTRAINT \`knowledge_discard_pk\` PRIMARY KEY(\`library_id\`, \`reason\`, \`path\`),
          CONSTRAINT \`fk_knowledge_discard_library_id_knowledge_library_id_fk\` FOREIGN KEY (\`library_id\`) REFERENCES \`knowledge_library\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`knowledge_folder\` (
          \`library_id\` text NOT NULL,
          \`path\` text NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL,
          CONSTRAINT \`knowledge_folder_pk\` PRIMARY KEY(\`library_id\`, \`path\`),
          CONSTRAINT \`fk_knowledge_folder_library_id_knowledge_library_id_fk\` FOREIGN KEY (\`library_id\`) REFERENCES \`knowledge_library\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`knowledge_source\` (
          \`library_id\` text NOT NULL,
          \`path\` text NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL,
          CONSTRAINT \`knowledge_source_pk\` PRIMARY KEY(\`library_id\`, \`path\`),
          CONSTRAINT \`fk_knowledge_source_library_id_knowledge_library_id_fk\` FOREIGN KEY (\`library_id\`) REFERENCES \`knowledge_library\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`ALTER TABLE \`knowledge_document\` ADD \`signature\` text DEFAULT '' NOT NULL;`)
      yield* tx.run(`ALTER TABLE \`knowledge_document\` ADD \`length\` integer DEFAULT 0 NOT NULL;`)
      yield* tx.run(`ALTER TABLE \`knowledge_document\` ADD \`root\` text DEFAULT '' NOT NULL;`)
      yield* tx.run(`ALTER TABLE \`knowledge_document\` ADD \`source\` text DEFAULT '' NOT NULL;`)
      yield* tx.run(`ALTER TABLE \`knowledge_document\` ADD \`label\` text;`)
      yield* tx.run(`ALTER TABLE \`knowledge_document\` ADD \`folder\` text;`)
      yield* tx.run(`ALTER TABLE \`knowledge_document\` ADD \`favorite\` integer DEFAULT false NOT NULL;`)
      yield* tx.run(`ALTER TABLE \`knowledge_document\` ADD \`opened_at\` integer;`)
      yield* tx.run(`ALTER TABLE \`knowledge_document\` ADD \`deleted_at\` integer;`)
      yield* tx.run(`ALTER TABLE \`knowledge_document\` ADD \`flag_reason\` text;`)
      yield* tx.run(`ALTER TABLE \`knowledge_document\` ADD \`time_created\` integer DEFAULT 0 NOT NULL;`)
      yield* tx.run(`ALTER TABLE \`knowledge_document\` ADD \`time_updated\` integer DEFAULT 0 NOT NULL;`)
      yield* tx.run(`ALTER TABLE \`knowledge_library\` ADD \`favorite\` integer DEFAULT false NOT NULL;`)
      yield* tx.run(`ALTER TABLE \`knowledge_library\` ADD \`opened_at\` integer;`)
      yield* tx.run(`ALTER TABLE \`knowledge_library\` ADD \`stat_scanned\` integer DEFAULT 0 NOT NULL;`)
      yield* tx.run(`ALTER TABLE \`knowledge_library\` ADD \`stat_kept\` integer DEFAULT 0 NOT NULL;`)
      yield* tx.run(`ALTER TABLE \`knowledge_library\` ADD \`stat_duplicates\` integer DEFAULT 0 NOT NULL;`)
      yield* tx.run(`ALTER TABLE \`knowledge_library\` ADD \`stat_similar\` integer DEFAULT 0 NOT NULL;`)
      yield* tx.run(`ALTER TABLE \`knowledge_library\` ADD \`stat_skipped\` integer DEFAULT 0 NOT NULL;`)
    })
  },
}

export default migration
