import { and, count, eq, gt, inArray, isNotNull, isNull, ne, notInArray, or, sql } from "drizzle-orm"
import { Cause, Context, DateTime, Effect, Layer, Option, Schema } from "effect"
import { isSqlError } from "effect/sql/SqlError"
import type { EffectDrizzleQueryError } from "drizzle-orm/effect-core/errors"
import { Node, makeGlobalNode } from "@vulkara/util/effect/app-node"
import type { LayerNode } from "@vulkara/util/effect/layer-node"
import { Knowledge as KnowledgeSchema } from "@vulkara/schema/knowledge"
// PMT ISSUE [261228]: 知识库迁入独立 @vulkara/knowledge 包，共享 embedding 改用 kernel 的公共导出。
import { Embedding } from "@vulkara/kernel/embedding"
// PMT ISSUE [261228]: 知识库服务独立成包后通过 kernel 公共子路径使用数据库服务。
import { Database } from "@vulkara/kernel/database/database"
// PMT ISSUE [261228]: 分块算法随知识库迁入本包，改为包内相对引用。
import { splitMarkdown } from "./chunk.js"
// PMT ISSUE [261228]: 知识库表定义随包迁出，改为引用包内 sql.ts。
import {
  KnowledgeChunkTable,
  KnowledgeDiscardTable,
  KnowledgeDocumentTable,
  KnowledgeDocumentTextTable,
  KnowledgeFolderTable,
  KnowledgeLibraryTable,
  KnowledgeSourceTable,
  ProjectKnowledgeTable,
} from "./sql.js"
// PMT ISSUE [261228]: 知识库服务独立成包后通过 kernel 公共子路径使用 Project 服务。
import { Project } from "@vulkara/kernel/project"

// BGE's context is 512 tokens, and Chinese costs roughly 0.9 tokens per character: a 700-character
// chunk measured 621 tokens, so the embedding server rejected it and every chunk in the same request
// lost its vector. 400 characters keeps the worst slice near 355 tokens, inside the window with
// room for the rarer characters that tokenize higher.
const CHUNK_SIZE = 400

const CHUNK_OVERLAP = 40

/** Enough for a preview pane; the stored text itself is never truncated. */
const MAX_DOCUMENT_READ = 200_000

const DEFAULT_LIMIT = 6

/** Rows read per page while scanning a library; the scan keeps only the best matches. */
const SCAN_BATCH = 512

const EMBED_BATCH = 128

const VECTOR_WEIGHT = 0.7

const LEXICAL_WEIGHT = 0.3

/** The memory subsystem's calibrated bge operating point; below it a vector hit is noise. */
const VECTOR_FLOOR = 0.4

/** A Project cannot search a library the server has no copy of. */
export class LibraryNotFoundError extends Schema.TaggedError<LibraryNotFoundError>()(
  "Knowledge.LibraryNotFoundError",
  {
    libraryID: Schema.String,
    message: Schema.String,
  },
) {}

export interface Interface {
  readonly list: () => Effect.Effect<ReadonlyArray<KnowledgeSchema.Info>>
  /** One library with its index status, totals, folders and sources. */
  readonly info: (libraryID: string) => Effect.Effect<KnowledgeSchema.Info, LibraryNotFoundError>
  /** Creates an empty library the server owns from the start. */
  readonly create: (input: KnowledgeSchema.CreateInput) => Effect.Effect<KnowledgeSchema.Info>
  /** Renames a library, edits its description, pins it, or records that it was opened. */
  readonly update: (
    libraryID: string,
    input: KnowledgeSchema.UpdateInput,
  ) => Effect.Effect<KnowledgeSchema.Info, LibraryNotFoundError>
  /** Everything one library holds, as list entries; the text stays on the server. */
  readonly documents: (
    libraryID: string,
  ) => Effect.Effect<ReadonlyArray<KnowledgeSchema.DocumentInfo>, LibraryNotFoundError>
  /** Files documents into a folder, renames them, pins them, trashes them, or marks them. */
  readonly patchDocuments: (libraryID: string, input: KnowledgeSchema.DocumentPatch) => Effect.Effect<void>
  /** Every file an import left out, so the workspace can explain each decision. */
  readonly discards: (
    libraryID: string,
  ) => Effect.Effect<ReadonlyArray<KnowledgeSchema.Discard>, LibraryNotFoundError>
  readonly addFolder: (libraryID: string, folder: string) => Effect.Effect<void, LibraryNotFoundError>
  readonly removeFolder: (libraryID: string, folder: string) => Effect.Effect<void, LibraryNotFoundError>
  /** Stores the desktop copy of a library and rebuilds its deterministic index. */
  readonly sync: (libraryID: string, input: KnowledgeSchema.SyncInput) => Effect.Effect<KnowledgeSchema.Info>
  readonly remove: (libraryID: string) => Effect.Effect<void>
  /** The stored text of one document, for the desktop app's preview and export. */
  readonly read: (libraryID: string, path: string) => Effect.Effect<string>
  /** Deletes documents and their slices from a library, leaving the library itself. */
  readonly removeDocuments: (libraryID: string, paths: ReadonlyArray<string>) => Effect.Effect<void>
  /** Rebuilds the index the server already holds: missing vectors. */
  readonly reindex: (libraryID: string) => Effect.Effect<void>
  readonly assign: (input: {
    projectID: Project.ID
    libraryID: string
  }) => Effect.Effect<void, LibraryNotFoundError>
  readonly unassign: (input: {
    projectID: Project.ID
    libraryID: string
  }) => Effect.Effect<void, LibraryNotFoundError>
  readonly assigned: (projectID: Project.ID) => Effect.Effect<ReadonlyArray<KnowledgeSchema.Info>>
  /** Chunks from the libraries assigned to one Project, best match first. Omitting the Project searches every library. */
  readonly search: (input: {
    projectID?: Project.ID
    query: string
    limit?: number
  }) => Effect.Effect<ReadonlyArray<KnowledgeSchema.SearchHit>>
}

export class Service extends Context.Service<Service, Interface>()("@vulkara/Knowledge") {}

type LibraryRow = typeof KnowledgeLibraryTable.$inferSelect

const toInfo = (
  row: LibraryRow,
  embeddedChunkCount: number,
  folders: ReadonlyArray<string>,
  sources: ReadonlyArray<string>,
): KnowledgeSchema.Info => ({
  id: row.id,
  name: row.name,
  description: row.description ?? undefined,
  status: row.status,
  documentCount: row.document_count,
  chunkCount: row.chunk_count,
  embeddedChunkCount,
  indexedAt: row.indexed_at === null ? undefined : DateTime.makeUnsafe(row.indexed_at),
  favorite: row.favorite,
  openedAt: row.opened_at === null ? undefined : DateTime.makeUnsafe(row.opened_at),
  folders: [...folders],
  sources: [...sources],
  stats: {
    scanned: row.stat_scanned,
    kept: row.stat_kept,
    duplicates: row.stat_duplicates,
    similar: row.stat_similar,
    skipped: row.stat_skipped,
  },
  time: { created: DateTime.makeUnsafe(row.time_created), updated: DateTime.makeUnsafe(row.time_updated) },
})

/** Groups one path per row into a list per library. */
function groupPaths(rows: ReadonlyArray<{ readonly libraryID: string; readonly path: string }>) {
  const grouped = new Map<string, string[]>()
  for (const row of rows) {
    const list = grouped.get(row.libraryID)
    if (list) list.push(row.path)
    else grouped.set(row.libraryID, [row.path])
  }
  return grouped
}

const toDocumentInfo = (
  row: typeof KnowledgeDocumentTable.$inferSelect,
  slices: { readonly total: number; readonly embedded: number } | undefined,
): KnowledgeSchema.DocumentInfo => ({
  path: row.path,
  name: row.name,
  kind: row.kind,
  size: row.size,
  root: row.root,
  source: row.source,
  hash: row.hash,
  signature: row.signature,
  length: row.length,
  chunkCount: slices?.total ?? 0,
  embeddedChunkCount: slices?.embedded ?? 0,
  label: row.label ?? undefined,
  folder: row.folder ?? undefined,
  favorite: row.favorite,
  openedAt: row.opened_at === null ? undefined : DateTime.makeUnsafe(row.opened_at),
  updatedAt: DateTime.makeUnsafe(row.time_updated),
  deletedAt: row.deleted_at === null ? undefined : DateTime.makeUnsafe(row.deleted_at),
  flag: row.flag_reason ?? undefined,
})

/**
 * Rebuilds a document from slices written before the text was stored on its own. Those slices
 * overlap, so joining them is exact, and they stay readable until the document is imported again.
 */
function joinChunks(texts: ReadonlyArray<string>) {
  return texts
    .map((text, index) => (index === 0 ? text : Array.from(text).slice(CHUNK_OVERLAP).join("")))
    .join("")
}

/** Latin words plus CJK bigrams, which is enough to rank passages without a tokenizer dependency. */
export function queryTokens(query: string) {
  const normalized = query.toLocaleLowerCase()
  const words = normalized.split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 1)
  const cjk = Array.from(normalized.replace(/[^\u3400-\u9fff]/gu, ""))
  const bigrams = cjk.flatMap((character, index) => {
    const next = cjk[index + 1]
    return next === undefined ? [] : [character + next]
  })
  return [...new Set([...words, ...bigrams])]
}

/** Vectors are L2-normalized by llama-server, so cosine is a dot product of Float32 blobs. */
function encodeVector(vector: readonly number[]) {
  return Buffer.from(Float32Array.from(vector).buffer)
}

function decodeVector(blob: Buffer | Uint8Array) {
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength)
  const out = new Float32Array(Math.floor(view.byteLength / 4))

  for (let index = 0; index < out.length; index++) out[index] = view.getFloat32(index * 4, true)
  return out
}

function dot(left: readonly number[], right: Float32Array) {
  // A stale vector from a different embedding recipe has a different width. Comparing a prefix
  // would score it as a weak match instead of rejecting it, so an incompatible row is no vector.
  if (left.length !== right.length) return undefined
  let sum = 0
  for (let index = 0; index < left.length; index++) sum += left[index] * right[index]
  return sum
}

// PMT ISSUE [261228]: Embedder 类型推导跟随 Embedding 命名空间，避免残留旧的 #embedding 具名导入。
type Embedder = NonNullable<Awaited<ReturnType<typeof Embedding.sharedEmbedder>>>

type EmbedResult = {
  vectors: Map<number, readonly number[]>
  rejected: ReadonlyArray<number>
  /** The runtime call failed and nothing in this subtree came back: the server is at fault, not the text. */
  unreachable: boolean
}

/**
 * Embeds one batch, halving it whenever the server refuses the request. One slice that is too long
 * or malformed then costs only itself, instead of discarding every good slice grouped with it.
 */
async function embedDescending(
  embedder: Embedder,
  rows: ReadonlyArray<{ readonly id: number; readonly text: string }>,
): Promise<EmbedResult> {
  const vectors = await embedder.embedAll(rows.map((row) => row.text)).catch(() => undefined)
  const batch = new Map<number, readonly number[]>()
  if (vectors && vectors.length === rows.length) {
    for (const [index, row] of rows.entries()) {
      const vector = vectors[index]
      if (vector && vector.length > 0) batch.set(row.id, vector)
    }
    if (batch.size === rows.length) return { vectors: batch, rejected: [], unreachable: false }
  }
  if (rows.length === 1)
    return { vectors: new Map(), rejected: [rows[0].id], unreachable: vectors === undefined }

  const middle = Math.floor(rows.length / 2)
  const halves = await Promise.all([
    embedDescending(embedder, rows.slice(0, middle)),
    embedDescending(embedder, rows.slice(middle)),
  ])
  return {
    vectors: new Map(halves.flatMap((half) => [...half.vectors])),
    rejected: halves.flatMap((half) => half.rejected),
    // A server that is down fails every leaf; only then is the batch itself the problem.
    unreachable: vectors === undefined && halves.every((half) => half.unreachable),
  }
}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const database = yield* Database.Service
    const db = database.db
    const scope = yield* Effect.scope

    // An index run dies with the process, so a library left `indexing` can never finish. Marking it
    // failed stops the settings page polling and lets the next sync retry it.
    yield* db
      .update(KnowledgeLibraryTable)
      .set({ status: "failed" })
      .where(eq(KnowledgeLibraryTable.status, "indexing"))
      .run()
      .pipe(Effect.orDie)

    const lookup = (libraryID: string) =>
      db
        .select()
        .from(KnowledgeLibraryTable)
        .where(eq(KnowledgeLibraryTable.id, libraryID))
        .get()
        .pipe(Effect.orDie, Effect.map(Option.fromNullishOr))

    const find = (libraryID: string) =>
      lookup(libraryID).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.die(new Error(`Knowledge library ${libraryID} is missing`)),
            onSome: Effect.succeed,
          }),
        ),
      )

    const missing = (libraryID: string) =>
      Effect.fail(new LibraryNotFoundError({ libraryID, message: `Knowledge library not found: ${libraryID}` }))

    /**
     * One document's text as it was imported. Slices are rebuilt whenever the chunking rules change
     * and a table-aware slice repeats its header, so they cannot be joined back into the source.
     */
    const readText = (libraryID: string, path: string) =>
      Effect.gen(function* () {
        const stored = yield* db
          .select({ text: KnowledgeDocumentTextTable.text })
          .from(KnowledgeDocumentTextTable)
          .where(
            and(eq(KnowledgeDocumentTextTable.library_id, libraryID), eq(KnowledgeDocumentTextTable.path, path)),
          )
          .get()
          .pipe(Effect.orDie)
        if (stored) return stored.text

        const rows = yield* db
          .select({ text: KnowledgeChunkTable.text })
          .from(KnowledgeChunkTable)
          .where(and(eq(KnowledgeChunkTable.library_id, libraryID), eq(KnowledgeChunkTable.path, path)))
          .orderBy(KnowledgeChunkTable.ordinal)
          .all()
          .pipe(Effect.orDie)

        return joinChunks(rows.map((row) => row.text))
      })

    const markReady = (libraryID: string) =>
      db
        .update(KnowledgeLibraryTable)
        .set({ status: "ready", indexed_at: Date.now(), time_updated: Date.now() })
        .where(eq(KnowledgeLibraryTable.id, libraryID))
        .run()
        .pipe(Effect.orDie)

    /** A configured runtime that could not embed is a server fault, not the lexical fallback. */
    const markFailed = (libraryID: string) =>
      db
        .update(KnowledgeLibraryTable)
        .set({ status: "failed", time_updated: Date.now() })
        .where(eq(KnowledgeLibraryTable.id, libraryID))
        .run()
        .pipe(Effect.orDie)

    /** Vectors actually stored per library, so a silently lexical-only index becomes visible. */
    const embeddedCounts = (libraryIDs: ReadonlyArray<string>) =>
      libraryIDs.length === 0
        ? Effect.succeed(new Map<string, number>())
        : db
            .select({ libraryID: KnowledgeChunkTable.library_id, total: count() })
            .from(KnowledgeChunkTable)
            .where(
              and(
                inArray(KnowledgeChunkTable.library_id, libraryIDs),
                isNotNull(KnowledgeChunkTable.embedding),
              ),
            )
            .groupBy(KnowledgeChunkTable.library_id)
            .all()
            .pipe(
              Effect.orDie,
              Effect.map((rows) => new Map(rows.map((row) => [row.libraryID, row.total]))),
            )

    const folderPaths = (libraryIDs: ReadonlyArray<string>) =>
      libraryIDs.length === 0
        ? Effect.succeed(new Map<string, string[]>())
        : db
            .select({ libraryID: KnowledgeFolderTable.library_id, path: KnowledgeFolderTable.path })
            .from(KnowledgeFolderTable)
            .where(inArray(KnowledgeFolderTable.library_id, libraryIDs))
            .orderBy(KnowledgeFolderTable.path)
            .all()
            .pipe(Effect.orDie, Effect.map(groupPaths))

    const sourcePaths = (libraryIDs: ReadonlyArray<string>) =>
      libraryIDs.length === 0
        ? Effect.succeed(new Map<string, string[]>())
        : db
            .select({ libraryID: KnowledgeSourceTable.library_id, path: KnowledgeSourceTable.path })
            .from(KnowledgeSourceTable)
            .where(inArray(KnowledgeSourceTable.library_id, libraryIDs))
            .orderBy(KnowledgeSourceTable.path)
            .all()
            .pipe(Effect.orDie, Effect.map(groupPaths))

    const readInfo = (libraryID: string) =>
      Effect.gen(function* () {
        const row = yield* find(libraryID)
        const embedded = (yield* embeddedCounts([libraryID])).get(libraryID) ?? 0
        const folders = (yield* folderPaths([libraryID])).get(libraryID) ?? []
        const sources = (yield* sourcePaths([libraryID])).get(libraryID) ?? []
        return toInfo(row, embedded, folders, sources)
      })

    /**
     * Fills vectors for chunks the index has not embedded yet. `ensureEmbedder` is the process-wide
     * runtime owner, so knowledge starts the server on its own when memory's plugin never ran; a
     * host with no runtime configured leaves the lexical channel in charge, which is the designed
     * fallback. A configured runtime that fails is reported, so it cannot degrade quietly.
     */
    const embedChunks = Effect.fn("Knowledge.embedChunks")(function* (libraryID: string) {
      // PMT ISSUE [261228]: 共享 embedding 运行时的解析改走 kernel Embedding 命名空间。
      const configured = Embedding.resolveEmbedding() !== undefined
      // PMT ISSUE [261228]: 连接共享 embedding 运行时改调 kernel 导出的 Embedding。
      const shared = yield* Effect.tryPromise(() => Embedding.sharedEmbedder()).pipe(
        Effect.catch(() => Effect.succeed(undefined)),
      )
      if (!shared) {
        if (!configured) return { unavailable: false, embedded: 0, rejected: 0 }
        yield* Effect.logError("knowledge.embedding.unavailable", { libraryID })
        return { unavailable: true, embedded: 0, rejected: 0 }
      }

      let embedder = shared
      const refused = new Set<number>()
      let embedded = 0
      /** One rebuild per run: a runtime that dies twice is a real outage, not a stale handle. */
      let revived = false

      while (true) {
        const pending = yield* db
          .select({ id: KnowledgeChunkTable.id, text: KnowledgeChunkTable.text })
          .from(KnowledgeChunkTable)
          .where(
            and(
              eq(KnowledgeChunkTable.library_id, libraryID),
              or(isNull(KnowledgeChunkTable.embedding), ne(KnowledgeChunkTable.embed_version, embedder.version)),
              // A refused slice stays unembedded. Without excluding it, every pass would select it
              // again and the loop could never finish.
              refused.size === 0 ? undefined : notInArray(KnowledgeChunkTable.id, [...refused]),
            ),
          )
          .limit(EMBED_BATCH)
          .all()
          .pipe(Effect.orDie)

        if (pending.length === 0) return { unavailable: false, embedded, rejected: refused.size }

        const batch = yield* Effect.tryPromise(() => embedDescending(embedder, pending))
        embedded += batch.vectors.size

        // Every slice in the batch failed at the transport level, so the client points at a process
        // that is gone. Forget it and resolve again: the next pass adopts a server that recovered or
        // starts the managed one, instead of leaving the library unindexed until somebody restarts.
        if (batch.unreachable) {
          if (revived) {
            yield* Effect.logError("knowledge.embedding.unreachable", { libraryID })
            return { unavailable: true, embedded, rejected: refused.size }
          }
          revived = true
          yield* Effect.logWarning("knowledge.embedding.restarting", { libraryID })
          // PMT ISSUE [261228]: 断开旧 embedder 句柄时改调 kernel 导出的 Embedding。
          Embedding.forgetEmbedder()
          // PMT ISSUE [261228]: 重连后重新解析共享 embedding 改走 kernel Embedding 导出。
          const recovered = yield* Effect.tryPromise(() => Embedding.sharedEmbedder()).pipe(
            Effect.catch(() => Effect.succeed(undefined)),
          )
          if (!recovered) {
            yield* Effect.logError("knowledge.embedding.unreachable", { libraryID })
            return { unavailable: true, embedded, rejected: refused.size }
          }
          embedder = recovered
          continue
        }

        for (const id of batch.rejected) refused.add(id)
        if (batch.rejected.length > 0)
          yield* Effect.logWarning("knowledge.embedding.rejected", {
            libraryID,
            count: batch.rejected.length,
          })
        if (batch.vectors.size === 0) continue

        yield* db
          .transaction((tx) =>
            Effect.gen(function* () {
              for (const [id, vector] of batch.vectors) {
                yield* tx
                  .update(KnowledgeChunkTable)
                  .set({ embedding: encodeVector(vector), embed_version: embedder.version })
                  .where(eq(KnowledgeChunkTable.id, id))
                  .run()
              }
            }),
          )
          .pipe(Effect.orDie)
      }
    })

    /** Runs in the background after content changes or a reindex: vectors, then the searchable index. */
    const index = Effect.fn("Knowledge.index")(function* (libraryID: string) {
      const result = yield* embedChunks(libraryID)
      // No runtime at all is the documented lexical fallback; a configured one that failed is not.
      if (result.unavailable) return yield* markFailed(libraryID)
      if (result.rejected > 0)
        yield* Effect.logWarning("knowledge.embedding.incomplete", { libraryID, rejected: result.rejected })
      yield* markReady(libraryID)
    })

    return Service.of({
      list: Effect.fn("Knowledge.list")(function* () {
        const rows = yield* db.select().from(KnowledgeLibraryTable).all().pipe(Effect.orDie)
        const ids = rows.map((row) => row.id)
        const counts = yield* embeddedCounts(ids)
        const folders = yield* folderPaths(ids)
        const sources = yield* sourcePaths(ids)
        return rows.map((row) =>
          toInfo(row, counts.get(row.id) ?? 0, folders.get(row.id) ?? [], sources.get(row.id) ?? []),
        )
      }),
      info: Effect.fn("Knowledge.info")(function* (libraryID: string) {
        return yield* readInfo(libraryID)
      }),
      create: Effect.fn("Knowledge.create")(function* (input) {
        const now = Date.now()
        const id = crypto.randomUUID()
        yield* db
          .insert(KnowledgeLibraryTable)
          .values({
            id,
            name: input.name,
            description: input.description ?? null,
            status: "empty",
            document_count: 0,
            chunk_count: 0,
            time_created: now,
            time_updated: now,
          })
          .run()
          .pipe(Effect.orDie)
        return yield* readInfo(id)
      }),
      update: Effect.fn("Knowledge.update")(function* (libraryID, input) {
        const row = yield* lookup(libraryID)
        if (Option.isNone(row)) return yield* missing(libraryID)
        const now = Date.now()
        yield* db
          .update(KnowledgeLibraryTable)
          .set({
            time_updated: now,
            ...(input.name === undefined ? {} : { name: input.name }),
            ...(input.description === undefined ? {} : { description: input.description }),
            ...(input.favorite === undefined ? {} : { favorite: input.favorite }),
            ...(input.opened ? { opened_at: now } : {}),
          })
          .where(eq(KnowledgeLibraryTable.id, libraryID))
          .run()
          .pipe(Effect.orDie)
        return yield* readInfo(libraryID)
      }),
      documents: Effect.fn("Knowledge.documents")(function* (libraryID) {
        const row = yield* lookup(libraryID)
        if (Option.isNone(row)) return yield* missing(libraryID)
        const rows = yield* db
          .select()
          .from(KnowledgeDocumentTable)
          .where(eq(KnowledgeDocumentTable.library_id, libraryID))
          .orderBy(KnowledgeDocumentTable.path)
          .all()
          .pipe(Effect.orDie)
        // The document list carries its slice totals, so the workspace can show what the index holds
        // per document instead of only for the library.
        const slices = yield* db
          .select({
            path: KnowledgeChunkTable.path,
            total: count(),
            embedded: count(KnowledgeChunkTable.embedding),
          })
          .from(KnowledgeChunkTable)
          .where(eq(KnowledgeChunkTable.library_id, libraryID))
          .groupBy(KnowledgeChunkTable.path)
          .all()
          .pipe(Effect.orDie)
        const counted = new Map(slices.map((row) => [row.path, row]))
        return rows.map((row) => toDocumentInfo(row, counted.get(row.path)))
      }),
      patchDocuments: Effect.fn("Knowledge.patchDocuments")(function* (libraryID, input) {
        if (input.paths.length === 0) return
        const now = Date.now()
        yield* db
          .update(KnowledgeDocumentTable)
          .set({
            time_updated: now,
            ...(input.label === undefined ? {} : { label: input.label }),
            ...(input.folder === undefined ? {} : { folder: input.folder }),
            ...(input.favorite === undefined ? {} : { favorite: input.favorite }),
            ...(input.opened ? { opened_at: now } : {}),
            ...(input.deleted === undefined ? {} : { deleted_at: input.deleted ? now : null }),
            ...(input.flag === undefined ? {} : { flag_reason: input.flag }),
          })
          .where(
            and(
              eq(KnowledgeDocumentTable.library_id, libraryID),
              inArray(KnowledgeDocumentTable.path, [...input.paths]),
            ),
          )
          .run()
          .pipe(Effect.orDie)
      }),
      discards: Effect.fn("Knowledge.discards")(function* (libraryID) {
        const row = yield* lookup(libraryID)
        if (Option.isNone(row)) return yield* missing(libraryID)
        const rows = yield* db
          .select()
          .from(KnowledgeDiscardTable)
          .where(eq(KnowledgeDiscardTable.library_id, libraryID))
          .orderBy(KnowledgeDiscardTable.reason, KnowledgeDiscardTable.path)
          .all()
          .pipe(Effect.orDie)
        return rows.map((row) => ({
          reason: row.reason,
          path: row.path,
          name: row.name,
          matched: row.matched ?? undefined,
        }))
      }),
      addFolder: Effect.fn("Knowledge.addFolder")(function* (libraryID, folder) {
        const row = yield* lookup(libraryID)
        if (Option.isNone(row)) return yield* missing(libraryID)
        yield* db
          .insert(KnowledgeFolderTable)
          .values({ library_id: libraryID, path: folder, time_created: Date.now(), time_updated: Date.now() })
          .onConflictDoNothing()
          .run()
          .pipe(Effect.orDie)
      }),
      removeFolder: Effect.fn("Knowledge.removeFolder")(function* (libraryID, folder) {
        const row = yield* lookup(libraryID)
        if (Option.isNone(row)) return yield* missing(libraryID)
        yield* db
          .delete(KnowledgeFolderTable)
          .where(and(eq(KnowledgeFolderTable.library_id, libraryID), eq(KnowledgeFolderTable.path, folder)))
          .run()
          .pipe(Effect.orDie)
      }),
      /**
       * Merges the documents the desktop app just read into the library. The app keeps no local copy
       * of the text, so it can only send what changed; documents missing from the payload stay where
       * they are and leave through `removeDocuments`.
       */
      sync: Effect.fn("Knowledge.sync")(function* (libraryID, input) {
        const now = Date.now()
        const existing = yield* lookup(libraryID)
        const known = yield* db
          .select({ path: KnowledgeDocumentTable.path, hash: KnowledgeDocumentTable.hash })
          .from(KnowledgeDocumentTable)
          .where(eq(KnowledgeDocumentTable.library_id, libraryID))
          .all()
          .pipe(Effect.orDie)
        const stored = yield* db
          .select({ path: KnowledgeChunkTable.path })
          .from(KnowledgeChunkTable)
          .where(eq(KnowledgeChunkTable.library_id, libraryID))
          .all()
          .pipe(Effect.orDie)
        // A document imported before the text was stored separately has no row here; rewriting it
        // moves it onto the current chunker instead of leaving its older slices behind.
        const described = yield* db
          .select({ path: KnowledgeDocumentTextTable.path })
          .from(KnowledgeDocumentTextTable)
          .where(eq(KnowledgeDocumentTextTable.library_id, libraryID))
          .all()
          .pipe(Effect.orDie)
        const describedPaths = new Set(described.map((row) => row.path))
        const knownHashes = new Map(known.map((row) => [row.path, row.hash]))
        const slices = new Map<string, number>()
        for (const row of stored) slices.set(row.path, (slices.get(row.path) ?? 0) + 1)

        const documents = input.documents.map((document) => ({
          row: {
            library_id: libraryID,
            path: document.path,
            name: document.name,
            kind: document.kind,
            size: document.size,
            // The client computed these while it read the file; storing its identity keeps a later
            // import able to recognise the same content without the server re-reading it.
            hash: document.hash,
            signature: document.signature,
            length: document.length,
            root: document.root,
            source: document.source,
          },
          text: document.text,
          pieces: splitMarkdown(document.text, CHUNK_SIZE).map((text, ordinal) => ({
            library_id: libraryID,
            path: document.path,
            ordinal,
            text,
          })),
        }))

        // A document is rewritten when its text changed, when it was sliced with an older rule, or
        // when its stored text is missing. Everything else keeps its embeddings.
        const rebuild = documents.filter(
          (document) =>
            knownHashes.get(document.row.path) !== document.row.hash ||
            slices.get(document.row.path) !== document.pieces.length ||
            !describedPaths.has(document.row.path),
        )
        // An unchanged library keeps the status it reached; a retried failure runs the index again.
        const retry = Option.match(existing, {
          onNone: () => false,
          onSome: (row) => row.status === "failed",
        })

        yield* db.transaction((tx) =>
          Effect.gen(function* () {
            yield* tx
              .insert(KnowledgeLibraryTable)
              .values({
                id: libraryID,
                name: input.name,
                description: input.description ?? null,
                status: "indexing",
                document_count: 0,
                chunk_count: 0,
                time_created: now,
                time_updated: now,
              })
              // A rename made through `update` outranks the name the importer happens to send.
              .onConflictDoUpdate({
                target: KnowledgeLibraryTable.id,
                set: { time_updated: now },
              })
              .run()
            for (const document of rebuild) {
              yield* tx
                .insert(KnowledgeDocumentTable)
                .values({ ...document.row, time_created: now, time_updated: now })
                .onConflictDoUpdate({
                  target: [KnowledgeDocumentTable.library_id, KnowledgeDocumentTable.path],
                  set: {
                    name: document.row.name,
                    kind: document.row.kind,
                    size: document.row.size,
                    hash: document.row.hash,
                    signature: document.row.signature,
                    length: document.row.length,
                    root: document.row.root,
                    source: document.row.source,
                    time_updated: now,
                  },
                })
                .run()
              yield* tx
                .insert(KnowledgeDocumentTextTable)
                .values({
                  library_id: libraryID,
                  path: document.row.path,
                  text: document.text,
                  time_created: now,
                  time_updated: now,
                })
                .onConflictDoUpdate({
                  target: [KnowledgeDocumentTextTable.library_id, KnowledgeDocumentTextTable.path],
                  set: { text: document.text, time_updated: now },
                })
                .run()
              yield* tx
                .delete(KnowledgeChunkTable)
                .where(
                  and(
                    eq(KnowledgeChunkTable.library_id, libraryID),
                    eq(KnowledgeChunkTable.path, document.row.path),
                  ),
                )
                .run()
              if (document.pieces.length > 0) yield* tx.insert(KnowledgeChunkTable).values(document.pieces).run()
            }
            for (const source of new Set(input.sources))
              yield* tx
                .insert(KnowledgeSourceTable)
                .values({ library_id: libraryID, path: source, time_created: now, time_updated: now })
                .onConflictDoNothing()
                .run()
            // A file the library once skipped can import fine after the reader or the content
            // changed. Its discard row would otherwise stay in the skipped list and keep counting
            // against a document the library now holds, so anything stored here leaves that list.
            if (documents.length > 0)
              yield* tx
                .delete(KnowledgeDiscardTable)
                .where(
                  and(
                    eq(KnowledgeDiscardTable.library_id, libraryID),
                    inArray(
                      KnowledgeDiscardTable.path,
                      documents.map((document) => document.row.path),
                    ),
                  ),
                )
                .run()
            for (const discard of input.discards)
              yield* tx
                .insert(KnowledgeDiscardTable)
                .values({
                  library_id: libraryID,
                  reason: discard.reason,
                  path: discard.path,
                  name: discard.name,
                  matched: discard.matched ?? null,
                  time_created: now,
                  time_updated: now,
                })
                .onConflictDoNothing()
                .run()
            const kept = yield* tx
              .select({ path: KnowledgeDocumentTable.path })
              .from(KnowledgeDocumentTable)
              .where(eq(KnowledgeDocumentTable.library_id, libraryID))
              .all()
            const sliced = yield* tx
              .select({ id: KnowledgeChunkTable.id })
              .from(KnowledgeChunkTable)
              .where(eq(KnowledgeChunkTable.library_id, libraryID))
              .all()
            const status: KnowledgeSchema.Status =
              kept.length === 0
                ? "empty"
                : rebuild.length > 0
                  ? "indexing"
                  : Option.match(existing, {
                      onNone: () => "ready" as const,
                      onSome: (row) => row.status,
                    })
            yield* tx
              .update(KnowledgeLibraryTable)
              .set({
                document_count: kept.length,
                chunk_count: sliced.length,
                status,
                time_updated: now,
                // Import totals accumulate; the discard rows above stay deduplicated so a repeat
                // import never inflates the list, while the counters describe every run.
                stat_scanned: sql`${KnowledgeLibraryTable.stat_scanned} + ${input.stats.scanned}`,
                stat_kept: sql`${KnowledgeLibraryTable.stat_kept} + ${input.stats.kept}`,
                stat_duplicates: sql`${KnowledgeLibraryTable.stat_duplicates} + ${input.stats.duplicates}`,
                stat_similar: sql`${KnowledgeLibraryTable.stat_similar} + ${input.stats.similar}`,
                stat_skipped: sql`${KnowledgeLibraryTable.stat_skipped} + ${input.stats.skipped}`,
              })
              .where(eq(KnowledgeLibraryTable.id, libraryID))
              .run()
          }),
        ).pipe(Effect.orDie)

        // Indexing continues after the upload returns, on the service's process lifetime.
        if (rebuild.length > 0 || retry) yield* index(libraryID).pipe(Effect.forkIn(scope), Effect.asVoid)

        return yield* readInfo(libraryID)
      }),
      /** One stored document's text; the server is the only place it exists. */
      read: Effect.fn("Knowledge.read")(function* (libraryID: string, path: string) {
        const text = yield* readText(libraryID, path)
        return text.slice(0, MAX_DOCUMENT_READ)
      }),
      /** Drops documents and their slices. The desktop app removes the same entries from its index. */
      removeDocuments: Effect.fn("Knowledge.removeDocuments")(function* (
        libraryID: string,
        paths: ReadonlyArray<string>,
      ) {
        if (paths.length === 0) return
        yield* db.transaction((tx) =>
          Effect.gen(function* () {
            yield* tx
              .delete(KnowledgeChunkTable)
              .where(and(eq(KnowledgeChunkTable.library_id, libraryID), inArray(KnowledgeChunkTable.path, paths)))
              .run()
            yield* tx
              .delete(KnowledgeDocumentTextTable)
              .where(
                and(
                  eq(KnowledgeDocumentTextTable.library_id, libraryID),
                  inArray(KnowledgeDocumentTextTable.path, paths),
                ),
              )
              .run()
            yield* tx
              .delete(KnowledgeDocumentTable)
              .where(and(eq(KnowledgeDocumentTable.library_id, libraryID), inArray(KnowledgeDocumentTable.path, paths)))
              .run()
            const documents = yield* tx
              .select({ path: KnowledgeDocumentTable.path })
              .from(KnowledgeDocumentTable)
              .where(eq(KnowledgeDocumentTable.library_id, libraryID))
              .all()
            const slices = yield* tx
              .select({ id: KnowledgeChunkTable.id })
              .from(KnowledgeChunkTable)
              .where(eq(KnowledgeChunkTable.library_id, libraryID))
              .all()
            yield* tx
              .update(KnowledgeLibraryTable)
              .set({
                document_count: documents.length,
                chunk_count: slices.length,
                status: documents.length === 0 ? "empty" : "ready",
                time_updated: Date.now(),
              })
              .where(eq(KnowledgeLibraryTable.id, libraryID))
              .run()
          }),
        ).pipe(Effect.orDie)
      }),
      remove: Effect.fn("Knowledge.remove")(function* (libraryID) {
        yield* db.delete(KnowledgeLibraryTable).where(eq(KnowledgeLibraryTable.id, libraryID)).run().pipe(Effect.orDie)
      }),
      /** Rebuilds what the stored documents already allow: missing vectors. */
      reindex: Effect.fn("Knowledge.reindex")(function* (libraryID: string) {
        const row = yield* lookup(libraryID)
        if (Option.isNone(row)) return
        yield* db
          .update(KnowledgeLibraryTable)
          .set({ status: "indexing", time_updated: Date.now() })
          .where(eq(KnowledgeLibraryTable.id, libraryID))
          .run()
          .pipe(Effect.orDie)
        yield* index(libraryID).pipe(Effect.forkIn(scope), Effect.asVoid)
      }),
      assign: Effect.fn("Knowledge.assign")(function* (input) {
        yield* db
          .insert(ProjectKnowledgeTable)
          .values({ project_id: input.projectID, library_id: input.libraryID, time_created: Date.now() })
          .onConflictDoNothing()
          .run()
          .pipe(
            // project_knowledge references the Project and the library; a library the desktop app never synced is the
            // caller's mistake, while a missing Project is a server-side inconsistency.
            Effect.catchIf(isForeignKeyViolation, () =>
              lookup(input.libraryID).pipe(
                Effect.flatMap(
                  Option.match({
                    onNone: () => missing(input.libraryID),
                    onSome: () => Effect.die(new Error(`Project ${input.projectID} is missing`)),
                  }),
                ),
              ),
            ),
            Effect.catchTag("EffectDrizzleQueryError", (error) => Effect.die(error)),
          )

        // A library synced before anyone assigned it may still be missing vectors; a first
        // assignment only made its chunks available to the Project.
        const row = yield* lookup(input.libraryID)
        if (Option.isSome(row) && row.value.document_count > 0 && !row.value.indexed_at)
          yield* index(input.libraryID).pipe(Effect.forkIn(scope), Effect.asVoid)
      }),
      unassign: Effect.fn("Knowledge.unassign")(function* (input) {
        const row = yield* lookup(input.libraryID)
        if (Option.isNone(row)) return yield* missing(input.libraryID)
        yield* db
          .delete(ProjectKnowledgeTable)
          .where(
            and(
              eq(ProjectKnowledgeTable.project_id, input.projectID),
              eq(ProjectKnowledgeTable.library_id, input.libraryID),
            ),
          )
          .run()
          .pipe(Effect.orDie)
      }),
      assigned: Effect.fn("Knowledge.assigned")(function* (projectID) {
        const rows = yield* db
          .select({ library: KnowledgeLibraryTable })
          .from(ProjectKnowledgeTable)
          .innerJoin(
            KnowledgeLibraryTable,
            eq(KnowledgeLibraryTable.id, ProjectKnowledgeTable.library_id),
          )
          .where(eq(ProjectKnowledgeTable.project_id, projectID))
          .all()
          .pipe(Effect.orDie)
        const ids = rows.map((row) => row.library.id)
        const counts = yield* embeddedCounts(ids)
        const folders = yield* folderPaths(ids)
        const sources = yield* sourcePaths(ids)
        return rows.map((row) =>
          toInfo(
            row.library,
            counts.get(row.library.id) ?? 0,
            folders.get(row.library.id) ?? [],
            sources.get(row.library.id) ?? [],
          ),
        )
      }),
      search: Effect.fn("Knowledge.search")(function* (input) {
        const query = input.query.trim()
        const tokens = queryTokens(query)
        if (query.length === 0) return []
        const libraryIDs = input.projectID
          ? yield* db
              .select({ libraryID: ProjectKnowledgeTable.library_id })
              .from(ProjectKnowledgeTable)
              .where(eq(ProjectKnowledgeTable.project_id, input.projectID))
              .all()
              .pipe(Effect.orDie)
          : yield* db
              .select({ libraryID: KnowledgeLibraryTable.id })
              .from(KnowledgeLibraryTable)
              .all()
              .pipe(Effect.orDie)
        if (libraryIDs.length === 0) return []

        const ids = libraryIDs.map((row) => row.libraryID)

        // The vector channel is a shared client: no runtime at all simply means lexical. A client
        // that outlived its server is rebuilt once here, because a dead handle must not silently
        // downgrade every later search in this process to keywords.
        const resolveQueryVector = async () => {
          // PMT ISSUE [261228]: 查询向量解析使用 kernel 导出的共享 embedding。
          const embedder = await Embedding.sharedEmbedder().catch(() => undefined)
          if (embedder === undefined) return { embedder, vector: undefined }
          const vector = await embedder.embed(query).catch(() => undefined)
          if (vector !== undefined) return { embedder, vector }

          // PMT ISSUE [261228]: 重连前清除失效句柄同样走 kernel Embedding 导出。
          Embedding.forgetEmbedder()
          // PMT ISSUE [261228]: 重连后重新获取共享 embedding 同样走 kernel Embedding 导出。
          const recovered = await Embedding.sharedEmbedder().catch(() => undefined)
          if (recovered === undefined) return { embedder: undefined, vector: undefined }

          return { embedder: recovered, vector: await recovered.embed(query).catch(() => undefined) }
        }
        const { embedder, vector: queryVector } = yield* Effect.promise(resolveQueryVector)

        const limit = Math.min(Math.max(input.limit ?? DEFAULT_LIMIT, 1), 20)
        // Every chunk is a candidate. A fixed LIMIT made everything past an arbitrary row
        // permanently unsearchable, so the walk pages through the libraries in id order and keeps
        // only the best matches, never the whole table.
        const best: Array<KnowledgeSchema.SearchHit> = []
        const keep = (score: number, make: () => Omit<KnowledgeSchema.SearchHit, "score">) => {
          if (best.length === limit && score <= best[best.length - 1]!.score) return
          const at = best.findIndex((entry) => entry.score < score)
          const next = { ...make(), score }
          if (at === -1) best.push(next)
          else best.splice(at, 0, next)
          if (best.length > limit) best.pop()
        }

        let cursor: number | undefined
        while (true) {
          const rows = yield* db
            .select({
              id: KnowledgeChunkTable.id,
              libraryID: KnowledgeChunkTable.library_id,
              path: KnowledgeChunkTable.path,
              ordinal: KnowledgeChunkTable.ordinal,
              text: KnowledgeChunkTable.text,
              embedding: KnowledgeChunkTable.embedding,
              embed_version: KnowledgeChunkTable.embed_version,
              libraryName: KnowledgeLibraryTable.name,
              documentName: KnowledgeDocumentTable.name,
            })
            .from(KnowledgeChunkTable)
            .innerJoin(KnowledgeLibraryTable, eq(KnowledgeLibraryTable.id, KnowledgeChunkTable.library_id))
            .leftJoin(
              KnowledgeDocumentTable,
              and(
                eq(KnowledgeDocumentTable.library_id, KnowledgeChunkTable.library_id),
                eq(KnowledgeDocumentTable.path, KnowledgeChunkTable.path),
              ),
            )
            .where(
              cursor === undefined
                ? inArray(KnowledgeChunkTable.library_id, ids)
                : and(inArray(KnowledgeChunkTable.library_id, ids), gt(KnowledgeChunkTable.id, cursor)),
            )
            .orderBy(KnowledgeChunkTable.id)
            .limit(SCAN_BATCH)
            .all()
            .pipe(Effect.orDie)

          for (const row of rows) {
            const lower = row.text.toLocaleLowerCase()
            const name = row.documentName ?? row.path.split("/").pop() ?? row.path
            const hits = tokens.reduce((total, token) => total + (lower.includes(token) ? 1 : 0), 0)
            const matches = hits + (tokens.length > 0 && name.toLocaleLowerCase().includes(tokens[0] ?? "") ? 1 : 0)
            const lexical = tokens.length === 0 ? 0 : hits / tokens.length
            const vector =
              queryVector && row.embedding && row.embed_version === embedder?.version
                ? dot(queryVector, decodeVector(row.embedding))
                : undefined

            if (matches === 0 && (vector === undefined || vector < VECTOR_FLOOR)) continue
            keep(
              vector === undefined ? lexical : VECTOR_WEIGHT * Math.max(0, Math.min(1, vector)) + LEXICAL_WEIGHT * lexical,
              () => ({
                libraryID: row.libraryID,
                libraryName: row.libraryName,
                path: row.path,
                name,
                ordinal: row.ordinal,
                text: row.text,
              }),
            )
          }

          if (rows.length < SCAN_BATCH) break
          cursor = rows[rows.length - 1]!.id
        }

        return best
      }),
    })
  }),
)

export const node: LayerNode.Provider<Service, never, typeof Node.tags.values.global> = makeGlobalNode({
  service: Service,
  layer,
  deps: [Database.node, Project.node],
})

// A missing library only reaches us as SQLite's foreign key failure, which also covers a missing Project.
const isForeignKeyViolation = (error: EffectDrizzleQueryError) => {
  const cause = Cause.isCause(error.cause) ? Cause.squash(error.cause) : error.cause
  if (!isSqlError(cause) || cause.reason._tag !== "ConstraintError") return false
  return cause.reason.cause instanceof Error && cause.reason.cause.message.includes("FOREIGN KEY")
}
