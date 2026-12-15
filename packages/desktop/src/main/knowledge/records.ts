/**
 * The machine-local record of what a library took from this disk: where it was imported from and
 * what each file looked like when it was read. The server owns the documents; this table only makes
 * a local change recognisable, so the next upload updates the same document instead of adding one.
 */

import { and, eq, inArray, notInArray } from "drizzle-orm"
import type { Database } from "../storage/database"
import { knowledge_file, knowledge_watch } from "../storage/schema"

export type FileRecord = Omit<typeof knowledge_file.$inferInsert, "time_updated" | "removed">

export function createKnowledgeRecords(db: Database) {
  return {
    /** Every library this machine has imported something into. */
    libraries() {
      return db
        .selectDistinct({ library_id: knowledge_watch.library_id })
        .from(knowledge_watch)
        .all()
        .map((row) => row.library_id)
    },
    roots(libraryID: string) {
      return db
        .select({ path: knowledge_watch.path })
        .from(knowledge_watch)
        .where(eq(knowledge_watch.library_id, libraryID))
        .all()
        .map((row) => row.path)
    },
    files(libraryID: string) {
      return db.select().from(knowledge_file).where(eq(knowledge_file.library_id, libraryID)).all()
    },
    rememberRoots(libraryID: string, paths: ReadonlyArray<string>) {
      if (paths.length === 0) return

      const now = Date.now()

      for (const path of new Set(paths))
        db.insert(knowledge_watch)
          .values({ library_id: libraryID, path, time_created: now })
          .onConflictDoNothing()
          .run()
    },
    rememberFiles(rows: ReadonlyArray<FileRecord>) {
      if (rows.length === 0) return
      const now = Date.now()

      for (const row of rows)
        db.insert(knowledge_file)
          .values({ ...row, removed: false, time_updated: now })
          .onConflictDoUpdate({
            target: [knowledge_file.library_id, knowledge_file.source],
            set: {
              path: row.path,
              root: row.root,
              size: row.size,
              mtime: row.mtime,
              hash: row.hash,
              signature: row.signature,
              length: row.length,
              synced: row.synced,
              removed: false,
              time_updated: now,
            },
          })
          .run()
    },
    /**
     * The user took these documents out of the library. Their text is gone from the server, but the
     * source files are still on disk, so the row stays as a tombstone that keeps scans from reading
     * them again. Importing the same file by hand clears the mark.
     */
    forgetFiles(libraryID: string, paths: ReadonlyArray<string>) {
      if (paths.length === 0) return 0

      const result = db
        .update(knowledge_file)
        .set({ removed: true, time_updated: Date.now() })
        .where(and(eq(knowledge_file.library_id, libraryID), inArray(knowledge_file.path, [...paths])))
        .run()

      return Number(result.changes ?? 0)
    },
    /**
     * 文档被移出知识库后，不再被任何有效文档引用的根目录不必继续监听，也不再参与下次启动恢复。
     * 单文件导入的根目录按 source 匹配，目录导入的根目录按 root 匹配。
     */
    pruneRoots(libraryID: string, kept: ReadonlySet<string>) {
      const paths = [...kept]

      if (paths.length === 0) {
        db.delete(knowledge_watch).where(eq(knowledge_watch.library_id, libraryID)).run()

        return
      }

      db.delete(knowledge_watch)
        .where(and(eq(knowledge_watch.library_id, libraryID), notInArray(knowledge_watch.path, paths)))
        .run()
    },
    /** The server holds these files now, so the next scan may trust their size and time. */
    markSynced(libraryID: string, sources: ReadonlyArray<string>) {
      if (sources.length === 0) return 0

      const result = db
        .update(knowledge_file)
        .set({ synced: true, time_updated: Date.now() })
        .where(and(eq(knowledge_file.library_id, libraryID), inArray(knowledge_file.source, [...sources])))
        .run()

      return Number(result.changes ?? 0)
    },
  }
}
