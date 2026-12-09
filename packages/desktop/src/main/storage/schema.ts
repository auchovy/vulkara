import { blob, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core"

// Prompt drafts and history. `key` is `${storage}:${key}` as the renderer draft store writes it.
export const document = sqliteTable("document", {
  key: text().primaryKey(),
  value: text().notNull(),
})

// Images and text chunks referenced from documents by content hash. `touched_at` is the last time
// a blob was uploaded or a written document referenced it; collection leaves recent blobs alone.
export const blobs = sqliteTable("blob", {
  id: text().primaryKey(),
  data: blob({ mode: "buffer" }).notNull(),
  touched_at: integer().notNull().default(0),
})

// Everything the renderer persists through `platform.storage(name)`. `name` is the storage
// namespace the app chooses (still spelled like the `.dat` file it used to be) and `key` the
// entry within it, so the app's relocation and alias logic keeps working unchanged.
export const state = sqliteTable(
  "state",
  {
    name: text().notNull(),
    key: text().notNull(),
    value: text().notNull(),
    updated_at: integer().notNull(),
  },
  (table) => [primaryKey({ columns: [table.name, table.key] })],
)

// Folders and files a library was imported from, so a later launch can watch the same places for
// changes. The server never sees this: it describes this machine's disk.
export const knowledge_watch = sqliteTable(
  "knowledge_watch",
  {
    library_id: text().notNull(),
    path: text().notNull(),
    time_created: integer().notNull(),
  },
  (table) => [primaryKey({ columns: [table.library_id, table.path] })],
)

// The files a library last read from this machine, keyed by their absolute path. It records what
// each file looked like after it was read, and the library path it became, so a changed file
// updates its own document instead of arriving as a new one. `synced` stays false until the server
// confirms the upload; a failed upload therefore keeps coming back on the next scan. `removed`
// marks a file the user took out of the library: its text is gone, but the source still exists on
// disk, so a scan has to keep skipping it instead of importing it again.
export const knowledge_file = sqliteTable(
  "knowledge_file",
  {
    library_id: text().notNull(),
    source: text().notNull(),
    path: text().notNull(),
    root: text().notNull(),
    size: integer().notNull(),
    mtime: integer().notNull(),
    hash: text().notNull(),
    signature: text().notNull(),
    length: integer().notNull(),
    synced: integer({ mode: "boolean" }).notNull().default(false),
    removed: integer({ mode: "boolean" }).notNull().default(false),
    time_updated: integer().notNull(),
  },
  (table) => [primaryKey({ columns: [table.library_id, table.source] })],
)

// GUI plugin enable state, for built-in and plugin GUIs alike. A plugin gets a row only once its
// enable state changes. `manifest` and `revision` are unused; they stay because releases from 2.0.24
// until the rename still read them, through the read-only `extension` view the rename migration leaves, so a
// downgraded app can open this database.
export const plugin = sqliteTable("plugin", {
  id: text().primaryKey(),
  enabled: integer({ mode: "boolean" }).notNull().default(true),
  manifest: text(),
  revision: text(),
})
