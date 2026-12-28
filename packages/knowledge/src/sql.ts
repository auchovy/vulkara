import { blob, index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core"
import type { Knowledge } from "@vulkara/schema/knowledge"
// PMT ISSUE [261228]: 知识库表定义迁入独立包，时间戳与项目外键仍引用 kernel 提供的基础定义。
import { Timestamps } from "@vulkara/kernel/database/schema.sql"
// PMT ISSUE [261228]: 项目知识关联表的外键定义改从 kernel 公共子路径引用。
import { ProjectTable } from "@vulkara/kernel/project/sql"
// PMT ISSUE [261228]: 项目 schema 类型改从 kernel 公共子路径引用。
import type { ProjectSchema } from "@vulkara/kernel/project/schema"

export const KnowledgeLibraryTable = sqliteTable("knowledge_library", {
  id: text().primaryKey(),
  name: text().notNull(),
  description: text(),
  status: text().$type<Knowledge.Status>().notNull().default("empty"),
  document_count: integer().notNull().default(0),
  chunk_count: integer().notNull().default(0),
  indexed_at: integer(),
  favorite: integer({ mode: "boolean" }).notNull().default(false),
  opened_at: integer(),
  // Import totals, accumulated so a card can explain what was deduplicated without replaying
  // every discard row.
  stat_scanned: integer().notNull().default(0),
  stat_kept: integer().notNull().default(0),
  stat_duplicates: integer().notNull().default(0),
  stat_similar: integer().notNull().default(0),
  stat_skipped: integer().notNull().default(0),
  ...Timestamps,
})

export const KnowledgeDocumentTable = sqliteTable(
  "knowledge_document",
  {
    library_id: text()
      .notNull()
      .references(() => KnowledgeLibraryTable.id, { onDelete: "cascade" }),
    path: text().notNull(),
    name: text().notNull(),
    kind: text().$type<Knowledge.DocumentKind>().notNull(),
    size: integer().notNull(),
    hash: text().notNull(),
    /** SimHash from the client, so a later import can spot a near-duplicate without its text. */
    signature: text().notNull().default(""),
    /** Length of the normalised text; short fingerprints are compared exactly only. */
    length: integer().notNull().default(0),
    /** Folder the document was imported from. */
    root: text().notNull().default(""),
    /** Absolute path of the original document. */
    source: text().notNull().default(""),
    label: text(),
    folder: text(),
    favorite: integer({ mode: "boolean" }).notNull().default(false),
    opened_at: integer(),
    /** Set while the document sits in the trash. */
    deleted_at: integer(),
    /** Why an import judged the document off-topic; empty string for a hand-made mark. */
    flag_reason: text(),
    ...Timestamps,
  },
  (table) => [primaryKey({ columns: [table.library_id, table.path] })],
)

export const KnowledgeChunkTable = sqliteTable(
  "knowledge_chunk",
  {
    id: integer().primaryKey({ autoIncrement: true }),
    library_id: text()
      .notNull()
      .references(() => KnowledgeLibraryTable.id, { onDelete: "cascade" }),
    path: text().notNull(),
    ordinal: integer().notNull(),
    text: text().notNull(),
    /** L2-normalized bge vector (Float32), or null while the index run is still pending. */
    embedding: blob({ mode: "buffer" }),
    /** The recipe that produced `embedding`; a different version is re-embedded. */
    embed_version: text(),
  },
  (table) => [index("knowledge_chunk_library_idx").on(table.library_id)],
)

/**
 * The document text exactly as it was imported. Slices are rewritten whenever the chunking rules
 * change, and a table-aware slice repeats its header, so the slices can no longer be joined back into
 * the original; the reader needs the source itself.
 */
export const KnowledgeDocumentTextTable = sqliteTable(
  "knowledge_document_text",
  {
    library_id: text()
      .notNull()
      .references(() => KnowledgeLibraryTable.id, { onDelete: "cascade" }),
    path: text().notNull(),
    text: text().notNull(),
    ...Timestamps,
  },
  (table) => [primaryKey({ columns: [table.library_id, table.path] })],
)

/** A folder the user created to file documents into. */
export const KnowledgeFolderTable = sqliteTable(
  "knowledge_folder",
  {
    library_id: text()
      .notNull()
      .references(() => KnowledgeLibraryTable.id, { onDelete: "cascade" }),
    path: text().notNull(),
    ...Timestamps,
  },
  (table) => [primaryKey({ columns: [table.library_id, table.path] })],
)

/** A folder or file an import read content from. */
export const KnowledgeSourceTable = sqliteTable(
  "knowledge_source",
  {
    library_id: text()
      .notNull()
      .references(() => KnowledgeLibraryTable.id, { onDelete: "cascade" }),
    path: text().notNull(),
    ...Timestamps,
  },
  (table) => [primaryKey({ columns: [table.library_id, table.path] })],
)

/** One file an import left out, kept so the workspace can explain every decision. */
export const KnowledgeDiscardTable = sqliteTable(
  "knowledge_discard",
  {
    library_id: text()
      .notNull()
      .references(() => KnowledgeLibraryTable.id, { onDelete: "cascade" }),
    reason: text().$type<Knowledge.DiscardReason>().notNull(),
    path: text().notNull(),
    name: text().notNull(),
    /** Library path of the document this one duplicated or nearly matched. */
    matched: text(),
    ...Timestamps,
  },
  (table) => [primaryKey({ columns: [table.library_id, table.reason, table.path] })],
)

export const ProjectKnowledgeTable = sqliteTable(
  "project_knowledge",
  {
    project_id: text()
      .$type<ProjectSchema.ID>()
      .notNull()
      .references(() => ProjectTable.id, { onDelete: "cascade" }),
    library_id: text()
      .notNull()
      .references(() => KnowledgeLibraryTable.id, { onDelete: "cascade" }),
    time_created: integer().notNull(),
  },
  (table) => [primaryKey({ columns: [table.project_id, table.library_id] })],
)
