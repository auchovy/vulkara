import { Button } from "@vulkara/ui/button"
import { useDialog } from "@vulkara/ui/context/dialog"
import { ConfirmDialog } from "@vulkara/ui/confirm-dialog"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitleGroup } from "@vulkara/ui/dialog"
import { Icon } from "@vulkara/ui/icon"
import { Loader } from "@vulkara/ui/loader"
import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { createStore } from "solid-js/store"
import { useLanguage } from "@/runtime/i18n/language"
import {
  usePlatform,
  type KnowledgeDiscard,
  type KnowledgeDiscardReason,
  type KnowledgeDocument,
  type KnowledgeLocalChange,
  type KnowledgeImportStats,
} from "@/runtime/platform/platform"
import { ServerConnection, useServers } from "@/runtime/server/registry"
import { useGlobal } from "@/runtime/server/runtime"
import { showToast } from "@/shell/notifications/toast"
import { useLayout } from "@/shell/state/layout"
import { DISCARD_GROUPS, discardGroup, type DiscardGroup } from "./display"
import { importKnowledge, pickKnowledgeSources } from "./import"
import { knowledgeImports, type KnowledgeImportJob } from "./import-status"
import { NewLibraryDialog } from "./new-library-dialog"
import { previewPath, transition, type PreviewState } from "./preview-machine"
import { useKnowledgeLibraries, type KnowledgeFile, type KnowledgeFlag, type KnowledgeLibrary } from "./store"
import { removeKnowledgeDocuments, removeKnowledgeLibraryFromServer, syncKnowledgeLibrary } from "./sync"
import "./knowledge.css"

/**
 * The knowledge model: the libraries, the open one, the file selection and the preview. The navigation column and
 * the workspace share one instance, so the file list, the bulk actions and the preview always agree.
 */
export function createKnowledge() {
  const language = useLanguage()
  const platform = usePlatform()
  const servers = useServers()
  const global = useGlobal()
  const dialog = useDialog()
  const layout = useLayout()
  const libraries = useKnowledgeLibraries()

  // SAFETY: an empty array literal has no element to infer from, and every write below stores a knowledge-file path.
  const [state, setState] = createStore({
    query: "",
    importError: "",
    selectedFiles: [] as string[],
  })

  // The preview is its own lifecycle: opening a file must never look like an idle pane with stale text.
  const [preview, setPreview] = createSignal<PreviewState>({ status: "idle" })

  const closePreview = () => setPreview((current) => transition(current, { type: "file.closed" }))

  const previewText = () => {
    const current = preview()

    return current.status === "ready" ? current.text : ""
  }

  const previewMessage = () => {
    const current = preview()

    return current.status === "failed" ? current.message : ""
  }

  const library = createMemo(() => {
    const id = layout.destination.knowledge.library()

    return id ? libraries.get(id) : undefined
  })

  /** The running import for the open library, whose pipeline the workspace renders. */
  const job = () => {
    const current = library()

    return current ? knowledgeImports.get(current.id) : undefined
  }

  const visibleFiles = createMemo(() => {
    const query = state.query.trim().toLocaleLowerCase()

    return [...(library()?.files ?? [])]
      .filter(
        (file) =>
          !query || file.path.toLocaleLowerCase().includes(query) || file.source.toLocaleLowerCase().includes(query),
      )
      .sort((a, b) => a.path.localeCompare(b.path))
  })

  const fileGroups = createMemo(() => {
    const groups = new Map<string, KnowledgeFile[]>()

    for (const file of visibleFiles()) {
      const slash = file.path.lastIndexOf("/")
      const directory = slash === -1 ? "" : file.path.slice(0, slash)
      const files = groups.get(directory)

      if (files) files.push(file)
      else groups.set(directory, [file])
    }

    return [...groups.entries()]
  })

  const previewFile = createMemo(() => library()?.files.find((file) => file.path === previewPath(preview())))

  const allVisibleSelected = createMemo(() => {
    const files = visibleFiles()

    return files.length > 0 && files.every((file) => state.selectedFiles.includes(file.path))
  })

  /**
   * Runs this window started itself. Only those have a promise that uploads their documents; a run
   * the window merely adopted from the desktop process has no caller left, so its completion drains
   * the record instead.
   */
  const startedImports = new Set<string>()

  // Progress arrives while the import promise is still pending, so it cannot be read from its result.
  onMount(() => {
    const stop = platform.onKnowledgeImportProgress?.((progress) => {
      // A run this window never started (its predecessor reloaded or closed) has no promise to
      // await here, so the files it read would sit unsynced in the desktop record until the next
      // launch. Hand them to the server as soon as the run reports it is done.
      if (progress.stage === "done") {
        if (!startedImports.has(progress.libraryID)) void drainPendingKnowledge()

        return
      }

      knowledgeImports.update(progress)
    })

    // A watched file changed while the app was running.
    const stopLocal = platform.onKnowledgeLocalChanges?.((change) => void uploadLocalChanges(change))

    onCleanup(() => {
      stop?.()
      stopLocal?.()
    })
  })

  /**
   * Changes made while the app was closed only surface once something asks for them, and a batch
   * has nowhere to go until a server is reachable. Watchers start at the same moment, so later
   * edits arrive as they happen.
   */
  const drainPendingKnowledge = () =>
    platform
      .resumeKnowledgeSync?.()
      .then((result) => {
        for (const change of result?.libraries ?? []) void uploadLocalChanges(change)
      })
      .catch(() => undefined)

  let resumed = false

  createEffect(() => {
    if (resumed || !knowledgeApi()) return

    resumed = true
    void drainPendingKnowledge()
  })

  const openNewLibrary = () =>
    void dialog.show(() => (
      <NewLibraryDialog
        onCreate={(name, description) => {
          void libraries.create(name, description).then((id) => {
            // A library the server refused leaves the current view where it was instead of opening nothing.
            if (!id) return
            layout.destination.knowledge.setLibrary(id)
            setState({ query: "", selectedFiles: [] })
            closePreview()
          })
        }}
      />
    ))

  /**
   * Opening a library reads the server, which owns it, and rejoins an import that kept running
   * after the user left the workspace.
   */
  const openLibrary = (target: KnowledgeLibrary) => {
    layout.destination.knowledge.setLibrary(target.id)
    setState({ query: "", selectedFiles: [] })
    closePreview()

    void libraries.refresh()

    void platform
      .knowledgeImportStatus?.(target.id)
      .then((result) => {
        if (!result) return

        // An upload this window is already following has no desktop-side run to ask about, so the
        // desktop's silence must not end the banner the upload is still reporting into.
        if (knowledgeImports.get(target.id)?.stage === "upload") return

        if (!result.progress || result.progress.stage === "done") {
          knowledgeImports.end(target.id)

          return
        }

        knowledgeImports.resume(result.progress)
      })
      .catch(() => undefined)
  }

  const closeLibrary = () => {
    layout.destination.knowledge.setLibrary(undefined)
    setState({ query: "", selectedFiles: [] })
    closePreview()
  }

  /** Libraries imported before the detail list existed only have counts, so their chips stay read-only. */
  const discardsOf = (target: KnowledgeLibrary, group: DiscardGroup) =>
    (target.discards ?? []).filter((discard) => discardGroup(discard.reason) === group)

  /** The chip counts what the detail list can show, so the number and the list always agree. */
  const skipCount = (target: KnowledgeLibrary, group: DiscardGroup) => {
    if (target.discards?.length) return discardsOf(target, group).length

    if (group === "duplicate") return target.stats?.duplicates ?? 0

    if (group === "similar") return target.stats?.similar ?? 0

    return target.stats?.skipped ?? 0
  }

  const flagOf = (target: KnowledgeLibrary, path: string) => (target.flags ?? []).find((flag) => flag.path === path)

  const openDiscards = (target: KnowledgeLibrary, group: DiscardGroup) => {
    const discards = target.discards ?? []

    if (!discards.some((discard) => discardGroup(discard.reason) === group)) return

    void dialog.show(() => <DiscardsDialog discards={discards} initial={group} />)
  }

  /** Library content lives on the server, so dropping a document never touches the imported folder. */
  const knowledgeApi = () => {
    const connection = servers.list[0]

    return connection ? global.serverCtx(ServerConnection.key(connection))?.sdk.api : undefined
  }

  /**
   * Indexing runs after the upload returns, so the sync response cannot yet say whether vectors were
   * built. Reading the server when the workspace opens keeps a degraded index visible after a
   * restart, not only in the session that imported it.
   */
  const refreshIndexHealth = () => libraries.refresh()

  /**
   * Indexing runs after the upload returns, so the sync response cannot yet say whether vectors were
   * built. Watching the library until it settles is what makes a lexical-only index visible.
   */
  const trackIndexHealth = async (libraryID: string) => {
    const api = knowledgeApi()

    if (!api) return

    for (let attempt = 0; attempt < 60; attempt++) {
      const info = await api.experimental["server.knowledge"]
        .library({ libraryID })
        .catch(() => undefined)

      if (!info) return

      libraries.applyInfo(info)

      if (info.status === "indexing") {
        await new Promise((resolve) => setTimeout(resolve, 2000))

        continue
      }

      if (info.status === "failed" || (info.chunkCount > 0 && info.embeddedChunkCount < info.chunkCount))
        showToast({
          variant: "error",
          title: language.t("knowledge.index.degraded.title"),
          description: language.t("knowledge.index.degraded.description", {
            embedded: info.embeddedChunkCount,
            chunks: info.chunkCount,
          }),
        })

      // The documents landed while their vectors were still building, so their per-document counts
      // are only right once the index settles.
      await libraries.refresh().catch(() => undefined)

      return
    }
  }

  /**
   * The server keeps the only copy of a library's text, so an import hands it every document it
   * read, plus what it looked at and what it left out. The upload merges by content hash, so
   * re-importing unchanged files only checks them.
   */
  const uploadServerCopy = async (
    target: KnowledgeLibrary,
    imported: {
      documents: ReadonlyArray<KnowledgeDocument>
      sources: ReadonlyArray<string>
      stats: KnowledgeImportStats
      discards: ReadonlyArray<KnowledgeDiscard>
    },
    onProgress?: (progress: { read: number; total: number; current: string }) => void,
  ) => {
    const api = knowledgeApi()

    if (!api) return

    await syncKnowledgeLibrary({ api, library: target, ...imported, onProgress })
    // The server holds the documents now; rebuilding vectors runs behind the request. The upload is
    // done, so its banner ends here: confirming the local record is bookkeeping that must not keep
    // the workspace saying it is still uploading.
    knowledgeImports.end(target.id)
    // The local record only stops treating these files as pending once the upload lands, so a failed
    // import is retried by the next launch instead of silently keeping the server behind the disk.
    await platform.markKnowledgeSynced?.({
      libraryID: target.id,
      paths: imported.documents.map((document) => document.source),
    })
    await libraries.refresh()
    void trackIndexHealth(target.id)
  }

  /**
   * Uploads a batch of local changes. The server holds the only copy of the text, so the local
   * record is only confirmed after the request lands: a failed upload stays pending and comes back
   * on the next scan or launch.
   */
  const uploadLocalChanges = async (change: KnowledgeLocalChange) => {
    if (!change.documents.length) return

    const api = knowledgeApi()

    if (!api) return

    if (!libraries.get(change.libraryID)) await libraries.refresh()

    const target = libraries.get(change.libraryID)

    if (!target) return

    const total = change.documents.length

    try {
      await syncKnowledgeLibrary({
        api,
        library: target,
        documents: change.documents,
        sources: change.sources,
        stats: { scanned: total, kept: total, duplicates: 0, similar: 0, skipped: 0 },
        discards: [],
      })
      await platform.markKnowledgeSynced?.({
        libraryID: target.id,
        paths: change.documents.map((document) => document.source),
      })
      await libraries.refresh()
      void trackIndexHealth(target.id)
    } catch {
      // The record stays unsynced, so the next launch uploads the batch again.
    }
  }

  /** Removes the server copy first: a local row that vanishes while the server keeps the text is a ghost hit. */
  const removeFromServer = async (libraryID: string, paths: ReadonlyArray<string>) => {
    const api = knowledgeApi()

    if (!api || paths.length === 0) return true

    try {
      await removeKnowledgeDocuments(api, libraryID, paths)

      return true
    } catch (error) {
      showToast({
        variant: "error",
        title: language.t("knowledge.remove.failed"),
        description: error instanceof Error ? error.message : String(error),
      })

      return false
    }
  }

  const dropServerCopy = async (libraryID: string) => {
    const api = knowledgeApi()

    if (!api) return true

    try {
      await removeKnowledgeLibraryFromServer(api, libraryID)

      return true
    } catch (error) {
      showToast({
        variant: "error",
        title: language.t("knowledge.delete.failed"),
        description: error instanceof Error ? error.message : String(error),
      })

      return false
    }
  }

  /** The user decides: a flagged document stays unless they remove it, and the flag can be cleared. */
  const openFlag = (target: KnowledgeLibrary, file: KnowledgeFile, flag: KnowledgeFlag) =>
    void dialog.show(() => (
      <FlaggedFileDialog
        name={file.name}
        reason={flag.reason}
        onKeep={() => libraries.clearFlag(target.id, file.path)}
        onRemove={async () => {
          if (!(await removeFromServer(target.id, [file.path]))) return
          libraries.removeFiles(target.id, [file.path])
          // The source file is still on disk, so the local record has to remember the removal too.
          void platform
            .forgetKnowledgeFiles?.({ libraryID: target.id, paths: [file.path] })
            .catch(() => undefined)

          if (previewPath(preview()) === file.path) closePreview()
        }}
      />
    ))

  /** Documents an import judged off-topic stay in the library until someone removes them. */
  const flaggedPaths = (target: KnowledgeLibrary) => (target.flags ?? []).map((flag) => flag.path)

  const flaggedIn = (target: KnowledgeLibrary, paths: ReadonlyArray<string>) => {
    const flagged = new Set(flaggedPaths(target))

    return paths.filter((path) => flagged.has(path))
  }

  /** Marking by hand leaves the reason empty, so the row keeps the generic label. */
  const markPaths = (target: KnowledgeLibrary, paths: ReadonlyArray<string>) => {
    if (!paths.length) return

    libraries.setFlags(
      target.id,
      paths.map((path) => ({ path, reason: "" })),
    )
  }

  const unmarkPaths = (target: KnowledgeLibrary, paths: ReadonlyArray<string>) => {
    if (!paths.length) return

    libraries.clearFlags(target.id, paths)
  }

  const removePaths = async (target: KnowledgeLibrary, paths: ReadonlyArray<string>) => {
    if (!paths.length) return false

    if (!(await removeFromServer(target.id, paths))) return false

    await libraries.refresh()

    if (paths.includes(previewPath(preview()))) closePreview()
    setState("selectedFiles", (current) => current.filter((path) => !paths.includes(path)))

    // The server no longer has these documents, but their source files are still on disk. Telling
    // the desktop process keeps the next scan from importing them back into the library; a failed
    // bookkeeping call must not undo the removal the user already saw.
    await platform
      .forgetKnowledgeFiles?.({ libraryID: target.id, paths: [...paths] })
      .catch(() => undefined)

    return true
  }

  const confirmRemovePaths = (target: KnowledgeLibrary, paths: ReadonlyArray<string>, onRemoved?: () => void) => {
    if (!paths.length) return

    void dialog.show(() => (
      <RemoveFilesDialog
        count={paths.length}
        onConfirm={async () => {
          if (await removePaths(target, paths)) onRemoved?.()
        }}
      />
    ))
  }

  /** One action for everything the library marked, instead of deleting them one by one. */
  const confirmRemoveFlagged = (target: KnowledgeLibrary) => {
    const paths = flaggedPaths(target)

    if (!paths.length) return

    void dialog.show(() => (
      <RemoveFilesDialog count={paths.length} flagged onConfirm={() => removePaths(target, paths)} />
    ))
  }

  const removeLibrary = (target: KnowledgeLibrary) => {
    void dialog.show(() => (
      <RemoveLibraryDialog
        name={target.name}
        onConfirm={async () => {
          if (!(await dropServerCopy(target.id))) return
          libraries.remove(target.id)
          layout.destination.knowledge.setLibrary(undefined)
          setState("selectedFiles", [])
          closePreview()
        }}
      />
    ))
  }

  /**
   * Paths picked while a run for the same library is still going. The banner follows one run and
   * the upload writes one server copy, so a second pick waits here instead of being dropped, and
   * it runs as soon as the first finishes.
   */
  const queuedImports = new Map<string, string[]>()

  /** One entry point: the picker accepts folders and files together, several at a time. */
  const runImport = async (sources?: ReadonlyArray<string>, owner?: KnowledgeLibrary) => {
    const target = owner ? libraries.get(owner.id) : library()

    if (!target) return
    const paths = sources?.length ? [...sources] : await pickKnowledgeSources(platform)

    if (!paths.length) return

    if (knowledgeImports.get(target.id)) {
      queuedImports.set(target.id, [...(queuedImports.get(target.id) ?? []), ...paths])
      showToast(language.t("knowledge.import.queued"))

      return
    }

    setState("importError", "")
    knowledgeImports.begin(target.id)
    startedImports.add(target.id)

    try {
      const imported = await importKnowledge({
        platform,
        libraryID: target.id,
        paths,
        // What the server already holds, so a first import on this machine still recognises its content.
        known: target.files.map((file) => ({
          path: file.path,
          source: file.source,
          hash: file.hash,
          signature: file.signature,
          length: file.length,
        })),
      })

      if (!imported) return

      setState("selectedFiles", [])
      closePreview()

      // The server keeps the copy the knowledge agent searches, so its upload keeps reporting after
      // the files land. A failure here does not undo the import, so it is reported apart from it.
      try {
        await uploadServerCopy(
          target,
          { documents: imported.documents, sources: paths, stats: imported.stats, discards: imported.discards },
          (progress) => knowledgeImports.upload(target.id, progress),
        )
      } catch (error) {
        setState(
          "importError",
          language.t("knowledge.import.uploadFailed", {
            message: error instanceof Error ? error.message : String(error),
          }),
        )
      }
    } catch (error) {
      setState("importError", error instanceof Error ? error.message : String(error))
    } finally {
      knowledgeImports.end(target.id)
      startedImports.delete(target.id)

      const queued = queuedImports.get(target.id)

      if (queued?.length) {
        queuedImports.delete(target.id)
        void runImport(queued, target)
      }
    }
  }

  const openFile = async (target: KnowledgeLibrary, file: KnowledgeFile) => {
    setPreview((current) => transition(current, { type: "file.opened", path: file.path }))

    try {
      const api = knowledgeApi()
      const result = api
        ? await api.experimental["server.knowledge"].document({ libraryID: target.id, path: file.path })
        : undefined
      // The machine drops a read for a file the user already left.
      setPreview((current) => transition(current, { type: "file.loaded", path: file.path, text: result?.text ?? "" }))
    } catch (error) {
      setPreview((current) =>
        transition(current, {
          type: "file.failed",
          path: file.path,
          message: error instanceof Error ? error.message : String(error),
        }),
      )
    }
  }

  const retryPreview = () => {
    const target = library()
    const file = previewFile()

    if (target && file) void openFile(target, file)
  }

  const toggleFile = (path: string, checked: boolean) =>
    setState("selectedFiles", (current) =>
      checked ? [...new Set([...current, path])] : current.filter((item) => item !== path),
    )

  const toggleVisible = (checked: boolean) => {
    const paths = visibleFiles().map((file) => file.path)

    setState("selectedFiles", (current) =>
      checked ? [...new Set([...current, ...paths])] : current.filter((path) => !paths.includes(path)),
    )
  }

  const removeSelectedFiles = () => {
    const target = library()
    const paths = [...state.selectedFiles]

    if (!target || !paths.length) return

    void removePaths(target, paths)
  }

  const confirmRemoveFiles = () => {
    const count = state.selectedFiles.length

    if (!count) return

    void dialog.show(() => <RemoveFilesDialog count={count} onConfirm={removeSelectedFiles} />)
  }

  return {
    libraries,
    library,
    query: () => state.query,
    setQuery: (value: string) => setState("query", value),
    selectedFiles: () => state.selectedFiles,
    preview,
    previewPath: () => previewPath(preview()),
    previewText,
    previewMessage,
    previewFile,
    job,
    importError: () => state.importError,
    dismissImportError: () => setState("importError", ""),
    visibleFiles,
    fileGroups,
    allVisibleSelected,
    openLibrary,
    closeLibrary,
    openNewLibrary,
    refreshIndexHealth,
    runImport,
    removeLibrary,
    openFile,
    closePreview,
    retryPreview,
    toggleFile,
    toggleVisible,
    markSelection() {
      const target = library()

      if (target) markPaths(target, state.selectedFiles)
    },
    unmarkSelection() {
      const target = library()

      if (target) unmarkPaths(target, state.selectedFiles)
    },
    markPaths,
    unmarkPaths,
    flagOf,
    flaggedIn,
    flaggedPaths,
    openFlag,
    skipCount,
    discardsOf,
    openDiscards,
    confirmRemovePaths,
    confirmRemoveFiles,
    confirmRemoveFlagged,
  }
}

export type Knowledge = ReturnType<typeof createKnowledge>

/** Only ignored kinds carry a reason label; duplicates explain the document they matched instead. */
function ignoredReasonKey(reason: KnowledgeDiscardReason) {
  if (reason === "unsupported") return "knowledge.discards.reason.unsupported" as const

  if (reason === "noise") return "knowledge.discards.reason.noise" as const

  if (reason === "tooLarge") return "knowledge.discards.reason.tooLarge" as const

  return "knowledge.discards.reason.empty" as const
}

function discardCountKey(group: DiscardGroup) {
  if (group === "duplicate") return "knowledge.import.duplicates" as const

  if (group === "similar") return "knowledge.import.similar" as const

  return "knowledge.import.ignored" as const
}

/** A skipped-file chip opens the detail list when the library kept one; older libraries only have counts. */
export function DiscardChip(props: { label: string; onOpen?: () => void }) {
  return (
    <Show when={props.onOpen} fallback={<span class="knowledge-chip">{props.label}</span>}>
      {(onOpen) => {
        const open = onOpen()

        return (
          <button type="button" class="knowledge-chip knowledge-chip-button" onClick={() => open()}>
            {props.label}
          </button>
        )
      }}
    </Show>
  )
}

/**
 * What one import left out, one list per reason. Duplicates name the library document they matched so the
 * user can tell a real copy from a re-export, and ignored files name the rule that dropped them.
 */
function DiscardsDialog(props: { discards: ReadonlyArray<KnowledgeDiscard>; initial: DiscardGroup }) {
  const dialog = useDialog()
  const language = useLanguage()
  const [state, setState] = createStore({ group: props.initial })

  const groups = () => DISCARD_GROUPS.filter((group) => props.discards.some((d) => discardGroup(d.reason) === group))
  const active = () => (groups().includes(state.group) ? state.group : groups()[0])
  const items = () => props.discards.filter((discard) => discardGroup(discard.reason) === active())
  const countOf = (group: DiscardGroup) => props.discards.filter((d) => discardGroup(d.reason) === group).length

  return (
    <Dialog size="large">
      <DialogHeader>
        <DialogTitleGroup
          title={language.t("knowledge.discards.title")}
          description={language.t("knowledge.discards.description")}
        />
      </DialogHeader>
      <DialogBody class="knowledge-discards">
        <div class="knowledge-discard-filters">
          <For each={groups()}>
            {(group) => (
              <button
                type="button"
                class="knowledge-chip knowledge-chip-button"
                data-selected={active() === group ? "" : undefined}
                onClick={() => setState("group", group)}
              >
                {language.plural(discardCountKey(group), countOf(group), { count: countOf(group) })}
              </button>
            )}
          </For>
        </div>
        <div class="knowledge-discard-list" data-scrollable>
          <For each={items()}>
            {(discard) => (
              <div class="knowledge-discard-item">
                <div class="min-w-0 flex-1">
                  <div dir="auto" class="truncate text-[13px] leading-[var(--line-height-compact)]">
                    {discard.name}
                  </div>
                  <div
                    dir="auto"
                    class="truncate text-[12px] leading-[var(--line-height-compact)] text-v2-text-text-faint"
                    title={discard.path}
                  >
                    {discard.path}
                  </div>
                  <Show when={discard.matched}>
                    {(matched) => (
                      <div
                        dir="auto"
                        class="truncate text-[12px] leading-[var(--line-height-compact)] text-v2-text-text-muted"
                        title={matched()}
                      >
                        {language.t(
                          discard.reason === "duplicate"
                            ? "knowledge.discards.duplicate"
                            : "knowledge.discards.similar",
                          { path: matched() },
                        )}
                      </div>
                    )}
                  </Show>
                </div>
                <Show when={discardGroup(discard.reason) === "ignored"}>
                  <span class="knowledge-chip">{language.t(ignoredReasonKey(discard.reason))}</span>
                </Show>
              </div>
            )}
          </For>
        </div>
      </DialogBody>
      <DialogFooter>
        <Button variant="neutral" autofocus onClick={() => dialog.close()}>
          {language.t("common.close")}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}

/** Asks before dropping library entries; the imported folder always keeps its files. */
function RemoveLibraryDialog(props: { name: string; onConfirm: () => void }) {
  const dialog = useDialog()
  const language = useLanguage()

  return (
    <Dialog fit>
      <DialogHeader hideClose>
        <DialogTitleGroup
          title={language.t("knowledge.delete")}
          description={language.t("knowledge.delete.confirm", { name: props.name })}
        />
      </DialogHeader>
      <DialogFooter>
        <Button variant="neutral" autofocus onClick={() => dialog.close()}>
          {language.t("common.cancel")}
        </Button>
        <Button
          variant="danger"
          onClick={() => {
            dialog.close()
            props.onConfirm()
          }}
        >
          {language.t("knowledge.delete")}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}

function RemoveFilesDialog(props: { count: number; flagged?: boolean; onConfirm: () => void }) {
  const language = useLanguage()

  return (
    <ConfirmDialog
      title={language.t(props.flagged ? "knowledge.flags.removeAll.title" : "knowledge.files.delete")}
      description={language.plural(
        props.flagged ? "knowledge.flags.removeAll.confirm" : "knowledge.files.delete.confirm",
        props.count,
        { count: props.count },
      )}
      confirmLabel={language.t("knowledge.files.delete")}
      cancelLabel={language.t("common.cancel")}
      tone="danger"
      onConfirm={props.onConfirm}
    />
  )
}

/** A document the import judged off-topic. Staying in the library is one click away. */
function FlaggedFileDialog(props: { name: string; reason: string; onKeep: () => void; onRemove: () => void }) {
  const dialog = useDialog()
  const language = useLanguage()

  return (
    <Dialog fit>
      <DialogHeader hideClose>
        <DialogTitleGroup
          title={language.t("knowledge.flags.dialog.title")}
          description={language.t("knowledge.flags.dialog.description")}
        />
      </DialogHeader>
      <DialogBody class="flex w-full min-w-0 flex-col gap-2 px-4">
        <div dir="auto" class="truncate text-[13px] leading-[var(--line-height-compact)]">
          {props.name}
        </div>
        <p dir="auto" class="text-[12px] leading-[var(--line-height-compact)] text-v2-text-text-muted">
          {props.reason || language.t("knowledge.flags.irrelevant")}
        </p>
      </DialogBody>
      <DialogFooter>
        <Button
          variant="neutral"
          autofocus
          onClick={() => {
            dialog.close()
            props.onKeep()
          }}
        >
          {language.t("knowledge.flags.keep")}
        </Button>
        <Button
          variant="danger"
          onClick={() => {
            dialog.close()
            props.onRemove()
          }}
        >
          {language.t("knowledge.flags.remove")}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}

type ImportStage = "scan" | "convert" | "dedupe" | "upload"

/** Shows the import pipeline: which step runs, the file being read and what has been kept so far. */
export function ImportPanel(props: { job: KnowledgeImportJob }) {
  const language = useLanguage()
  const stage = () => (props.job.stage === "done" ? "scan" : props.job.stage)
  const stageLabel = (id: ImportStage) => language.t(`knowledge.import.stage.${id}`)

  const share = () => {
    const total = props.job.total

    if (!total) return undefined

    return Math.min(1, props.job.processed / total)
  }

  return (
    <div class="flex min-h-0 flex-1 items-center justify-center px-6 py-8">
      <div class="knowledge-progress-card">
        <div class="flex items-center gap-2">
          <Loader class="size-4 shrink-0 text-v2-icon-icon-muted" />
          <span class="min-w-0 flex-1 truncate text-[13px] leading-[var(--line-height-compact)] font-medium">
            {stageLabel(stage())}
          </span>
          <Show when={share() !== undefined}>
            {(value) => (
              <span class="shrink-0 text-[12px] leading-[var(--line-height-compact)] text-v2-text-text-faint">
                {language.t("knowledge.import.progress", {
                  processed: props.job.processed,
                  total: props.job.total,
                })}
              </span>
            )}
          </Show>
        </div>

        <div class="knowledge-progress-track" data-indeterminate={share() === undefined ? "" : undefined}>
          <div
            class="knowledge-progress-fill"
            style={{ width: share() === undefined ? undefined : `${share()! * 100}%` }}
          />
        </div>

        <div class="flex h-5 min-w-0 items-center gap-2">
          <Show
            when={props.job.current}
            fallback={
              <span class="text-[12px] leading-[var(--line-height-compact)] text-v2-text-text-faint">
                {language.t("knowledge.import.stage.hint")}
              </span>
            }
          >
            {(name) => (
              <>
                <Icon name="file-document" size="small" class="shrink-0 text-v2-icon-icon-muted" />
                <span dir="auto" class="min-w-0 flex-1 truncate text-[12px] leading-[var(--line-height-compact)]">
                  {name()}
                </span>
              </>
            )}
          </Show>
        </div>

        <div class="flex flex-wrap items-center gap-1.5">
          <span class="knowledge-chip">
            {language.plural("knowledge.import.added", props.job.kept, { count: props.job.kept })}
          </span>
          <Show when={props.job.duplicates}>
            {(count) => (
              <span class="knowledge-chip">
                {language.plural("knowledge.import.duplicates", count(), { count: count() })}
              </span>
            )}
          </Show>
          <Show when={props.job.similar}>
            {(count) => (
              <span class="knowledge-chip">
                {language.plural("knowledge.import.similar", count(), { count: count() })}
              </span>
            )}
          </Show>
          <Show when={props.job.skipped}>
            {(count) => (
              <span class="knowledge-chip">
                {language.plural("knowledge.import.ignored", count(), { count: count() })}
              </span>
            )}
          </Show>
        </div>

        <p class="text-[12px] leading-[var(--line-height-compact)] text-v2-text-text-faint">
          {language.t("knowledge.import.hint")}
        </p>
      </div>
    </div>
  )
}
