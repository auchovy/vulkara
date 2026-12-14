import { Effect } from "effect"
import type { DatabaseMigration } from "./migration.js"

const schema: Omit<DatabaseMigration.Migration, "id"> = {
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE \`account_state\` (
          \`id\` integer PRIMARY KEY,
          \`active_account_id\` text,
          \`active_org_id\` text,
          CONSTRAINT \`fk_account_state_active_account_id_account_id_fk\` FOREIGN KEY (\`active_account_id\`) REFERENCES \`account\`(\`id\`) ON DELETE SET NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`account\` (
          \`id\` text PRIMARY KEY,
          \`email\` text NOT NULL,
          \`url\` text NOT NULL,
          \`access_token\` text NOT NULL,
          \`refresh_token\` text NOT NULL,
          \`token_expiry\` integer,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`control_account\` (
          \`email\` text NOT NULL,
          \`url\` text NOT NULL,
          \`access_token\` text NOT NULL,
          \`refresh_token\` text NOT NULL,
          \`token_expiry\` integer,
          \`active\` integer NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL,
          CONSTRAINT \`control_account_pk\` PRIMARY KEY(\`email\`, \`url\`)
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`credential\` (
          \`id\` text PRIMARY KEY,
          \`integration_id\` text,
          \`label\` text NOT NULL,
          \`value\` text NOT NULL,
          \`connector_id\` text,
          \`method_id\` text,
          \`active\` integer,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`event_sequence\` (
          \`aggregate_id\` text PRIMARY KEY,
          \`seq\` integer NOT NULL,
          \`owner_id\` text
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`event\` (
          \`id\` text PRIMARY KEY,
          \`aggregate_id\` text NOT NULL,
          \`seq\` integer NOT NULL,
          \`created\` integer DEFAULT 0 NOT NULL,
          \`type\` text NOT NULL,
          \`data\` text NOT NULL,
          CONSTRAINT \`fk_event_aggregate_id_event_sequence_aggregate_id_fk\` FOREIGN KEY (\`aggregate_id\`) REFERENCES \`event_sequence\`(\`aggregate_id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`job\` (
          \`notification_id\` text PRIMARY KEY,
          \`id\` text NOT NULL,
          \`session_id\` text NOT NULL,
          \`child_session_id\` text,
          \`kind\` text NOT NULL,
          \`title\` text,
          \`status\` text NOT NULL,
          \`output\` text,
          \`error\` text,
          \`recovery\` text NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`knowledge_chunk\` (
          \`id\` integer PRIMARY KEY AUTOINCREMENT,
          \`library_id\` text NOT NULL,
          \`path\` text NOT NULL,
          \`ordinal\` integer NOT NULL,
          \`text\` text NOT NULL,
          \`embedding\` blob,
          \`embed_version\` text,
          CONSTRAINT \`fk_knowledge_chunk_library_id_knowledge_library_id_fk\` FOREIGN KEY (\`library_id\`) REFERENCES \`knowledge_library\`(\`id\`) ON DELETE CASCADE
        );
      `)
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
        CREATE TABLE \`knowledge_document\` (
          \`library_id\` text NOT NULL,
          \`path\` text NOT NULL,
          \`name\` text NOT NULL,
          \`kind\` text NOT NULL,
          \`size\` integer NOT NULL,
          \`hash\` text NOT NULL,
          \`signature\` text DEFAULT '' NOT NULL,
          \`length\` integer DEFAULT 0 NOT NULL,
          \`root\` text DEFAULT '' NOT NULL,
          \`source\` text DEFAULT '' NOT NULL,
          \`label\` text,
          \`folder\` text,
          \`favorite\` integer DEFAULT false NOT NULL,
          \`opened_at\` integer,
          \`deleted_at\` integer,
          \`flag_reason\` text,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL,
          CONSTRAINT \`knowledge_document_pk\` PRIMARY KEY(\`library_id\`, \`path\`),
          CONSTRAINT \`fk_knowledge_document_library_id_knowledge_library_id_fk\` FOREIGN KEY (\`library_id\`) REFERENCES \`knowledge_library\`(\`id\`) ON DELETE CASCADE
        );
      `)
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
        CREATE TABLE \`knowledge_library\` (
          \`id\` text PRIMARY KEY,
          \`name\` text NOT NULL,
          \`description\` text,
          \`status\` text DEFAULT 'empty' NOT NULL,
          \`document_count\` integer DEFAULT 0 NOT NULL,
          \`chunk_count\` integer DEFAULT 0 NOT NULL,
          \`indexed_at\` integer,
          \`favorite\` integer DEFAULT false NOT NULL,
          \`opened_at\` integer,
          \`stat_scanned\` integer DEFAULT 0 NOT NULL,
          \`stat_kept\` integer DEFAULT 0 NOT NULL,
          \`stat_duplicates\` integer DEFAULT 0 NOT NULL,
          \`stat_similar\` integer DEFAULT 0 NOT NULL,
          \`stat_skipped\` integer DEFAULT 0 NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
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
      yield* tx.run(`
        CREATE TABLE \`project_knowledge\` (
          \`project_id\` text NOT NULL,
          \`library_id\` text NOT NULL,
          \`time_created\` integer NOT NULL,
          CONSTRAINT \`project_knowledge_pk\` PRIMARY KEY(\`project_id\`, \`library_id\`),
          CONSTRAINT \`fk_project_knowledge_project_id_project_id_fk\` FOREIGN KEY (\`project_id\`) REFERENCES \`project\`(\`id\`) ON DELETE CASCADE,
          CONSTRAINT \`fk_project_knowledge_library_id_knowledge_library_id_fk\` FOREIGN KEY (\`library_id\`) REFERENCES \`knowledge_library\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`kv\` (
          \`key\` text PRIMARY KEY,
          \`value\` text NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`memory_log\` (
          \`seq\` integer PRIMARY KEY AUTOINCREMENT,
          \`session_id\` text,
          \`scope\` text NOT NULL,
          \`query\` text NOT NULL,
          \`mode\` text NOT NULL,
          \`channels\` text NOT NULL,
          \`trigger_hits\` text NOT NULL,
          \`vector_hits\` text NOT NULL,
          \`lexical_hits\` text NOT NULL,
          \`injected\` text NOT NULL,
          \`skipped\` text NOT NULL,
          \`injected_chars\` integer NOT NULL,
          \`time_created\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`memory_source\` (
          \`memory_id\` text NOT NULL,
          \`kind\` text NOT NULL,
          \`ref\` text NOT NULL,
          CONSTRAINT \`memory_source_pk\` PRIMARY KEY(\`memory_id\`, \`kind\`, \`ref\`)
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`memory\` (
          \`id\` text NOT NULL,
          \`version\` integer NOT NULL,
          \`scope\` text NOT NULL,
          \`type\` text NOT NULL,
          \`status\` text NOT NULL,
          \`text\` text NOT NULL,
          \`tags\` text NOT NULL,
          \`tokens\` text NOT NULL,
          \`text_hash\` text NOT NULL,
          \`embedding\` blob,
          \`embed_version\` text,
          \`superseded_by\` text,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL,
          CONSTRAINT \`memory_pk\` PRIMARY KEY(\`id\`, \`version\`)
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`memory_token\` (
          \`token\` text NOT NULL,
          \`memory_id\` text NOT NULL,
          \`scope\` text NOT NULL,
          CONSTRAINT \`memory_token_pk\` PRIMARY KEY(\`token\`, \`memory_id\`)
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`memory_trigger\` (
          \`text\` text NOT NULL,
          \`memory_id\` text NOT NULL,
          CONSTRAINT \`memory_trigger_pk\` PRIMARY KEY(\`text\`, \`memory_id\`)
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`permission\` (
          \`id\` text PRIMARY KEY,
          \`project_id\` text NOT NULL,
          \`action\` text NOT NULL,
          \`resource\` text NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL,
          CONSTRAINT \`fk_permission_project_id_project_id_fk\` FOREIGN KEY (\`project_id\`) REFERENCES \`project\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`project_directory\` (
          \`project_id\` text NOT NULL,
          \`directory\` text NOT NULL,
          \`type\` text,
          \`strategy\` text,
          \`time_created\` integer NOT NULL,
          CONSTRAINT \`project_directory_pk\` PRIMARY KEY(\`project_id\`, \`directory\`),
          CONSTRAINT \`fk_project_directory_project_id_project_id_fk\` FOREIGN KEY (\`project_id\`) REFERENCES \`project\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`project\` (
          \`id\` text PRIMARY KEY,
          \`worktree\` text NOT NULL,
          \`vcs\` text,
          \`name\` text,
          \`icon_url\` text,
          \`icon_url_override\` text,
          \`icon_color\` text,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL,
          \`time_initialized\` integer,
          \`time_active\` integer DEFAULT 0 NOT NULL,
          \`time_archived\` integer,
          \`time_trashed\` integer,
          \`sandboxes\` text NOT NULL,
          \`commands\` text,
          \`prompt\` text
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`schedule\` (
          \`id\` text PRIMARY KEY,
          \`session_id\` text,
          \`name\` text,
          \`action\` text NOT NULL,
          \`check\` text,
          \`when\` text NOT NULL,
          \`tz\` text NOT NULL,
          \`status\` text DEFAULT 'active' NOT NULL,
          \`next_due_at\` integer,
          \`ends_at\` integer,
          \`remaining_runs\` integer,
          \`run_count\` integer DEFAULT 0 NOT NULL,
          \`checks\` integer DEFAULT 0 NOT NULL,
          \`failures\` integer DEFAULT 0 NOT NULL,
          \`last_fired_at\` integer,
          \`last_message_id\` text,
          \`last_outcome\` text,
          \`retry_at\` integer,
          \`state\` text,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL,
          CONSTRAINT \`fk_schedule_session_id_session_v2_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session_v2\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`blob_ref\` (
          \`session_id\` text NOT NULL,
          \`message_id\` text NOT NULL,
          \`hash\` text NOT NULL,
          \`seq\` integer NOT NULL,
          CONSTRAINT \`blob_ref_pk\` PRIMARY KEY(\`session_id\`, \`message_id\`, \`hash\`),
          CONSTRAINT \`fk_blob_ref_session_id_session_v2_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session_v2\`(\`id\`) ON DELETE CASCADE,
          CONSTRAINT \`fk_blob_ref_hash_blob_hash_fk\` FOREIGN KEY (\`hash\`) REFERENCES \`blob\`(\`hash\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`blob\` (
          \`hash\` text PRIMARY KEY,
          \`mime\` text NOT NULL,
          \`bytes\` integer NOT NULL,
          \`width\` integer,
          \`height\` integer,
          \`data\` blob NOT NULL,
          \`time_created\` integer NOT NULL
        );
      `)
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
      yield* tx.run(`
        CREATE TABLE \`context_lineage\` (
          \`session_id\` text NOT NULL,
          \`epoch\` integer NOT NULL,
          \`prefix_version\` integer NOT NULL,
          \`parent_version\` integer,
          \`bump_reason\` text NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL,
          CONSTRAINT \`fk_context_lineage_session_id_session_v2_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session_v2\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`context_snapshot\` (
          \`session_id\` text PRIMARY KEY,
          \`epoch\` integer NOT NULL,
          \`prefix_version\` integer NOT NULL,
          \`parent_version\` integer,
          \`bump_reason\` text NOT NULL,
          \`baseline_epoch\` integer NOT NULL,
          \`agent_id\` text NOT NULL,
          \`model_id\` text DEFAULT '' NOT NULL,
          \`pending_advance\` integer DEFAULT false NOT NULL,
          \`parts\` text NOT NULL,
          \`tools\` text DEFAULT '[]' NOT NULL,
          \`baseline\` text DEFAULT '[]' NOT NULL,
          CONSTRAINT \`fk_context_snapshot_session_id_session_v2_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session_v2\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`instruction_blob\` (
          \`hash\` text PRIMARY KEY,
          \`value\` text
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`instruction_entry\` (
          \`session_id\` text NOT NULL,
          \`key\` text NOT NULL,
          \`value\` text,
          \`removed\` integer DEFAULT false NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL,
          CONSTRAINT \`instruction_entry_pk\` PRIMARY KEY(\`session_id\`, \`key\`),
          CONSTRAINT \`fk_instruction_entry_session_id_session_v2_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session_v2\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`instruction_state\` (
          \`session_id\` text PRIMARY KEY,
          \`epoch_start\` integer NOT NULL,
          \`through_seq\` integer NOT NULL,
          \`initial_values\` text NOT NULL,
          \`current_values\` text NOT NULL,
          \`notified_values\` text DEFAULT '{}' NOT NULL,
          \`notice_seq\` text DEFAULT '{}' NOT NULL,
          CONSTRAINT \`fk_instruction_state_session_id_session_v2_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session_v2\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`mcp_instruction\` (
          \`session_id\` text NOT NULL,
          \`server\` text NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL,
          CONSTRAINT \`mcp_instruction_pk\` PRIMARY KEY(\`session_id\`, \`server\`),
          CONSTRAINT \`fk_mcp_instruction_session_id_session_v2_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session_v2\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`session_inbox\` (
          \`id\` text PRIMARY KEY,
          \`session_id\` text NOT NULL,
          \`type\` text NOT NULL,
          \`payload\` text NOT NULL,
          \`delivery\` text NOT NULL,
          \`enqueued_seq\` integer NOT NULL,
          \`time_created\` integer NOT NULL,
          CONSTRAINT \`fk_session_inbox_session_id_session_v2_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session_v2\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`session_message\` (
          \`id\` text PRIMARY KEY,
          \`session_id\` text NOT NULL,
          \`type\` text NOT NULL,
          \`seq\` integer NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL,
          \`data\` text NOT NULL,
          CONSTRAINT \`fk_session_message_session_id_session_v2_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session_v2\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`session_part\` (
          \`message_id\` text NOT NULL,
          \`session_id\` text NOT NULL,
          \`ordinal\` integer NOT NULL,
          \`type\` text NOT NULL,
          \`call_id\` text,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL,
          \`data\` text NOT NULL,
          CONSTRAINT \`session_part_pk\` PRIMARY KEY(\`message_id\`, \`ordinal\`),
          CONSTRAINT \`fk_session_part_message_id_session_message_id_fk\` FOREIGN KEY (\`message_id\`) REFERENCES \`session_message\`(\`id\`) ON DELETE CASCADE,
          CONSTRAINT \`fk_session_part_session_id_session_v2_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session_v2\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`session_v2\` (
          \`id\` text PRIMARY KEY,
          \`project_id\` text NOT NULL,
          \`workspace_id\` text,
          \`parent_id\` text,
          \`subagent\` integer,
          \`fork_session_id\` text,
          \`fork_boundary\` text,
          \`slug\` text NOT NULL,
          \`directory\` text NOT NULL,
          \`path\` text,
          \`title\` text,
          \`version\` text NOT NULL,
          \`share_url\` text,
          \`summary_additions\` integer,
          \`summary_deletions\` integer,
          \`summary_files\` integer,
          \`summary_diffs\` text,
          \`metadata\` text,
          \`cost\` real DEFAULT 0 NOT NULL,
          \`tokens_input\` integer DEFAULT 0 NOT NULL,
          \`tokens_output\` integer DEFAULT 0 NOT NULL,
          \`tokens_reasoning\` integer DEFAULT 0 NOT NULL,
          \`tokens_cache_read\` integer DEFAULT 0 NOT NULL,
          \`tokens_cache_write\` integer DEFAULT 0 NOT NULL,
          \`stat_turns\` integer,
          \`stat_steps\` integer,
          \`stat_model_time\` integer,
          \`stat_tool_time\` integer,
          \`stat_output_tokens\` integer,
          \`stat_context_tokens\` integer,
          \`revert\` text,
          \`permission\` text,
          \`prompt\` text,
          \`agent\` text,
          \`model\` text,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL,
          \`time_busy\` integer,
          \`time_idle\` integer,
          \`time_viewed\` integer,
          \`idle_outcome\` text,
          \`time_compacting\` integer,
          \`time_archived\` integer,
          \`time_trashed\` integer,
          \`time_pinned\` integer,
          \`time_suspended\` integer,
          \`resume_attempts\` integer DEFAULT 0 NOT NULL,
          CONSTRAINT \`fk_session_v2_project_id_project_id_fk\` FOREIGN KEY (\`project_id\`) REFERENCES \`project\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`session_turn_diff\` (
          \`session_id\` text NOT NULL,
          \`from_message_id\` text NOT NULL,
          \`time_created\` integer NOT NULL,
          \`time_updated\` integer NOT NULL,
          \`data\` text NOT NULL,
          CONSTRAINT \`session_turn_diff_pk\` PRIMARY KEY(\`session_id\`, \`from_message_id\`),
          CONSTRAINT \`fk_session_turn_diff_session_id_session_v2_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session_v2\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`workspace\` (
          \`id\` text PRIMARY KEY,
          \`provider\` text NOT NULL,
          \`binding\` text,
          \`created_at\` integer NOT NULL,
          \`last_used_at\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`worktree\` (
          \`project_id\` text NOT NULL,
          \`directory\` text NOT NULL,
          \`strategy\` text,
          \`time_created\` integer NOT NULL,
          CONSTRAINT \`worktree_pk\` PRIMARY KEY(\`project_id\`, \`directory\`),
          CONSTRAINT \`fk_worktree_project_id_project_id_fk\` FOREIGN KEY (\`project_id\`) REFERENCES \`project\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`CREATE UNIQUE INDEX \`event_aggregate_seq_idx\` ON \`event\` (\`aggregate_id\`,\`seq\`);`)
      yield* tx.run(`CREATE INDEX \`event_aggregate_type_seq_idx\` ON \`event\` (\`aggregate_id\`,\`type\`,\`seq\`);`)
      yield* tx.run(`CREATE INDEX \`job_session_idx\` ON \`job\` (\`session_id\`);`)
      yield* tx.run(`CREATE INDEX \`job_child_session_idx\` ON \`job\` (\`child_session_id\`);`)
      yield* tx.run(`CREATE INDEX \`job_id_idx\` ON \`job\` (\`id\`);`)
      yield* tx.run(`CREATE INDEX \`knowledge_chunk_library_idx\` ON \`knowledge_chunk\` (\`library_id\`);`)
      yield* tx.run(`CREATE INDEX \`memory_log_time_idx\` ON \`memory_log\` (\`time_created\`);`)
      yield* tx.run(`CREATE INDEX \`memory_log_session_idx\` ON \`memory_log\` (\`session_id\`);`)
      yield* tx.run(`CREATE INDEX \`memory_source_lookup_idx\` ON \`memory_source\` (\`kind\`,\`ref\`);`)
      yield* tx.run(`CREATE INDEX \`memory_scope_status_idx\` ON \`memory\` (\`scope\`,\`status\`,\`time_updated\`);`)
      yield* tx.run(`CREATE INDEX \`memory_scope_hash_idx\` ON \`memory\` (\`scope\`,\`text_hash\`);`)
      yield* tx.run(`CREATE INDEX \`memory_token_memory_idx\` ON \`memory_token\` (\`memory_id\`);`)
      yield* tx.run(`CREATE INDEX \`memory_token_scope_idx\` ON \`memory_token\` (\`scope\`,\`memory_id\`);`)
      yield* tx.run(`CREATE INDEX \`memory_trigger_memory_idx\` ON \`memory_trigger\` (\`memory_id\`);`)
      yield* tx.run(
        `CREATE UNIQUE INDEX \`permission_project_action_resource_idx\` ON \`permission\` (\`project_id\`,\`action\`,\`resource\`);`,
      )
      yield* tx.run(`CREATE INDEX \`schedule_session_idx\` ON \`schedule\` (\`session_id\`);`)
      yield* tx.run(
        `CREATE INDEX \`schedule_due_idx\` ON \`schedule\` (\`next_due_at\`) WHERE "schedule"."status" = 'active' and "schedule"."next_due_at" is not null;`,
      )
      yield* tx.run(`CREATE INDEX \`blob_ref_hash_idx\` ON \`blob_ref\` (\`hash\`);`)
      yield* tx.run(`CREATE INDEX \`blob_ref_session_seq_idx\` ON \`blob_ref\` (\`session_id\`,\`seq\`);`)
      yield* tx.run(
        `CREATE INDEX \`context_delivery_session_epoch_idx\` ON \`context_delivery\` (\`session_id\`,\`epoch\`);`,
      )
      yield* tx.run(
        `CREATE UNIQUE INDEX \`context_lineage_session_prefix_version_idx\` ON \`context_lineage\` (\`session_id\`,\`prefix_version\`);`,
      )
      yield* tx.run(
        `CREATE INDEX \`session_inbox_session_delivery_seq_idx\` ON \`session_inbox\` (\`session_id\`,\`delivery\`,\`enqueued_seq\`);`,
      )
      yield* tx.run(
        `CREATE UNIQUE INDEX \`session_inbox_session_enqueued_seq_idx\` ON \`session_inbox\` (\`session_id\`,\`enqueued_seq\`);`,
      )
      yield* tx.run(
        `CREATE UNIQUE INDEX \`session_message_session_seq_idx\` ON \`session_message\` (\`session_id\`,\`seq\`);`,
      )
      yield* tx.run(
        `CREATE INDEX \`session_message_session_type_seq_idx\` ON \`session_message\` (\`session_id\`,\`type\`,\`seq\`);`,
      )
      yield* tx.run(
        `CREATE INDEX \`session_message_session_time_created_id_idx\` ON \`session_message\` (\`session_id\`,\`time_created\`,\`id\`);`,
      )
      yield* tx.run(`CREATE INDEX \`session_message_time_created_idx\` ON \`session_message\` (\`time_created\`);`)
      yield* tx.run(
        `CREATE INDEX \`session_part_session_message_idx\` ON \`session_part\` (\`session_id\`,\`message_id\`,\`ordinal\`);`,
      )
      yield* tx.run(`CREATE INDEX \`session_v2_project_idx\` ON \`session_v2\` (\`project_id\`);`)
      yield* tx.run(`CREATE INDEX \`session_v2_workspace_idx\` ON \`session_v2\` (\`workspace_id\`);`)
      yield* tx.run(`CREATE INDEX \`session_v2_parent_idx\` ON \`session_v2\` (\`parent_id\`);`)
      yield* tx.run(
        `CREATE INDEX \`session_v2_time_suspended_idx\` ON \`session_v2\` (\`time_suspended\`) WHERE "session_v2"."time_suspended" is not null;`,
      )
      yield* tx.run(
        `CREATE INDEX \`session_v2_time_trashed_idx\` ON \`session_v2\` (\`time_trashed\`) WHERE "session_v2"."time_trashed" is not null;`,
      )
    })
  },
}

export default schema
