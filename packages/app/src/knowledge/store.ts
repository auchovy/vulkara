import { createStore } from "solid-js/store"
import type { KnowledgeDocumentInfo, KnowledgeInfo } from "@vulkara/client/promise"
import type { KnowledgeDiscard } from "@/runtime/platform/platform"
import type { ServerApi } from "@/runtime/server/api"
import { ServerConnection, useServers } from "@/runtime/server/registry"
import { useGlobal } from "@/runtime/server/runtime"

export type KnowledgeFileKind = "document" | "spreadsheet" | "text"

/** The processing lifecycle a document is in, as the workspace shows it. */
export type KnowledgeFileStatus = "pending" | "parsing" | "indexing" | "ready" | "failed"

/** Present once a document has been queued, indexed or has failed; a document without it is readable. */
export type KnowledgeFileProcessing = {
  status: KnowledgeFileStatus
  /** 0-100 while parsing or indexing. */
  progress?: number
  /** Slices the index holds for this document, when the server reports them. */
  chunks?: number
  /** Slices of that document that already carry a vector. */
  embedded?: number
  error?: string
  /** When the last processing run touched the document. */
  at?: number
}

/** What one import looked at, kept and dropped. */
export type KnowledgeImportStats = {
  scanned: number
  kept: number
  /** Files whose content already existed in the library. */
  duplicates: number
  /** Files whose content nearly matched an existing document. */
  similar: number
  /** Non-documents, empty files and documents whose text could not be read. */
  skipped: number
}

export type KnowledgeFile = {
  path: string
  name: string
  /** Display name inside the library; the original file on disk keeps its own name. */
  label?: string
  size: number
  kind: KnowledgeFileKind
  /** Folder the document was imported from; empty for a file imported on its own. */
  root: string
  /** Absolute path of the original document, kept to show where it came from. */
  source: string
  /** Whitespace-insensitive digest of the text, so a later import skips the same content. */
  hash: string
  /** 64-bit SimHash as 16 hex characters, used to catch near-duplicates. */
  signature: string
  /** Length of the normalised text, so short fingerprints are not treated as similar. */
  length: number
  /** Folder the document was filed into inside the library; absent means the imported folder. */
  folder?: string
  favorite: boolean
  /** Last time the document was opened, for the recent list. */
  openedAt?: number
  /** Last time the entry changed, for sorting. */
  updatedAt: number
  /** Set while the document sits in the trash; it keeps its entry so restore loses nothing. */
  deletedAt?: number
  /** Why an import judged the document off-topic, or empty for a hand-made mark. */
  flag?: string
  processing?: KnowledgeFileProcessing
}

/** What the server currently holds for a library, so a lexical-only index is visible in the UI. */
export type KnowledgeIndexHealth = {
  status: "empty" | "indexing" | "ready" | "failed"
  /** Slices that carry a vector. */
  embedded: number
  /** Slices the server holds in total. */
  chunks: number
}

/** A document the import judged off-topic for the library's own description. */
export type KnowledgeFlag = {
  /** Library path of the flagged document. */
  path: string
  reason: string
}

export type KnowledgeLibrary = {
  id: string
  name: string
  /** What the library is for, written when it is created; imports judge documents against it. */
  description?: string
  createdAt: number
  files: KnowledgeFile[]
  /** Folders and files this library took content from. */
  sources: string[]
  /** Totals from the imported documents, summed across imports. */
  stats: KnowledgeImportStats
  /** Every file an import left out, so the library can explain each decision. */
  discards: KnowledgeDiscard[]
  /** Documents that may not belong; the user decides whether to remove them. */
  flags: KnowledgeFlag[]
  favorite: boolean
  /** Last time the library was opened, for the recent list. */
  openedAt?: number
  updatedAt: number
  /** Folders the user created to file documents into, beyond the imported roots. */
  folders: string[]
  /** Last reported server index health. */
  index: KnowledgeIndexHealth
}

type DocumentPatch = {
  paths: ReadonlyArray<string>
  label?: string | null
  folder?: string | null
  favorite?: boolean
  opened?: boolean
  deleted?: boolean
  flag?: string | null
}

let shared: ReturnType<typeof make> | undefined

/**
 * The server owns every library, its documents and their state, so this store is a view of the
 * server: `refresh` replaces it, and every change lands locally first and is written back.
 */
export function useKnowledgeLibraries() {
  const servers = useServers()
  const global = useGlobal()

  const api = () => {
    const connection = servers.list[0]

    return connection ? global.serverCtx(ServerConnection.key(connection))?.sdk.api : undefined
  }

  return (shared ??= make(api))
}

function make(api: () => ServerApi | undefined) {
  // `loaded` tells the workspace whether the shelf is empty because there are no libraries or
  // because the server has not answered yet; reading it prevents an empty surface before data.
  const [state, setState] = createStore<{ libraries: KnowledgeLibrary[]; loaded: boolean }>({
    libraries: [],
    loaded: false,
  })

  const client = () => api()?.experimental["server.knowledge"]

  /** A write that failed leaves the view wrong, so the next list read puts it back in step. */
  const settle = (write: Promise<unknown>) => {
    void write.catch(() => void refresh())
  }

  const update = (id: string, patch: Partial<KnowledgeLibrary>) =>
    setState("libraries", (current) => current.map((library) => (library.id === id ? { ...library, ...patch } : library)))

  const setFiles = (id: string, change: (files: KnowledgeFile[]) => KnowledgeFile[]) =>
    setState("libraries", (current) =>
      current.map((library) => (library.id === id ? { ...library, files: change(library.files) } : library)),
    )

  /** Maps a document change onto the request the server understands, when it carries one. */
  const patchDocuments = (id: string, paths: ReadonlyArray<string>, patch: Partial<KnowledgeFile>) => {
    const payload: DocumentPatch = { paths: [...paths] }

    if ("label" in patch) payload.label = patch.label || null
    if ("folder" in patch) payload.folder = patch.folder || null
    if ("favorite" in patch) payload.favorite = patch.favorite
    if ("openedAt" in patch) payload.opened = true
    if ("deletedAt" in patch) payload.deleted = patch.deletedAt !== undefined

    const target = client()
    const wrote = payload.label !== undefined || payload.folder !== undefined || payload.favorite !== undefined

    if (!target || !(wrote || payload.opened || payload.deleted !== undefined)) return
    settle(target["patch-documents"]({ libraryID: id, ...payload }))
  }

  const patchFile = (id: string, path: string, patch: Partial<KnowledgeFile>) => {
    setFiles(id, (files) => files.map((file) => (file.path === path ? { ...file, ...patch } : file)))
    patchDocuments(id, [path], patch)
  }

  const patchFiles = (id: string, paths: ReadonlyArray<string>, patch: Partial<KnowledgeFile>) => {
    const changed = new Set(paths)
    setFiles(id, (files) => files.map((file) => (changed.has(file.path) ? { ...file, ...patch } : file)))
    patchDocuments(id, paths, patch)
  }

  const clearFlags = (id: string, paths: ReadonlyArray<string>) => {
    const cleared = new Set(paths)

    setState("libraries", (current) =>
      current.map((library) =>
        library.id === id
          ? {
              ...library,
              flags: library.flags.filter((flag) => !cleared.has(flag.path)),
              files: library.files.map((file) => (cleared.has(file.path) ? { ...file, flag: undefined } : file)),
            }
          : library,
      ),
    )

    const target = client()

    if (target) settle(target["patch-documents"]({ libraryID: id, paths: [...paths], flag: null }))
  }

  const refresh = async () => {
    const target = client()

    try {
      if (!target) return
      const infos = await target.list().catch(() => undefined)

      if (!infos) return
      const libraries = await Promise.all(
        infos.map(async (info) => {
          const [documents, discards] = await Promise.all([
            target["document-list"]({ libraryID: info.id }).catch(() => [] as KnowledgeDocumentInfo[]),
            target.discards({ libraryID: info.id }).catch(() => [] as KnowledgeDiscard[]),
          ])

          return toLibrary(info, documents, discards)
        }),
      )

      setState("libraries", libraries)
    } finally {
      // A read that failed must not leave the workspace on its loading surface: the server owns the
      // data, and showing what is already known beats a spinner nothing will ever clear.
      setState("loaded", true)
    }
  }

  return {
    libraries: () => state.libraries,
    loaded: () => state.loaded,
    get: (id: string) => state.libraries.find((library) => library.id === id),
    refresh,
    /** The server assigns the id, so a new library appears only once it accepted the request. */
    create: async (name: string, description: string) => {
      const target = client()

      if (!target) return undefined
      const info = await target.create({ name, description: description || undefined })

      setState("libraries", (current) => [...current, toLibrary(info, [], [])])

      return info.id
    },
    rename: (id: string, name: string) => {
      update(id, { name })
      const target = client()

      if (target) settle(target.update({ libraryID: id, name }))
    },
    remove: (id: string) => setState("libraries", (current) => current.filter((library) => library.id !== id)),
    /** Changes one document's entry without touching the stored content. */
    patchFile,
    /** Applies the same change to several documents, one store write and one request for the batch. */
    patchFiles,
    /** A document keeps its entry while trashed, so restoring it brings the filing back too. */
    trashFiles: (id: string, paths: ReadonlyArray<string>) => patchFiles(id, paths, { deletedAt: Date.now() }),
    restoreFiles: (id: string, paths: ReadonlyArray<string>) => patchFiles(id, paths, { deletedAt: undefined }),
    /** Favorites and recent lists read the same flags the workspace toggles. */
    setFavorite: (id: string, favorite: boolean) => {
      update(id, { favorite })
      const target = client()

      if (target) settle(target.update({ libraryID: id, favorite }))
    },
    /**
     * Swaps one library's view-facing details for the server's current answer. The documents stay as
     * they are: an index poll only changes the library's status, and a full refresh replaces them.
     */
    applyInfo: (info: KnowledgeInfo) =>
      setState("libraries", (current) =>
        current.map((library) =>
          library.id === info.id
            ? {
                ...library,
                name: info.name,
                description: info.description,
                sources: [...info.sources],
                stats: info.stats,
                favorite: info.favorite,
                openedAt: info.openedAt,
                updatedAt: info.time.updated,
                folders: [...info.folders],
                index: { status: info.status, embedded: info.embeddedChunkCount, chunks: info.chunkCount },
              }
            : library,
        ),
      ),
    setFileFavorite: (id: string, path: string, favorite: boolean) => patchFile(id, path, { favorite }),
    markOpened: (id: string) => {
      update(id, { openedAt: Date.now() })
      const target = client()

      if (target) settle(target.update({ libraryID: id, opened: true }))
    },
    markFileOpened: (id: string, path: string) => patchFile(id, path, { openedAt: Date.now() }),
    removeFiles: (id: string, paths: ReadonlyArray<string>) => {
      const removed = new Set(paths)

      return setState("libraries", (current) =>
        current.map((library) =>
          library.id === id
            ? {
                ...library,
                files: library.files.filter((file) => !removed.has(file.path)),
                flags: library.flags.filter((flag) => !removed.has(flag.path)),
              }
            : library,
        ),
      )
    },
    /** Adds the flags an import found; a later import replaces the reason for the same document. */
    setFlags: (id: string, flags: ReadonlyArray<KnowledgeFlag>) => {
      setState("libraries", (current) =>
        current.map((library) => {
          if (library.id !== id) return library
          const merged = new Map(library.flags.map((flag) => [flag.path, flag]))

          for (const flag of flags) merged.set(flag.path, flag)

          const paths = new Set(library.files.map((file) => file.path))
          const kept = [...merged.values()].filter((flag) => paths.has(flag.path))

          return {
            ...library,
            flags: kept,
            files: library.files.map((file) => {
              const flag = kept.find((entry) => entry.path === file.path)

              return flag ? { ...file, flag: flag.reason } : file
            }),
          }
        }),
      )

      const target = client()

      if (target)
        for (const flag of flags)
          settle(target["patch-documents"]({ libraryID: id, paths: [flag.path], flag: flag.reason }))
    },
    clearFlag: (id: string, path: string) => clearFlags(id, [path]),
    /** Clears the mark from several documents at once. */
    clearFlags,
  }
}

function toLibrary(
  info: KnowledgeInfo,
  documents: ReadonlyArray<KnowledgeDocumentInfo>,
  discards: ReadonlyArray<KnowledgeDiscard>,
): KnowledgeLibrary {
  const files = documents.map((document) => toFile(document, info.status))

  return {
    id: info.id,
    name: info.name,
    description: info.description,
    createdAt: info.time.created,
    files,
    sources: info.sources,
    stats: info.stats,
    discards: [...discards],
    flags: files
      .filter((file) => file.flag !== undefined)
      .map((file) => ({ path: file.path, reason: file.flag ?? "" })),
    favorite: info.favorite,
    openedAt: info.openedAt,
    updatedAt: info.time.updated,
    folders: info.folders,
    index: { status: info.status, embedded: info.embeddedChunkCount, chunks: info.chunkCount },
  }
}

function toFile(document: KnowledgeDocumentInfo, status: KnowledgeInfo["status"]): KnowledgeFile {
  return {
    path: document.path,
    name: document.name,
    label: document.label,
    size: document.size,
    kind: document.kind,
    root: document.root,
    source: document.source,
    hash: document.hash,
    signature: document.signature,
    length: document.length,
    folder: document.folder,
    favorite: document.favorite,
    openedAt: document.openedAt,
    updatedAt: document.updatedAt,
    deletedAt: document.deletedAt,
    flag: document.flag,
    processing: processingOf(document, status),
  }
}

/**
 * The server indexes in the background: a library reports `indexing` while slices wait for a vector,
 * and a document whose slices are all embedded is already readable. Only the library itself reports
 * failure, so every document shares that status.
 */
function processingOf(
  document: KnowledgeDocumentInfo,
  status: KnowledgeInfo["status"],
): KnowledgeFileProcessing {
  const chunks = document.chunkCount ?? 0
  const embedded = document.embeddedChunkCount ?? 0

  if (status === "failed") return { status: "failed", chunks, embedded }
  if (status === "indexing" && embedded < chunks) return { status: "indexing", chunks, embedded }

  return { status: "ready", chunks, embedded }
}
