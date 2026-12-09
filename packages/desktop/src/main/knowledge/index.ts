export * as DesktopKnowledge from "./index"

import { Context, Effect, FileSystem, Layer, Path, Schema } from "effect"
import { statSync, watch, type FSWatcher } from "node:fs"
import { KnowledgeDiscard, KnowledgeDocument } from "../../shared/ipc-rpc/knowledge"
import { KnowledgeLocalChanges } from "../../shared/ipc-rpc/events"
import { emitIpcEvent } from "../ipc-events"
import { DesktopStorage } from "../storage"
import { getLastFocusedWindow } from "../windows"
import { selectNewDocuments, type KnownDocument } from "./dedupe"
import { createKnowledgeRecords } from "./records"
import { scanFiles } from "./scan"
import { identify } from "./similarity"

type Discard = Schema.Schema.Type<typeof KnowledgeDiscard>

/** A batch of changed local files for one library, ready to be uploaded. */
export type LibraryChange = {
  libraryID: string
  /** Folders and files the documents came from, so the server records where the content lives. */
  sources: ReadonlyArray<string>
  documents: ReadonlyArray<Schema.Schema.Type<typeof KnowledgeDocument>>
}

export type ImportProgress = {
  stage: "scan" | "convert" | "dedupe" | "done"
  /** Folder being walked, or the document being read. */
  current: string
  processed: number
  total: number
  kept: number
  duplicates: number
  similar: number
  skipped: number
}

export type ImportRequest = {
  libraryID: string
  /** Folders and files chosen in any mix; they are read, never written to. */
  paths: ReadonlyArray<string>
  /** What the server already holds, so a first import still recognises its content. */
  known: ReadonlyArray<KnownDocument>
}

export type Interface = ReturnType<typeof make>

export class Service extends Context.Service<Service, Interface>()("opencode/desktop/DesktopKnowledge") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const storage = yield* DesktopStorage.Service

    return Service.of(make(storage.db))
  }),
)

/** Editor and OS writes arrive in bursts, so a folder is rescanned once the burst settles. */
const WATCH_DEBOUNCE = 1500

type ScanServices = FileSystem.FileSystem | Path.Path

type Runner = <A, E>(effect: Effect.Effect<A, E, ScanServices>) => unknown

/**
 * Reads the chosen files, converts them to Markdown, and keeps a machine-local record of what each
 * file looked like. The text goes straight to the caller, which uploads it to the server; this
 * process stores no document text, only enough identity to notice a local change later.
 */
function make(db: Parameters<typeof createKnowledgeRecords>[0]) {
  const records = createKnowledgeRecords(db)
  /** Imports run in this process, so a library can report one that outlived the window that started it. */
  const running = new Map<string, ImportProgress>()
  const watchers = new Map<string, { roots: Set<string>; handles: Array<FSWatcher> }>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()

  const watchLibrary = (
    libraryID: string,
    context: Context.Context<ScanServices>,
  ) => {
    const watched = watchers.get(libraryID) ?? { roots: new Set<string>(), handles: [] }
    const runFork = Effect.runForkWith<ScanServices>(context)

    for (const root of records.roots(libraryID)) {
      if (watched.roots.has(root)) continue

      try {
        // Recursive watching covers a whole imported folder; a single imported file is watched as
        // the file it is. Editors that replace a file rather than rewriting it still emit an event.
        const handle = watch(root, { recursive: statSync(root).isDirectory() }, () =>
          schedule(libraryID, runFork),
        )
        handle.on("error", () => handle.close())
        watched.roots.add(root)
        watched.handles.push(handle)
      } catch {
        // Some platforms cannot watch recursively; the next launch and the next import still scan.
      }
    }

    watchers.set(libraryID, watched)
  }

  const schedule = (libraryID: string, runFork: Runner) => {
    const pending = timers.get(libraryID)
    if (pending) clearTimeout(pending)

    timers.set(
      libraryID,
      setTimeout(() => {
        timers.delete(libraryID)
        runFork(
          collect(libraryID).pipe(
            Effect.tap((change) => Effect.sync(() => publish(change))),
            Effect.asVoid,
            Effect.catch((error) => Effect.logWarning("knowledge watch scan failed", { libraryID, error })),
          ),
        )
      }, WATCH_DEBOUNCE),
    )
  }

  const publish = (change: LibraryChange | undefined) => {
    if (!change || change.documents.length === 0) return

    const window = getLastFocusedWindow()

    if (!window || window.isDestroyed()) return

    emitIpcEvent(window.webContents, new KnowledgeLocalChanges(change))
  }

  /**
   * Reads only the files that moved since the library last took them. A record the server has not
   * confirmed yet counts as moved, so a failed upload is retried on the next scan or launch.
   */
  const collect = (libraryID: string) =>
    Effect.gen(function* () {
      const roots = records.roots(libraryID)
      if (roots.length === 0) return undefined

      const indexed = records.files(libraryID)
      // A removed document no longer exists on the server or in the library, so it must not answer
      // for a duplicate or keep a library path taken. Its source is still on disk; the ignored set
      // is what stops this scan from reading it back in.
      const removed = new Set(indexed.filter((row) => row.removed).map((row) => row.source))
      const active = indexed.filter((row) => !row.removed)
      const confirmed = new Map(
        active
          .filter((row) => row.synced)
          .map((row) => [row.source, { size: row.size, mtime: row.mtime }] as const),
      )
      const paths = new Map(active.map((row) => [row.source, row.path] as const))

      const scanned = yield* scanFiles(
        { paths: roots, roots: Object.fromEntries(active.map((row) => [row.source, row.root])) },
        {
          known: confirmed,
          changedOnly: true,
          pathOf: (file) => paths.get(file.absolute),
          knownPaths: active.map((row) => row.path),
          ignored: removed,
        },
      )

      if (scanned.documents.length === 0) return undefined

      // Only a document the server confirmed may answer for the content already held. A record
      // still waiting for its upload has not reached the server, so treating its untouched file as
      // a duplicate would mark it synced and drop the upload this scan exists to retry.
      const selection = selectNewDocuments(
        scanned.documents,
        active
          .filter((row) => row.synced)
          .map((row) => ({
            path: row.path,
            source: row.source,
            hash: row.hash,
            signature: row.signature,
            length: row.length,
          })),
      )
      const rejected = new Set([...selection.duplicates, ...selection.similar].map((document) => document.source))

      // A rejected file never reaches the server, so its record is final; a kept file stays pending
      // until the renderer reports that the upload landed.
      records.rememberFiles(
        scanned.documents.map((document) => ({
          library_id: libraryID,
          source: document.source,
          path: document.path,
          root: document.root,
          size: document.size,
          mtime: document.mtime,
          ...identify(document.content),
          synced: rejected.has(document.source),
        })),
      )

      if (selection.kept.length === 0) return undefined

      return {
        libraryID,
        sources: roots,
        documents: selection.kept.map((document) => ({
          path: document.path,
          name: document.name,
          kind: document.kind,
          size: document.size,
          root: document.root,
          source: document.source,
          ...identify(document.content),
          text: document.content,
        })),
      } satisfies LibraryChange
    })

  return {
    importPaths: (request: ImportRequest, onProgress?: (progress: ImportProgress) => Effect.Effect<void>) => {
      // Progress is tracked in this process, not only streamed to the window that asked: the user may
      // leave the workspace while the import keeps running and come back to watch it finish.
      const report = (progress: ImportProgress) => {
        running.set(request.libraryID, progress)

        return onProgress ? onProgress(progress) : Effect.void
      }

      return Effect.gen(function* () {
        const context = yield* Effect.context<ScanServices>()
        const stats = { scanned: 0, kept: 0, duplicates: 0, similar: 0, skipped: 0 }
        const indexed = records.files(request.libraryID).filter((row) => !row.removed)
        // A library imported before this machine kept records still knows its paths through the
        // server's list, so re-importing one of its files updates that document either way.
        const paths = new Map([
          ...indexed.map((row) => [row.source, row.path] as const),
          ...request.known.map((document) => [document.source, document.path] as const),
        ])

        yield* report({ stage: "scan", current: "", processed: 0, total: 0, ...stats })

        const scanned = yield* scanFiles(
          {
            paths: request.paths,
            // A file picked on its own still belongs to the folder it was imported from, so it keeps
            // its library path and updates that document instead of becoming a second one.
            roots: Object.fromEntries(indexed.map((row) => [row.source, row.root])),
          },
          {
            pathOf: (file) => paths.get(file.absolute),
            knownPaths: paths.values(),
            onProgress: (progress) =>
              report({
                stage: progress.stage === "scan" ? "scan" : "convert",
                current: progress.current,
                processed: progress.processed,
                total: progress.total,
                kept: stats.kept,
                duplicates: stats.duplicates,
                similar: stats.similar,
                skipped: stats.skipped,
              }),
          },
        )

        stats.scanned = scanned.stats.scanned
        stats.skipped = scanned.stats.skipped

        yield* report({
          stage: "dedupe",
          current: "",
          processed: scanned.documents.length,
          total: scanned.documents.length,
          ...stats,
        })

        const known: Array<KnownDocument> = [
          ...indexed.map((row) => ({
            path: row.path,
            source: row.source,
            hash: row.hash,
            signature: row.signature,
            length: row.length,
          })),
          ...request.known,
        ]

        const selection = selectNewDocuments(scanned.documents, known)
        stats.duplicates = selection.duplicates.length
        stats.similar = selection.similar.length
        stats.kept = selection.kept.length

        // Everything the import left out, with enough detail to explain each decision.
        const discards: Array<Discard> = [
          ...scanned.skipped.map((file) => ({ reason: file.reason, path: file.path, name: file.name })),
          ...selection.duplicates.map((file) => ({
            reason: "duplicate" as const,
            path: file.source,
            name: file.name,
            matched: file.matched,
          })),
          ...selection.similar.map((file) => ({
            reason: "similar" as const,
            path: file.source,
            name: file.name,
            matched: file.matched,
          })),
        ]

        // The identity is computed once here, from the same text that is about to be uploaded.
        const documents = selection.kept.map((document) => ({
          path: document.path,
          name: document.name,
          kind: document.kind,
          size: document.size,
          root: document.root,
          source: document.source,
          ...identify(document.content),
          text: document.content,
        }))

        // The library is now watched from every place it was imported from, so a later edit syncs
        // without the user picking the folder again.
        records.rememberRoots(request.libraryID, request.paths)
        watchLibrary(request.libraryID, context)

        const rejected = new Set([...selection.duplicates, ...selection.similar].map((document) => document.source))
        records.rememberFiles(
          scanned.documents.map((document) => ({
            library_id: request.libraryID,
            source: document.source,
            path: document.path,
            root: document.root,
            size: document.size,
            mtime: document.mtime,
            ...identify(document.content),
            synced: rejected.has(document.source),
          })),
        )

        yield* report({
          stage: "done",
          current: "",
          processed: scanned.documents.length,
          total: scanned.documents.length,
          ...stats,
        })

        return { documents, stats, discards }
      }).pipe(Effect.ensuring(Effect.sync(() => running.delete(request.libraryID))))
    },
    /** The import still running for a library, or null once it finished. */
    status: (libraryID: string) =>
      Effect.sync(() => {
        const progress = running.get(libraryID)

        return progress ? { ...progress, libraryID } : null
      }),
    /**
     * Rejoins every library this machine has imported from: starts watching it and returns whatever
     * changed while the app was closed. The renderer uploads each batch and confirms it.
     */
    resume: () =>
      Effect.gen(function* () {
        const context = yield* Effect.context<ScanServices>()
        const libraries: Array<LibraryChange> = []

        for (const libraryID of records.libraries()) {
          watchLibrary(libraryID, context)

          const change = yield* collect(libraryID)

          if (change && change.documents.length > 0) libraries.push(change)
        }

        return { libraries }
      }),
    /** The renderer uploaded these files, so their records may stay quiet until they change again. */
    markSynced: (libraryID: string, sources: ReadonlyArray<string>) =>
      Effect.sync(() => ({ synced: records.markSynced(libraryID, sources) })),
    /**
     * The user took these documents out of the library. The source files stay on disk, so the
     * record becomes a tombstone that later scans skip instead of importing them again.
     */
    forget: (libraryID: string, paths: ReadonlyArray<string>) =>
      Effect.sync(() => ({ removed: records.forgetFiles(libraryID, paths) })),
  }
}
