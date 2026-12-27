import { Effect } from "effect"
import type { DatabaseMigration } from "../migration.js"

const migration: DatabaseMigration.Migration = {
  id: "20261226175105_simplify-context-snapshot",
  up(tx) {
    return Effect.gen(function* () {
      // PMT ISSUE [261226]: 用表重建迁移保留旧快照数据：version 取 prefix_version，reason 取 bump_reason；同时删除谱系表。
      yield* tx.run(`
        CREATE TABLE \`__new_context_snapshot\` (
          \`session_id\` text PRIMARY KEY,
          \`version\` integer NOT NULL,
          \`reason\` text NOT NULL,
          \`baseline_epoch\` integer NOT NULL,
          \`agent_id\` text NOT NULL,
          \`model_id\` text DEFAULT '' NOT NULL,
          \`pending_advance\` integer DEFAULT false NOT NULL,
          \`parts\` text NOT NULL,
          \`tools\` text DEFAULT '[]' NOT NULL,
          \`baseline\` text DEFAULT '[]' NOT NULL,
          CONSTRAINT \`fk_context_snapshot_session_id_session_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`
        INSERT INTO \`__new_context_snapshot\` (\`session_id\`, \`version\`, \`reason\`, \`baseline_epoch\`, \`agent_id\`, \`model_id\`, \`pending_advance\`, \`parts\`, \`tools\`, \`baseline\`)
        SELECT \`session_id\`, \`prefix_version\`, \`bump_reason\`, \`baseline_epoch\`, \`agent_id\`, \`model_id\`, \`pending_advance\`, \`parts\`, \`tools\`, \`baseline\` FROM \`context_snapshot\`;
      `)
      yield* tx.run(`DROP TABLE \`context_snapshot\`;`)
      yield* tx.run(`ALTER TABLE \`__new_context_snapshot\` RENAME TO \`context_snapshot\`;`)
      yield* tx.run(`DROP INDEX IF EXISTS \`context_lineage_session_prefix_version_idx\`;`)
      yield* tx.run(`DROP TABLE \`context_lineage\`;`)
    })
  },
}

export default migration
