import { Icon } from "@vulkara/ui/icon"
import { Loader } from "@vulkara/ui/loader"
import { Select } from "@vulkara/ui/select"
import { Markdown } from "@vulkara/session-ui/markdown"
import { MarkdownProvider } from "@vulkara/session-ui/context/markdown"
import { useLanguage } from "@/runtime/i18n/language"
import { usePlatform } from "@/runtime/platform/platform"
import { createEffect, createMemo, createSignal, For, on, onMount, Show } from "solid-js"
import { knowledgeImports } from "../import-status"
import type { KnowledgeFile, KnowledgeLibrary } from "../store"
import { fileState, libraryTone, Pager, trapModalTab } from "./bits"
import { useWorkspace } from "./context"
import {
  fileChunks,
  fileFolder,
  fileName,
  fileStatus,
  fileType,
  fileUpdatedAt,
  fileVectors,
  formatBytes,
  statusLabelKey,
  typeLabelKey,
} from "./format"
import type { MenuItem, StatusFilter } from "./state"

const PAGE_SIZE = 20

const CLOSING_MS = 220

const STATUS_TABS: ReadonlyArray<StatusFilter> = ["all", "ready", "busy", "flag"]

/**
 * One library opened as a bound book: the contents sit on the left page, the chapter being read on
 * the right. The whole volume lands as one piece — no page turn — and fades back when it closes.
 */
export function Book() {
  const ws = useWorkspace()
  const language = useLanguage()
  const platform = usePlatform()

  const library = () => {
    const id = ws.ui.store.libraryID

    return id ? ws.knowledge.libraries.get(id) : undefined
  }

  /** Every readable document in the order the book presents it. */
  const own = createMemo(() =>
    (library()?.files ?? [])
      .filter((file) => !file.deletedAt)
      .sort((left, right) => fileUpdatedAt(right) - fileUpdatedAt(left)),
  )

  const folia = createMemo(() => new Map(own().map((file, index) => [file.path, index + 1])))

  const needle = () => ws.ui.store.query.trim().toLocaleLowerCase()

  const filtered = createMemo(() =>
    own()
      .filter((file) => ws.ui.store.status === "all" || fileState(fileStatus(file)) === ws.ui.store.status)
      .filter((file) => !ws.ui.store.folder || fileFolder(file) === ws.ui.store.folder)
      .filter((file) => !needle() || `${fileName(file)}\n${file.path}`.toLocaleLowerCase().includes(needle())),
  )

  const pageCount = createMemo(() => Math.max(1, Math.ceil(filtered().length / PAGE_SIZE)))
  const page = createMemo(() => Math.min(Math.max(1, ws.ui.store.filePage), pageCount()))
  const paged = createMemo(() => filtered().slice((page() - 1) * PAGE_SIZE, page() * PAGE_SIZE))

  const chunks = createMemo(() => own().reduce((total, file) => total + fileChunks(file), 0))
  /** The library's own vector total; the server reports it while the index builds. */
  const vectors = createMemo(() => library()?.index.embedded ?? 0)
  /** The server cuts and embeds in the background; the book says so instead of looking finished. */
  const indexing = () => library()?.index.status === "indexing"

  /**
   * Folders the library declares plus the ones its documents are filed into. A folder created before any
   * document lands in it only exists on the library, so reading the documents alone hid it.
   */
  const folderOptions = createMemo(() => {
    const folders = new Set<string>(library()?.folders ?? [])

    for (const file of own()) {
      const folder = fileFolder(file)

      if (folder) folders.add(folder)
    }

    return [...folders].sort((left, right) => left.localeCompare(right, "zh-Hans-CN"))
  })

  /** The select needs a value for "every folder", and an empty string reads as no selection at all. */
  const folderChoices = createMemo(() => [
    { value: "*", label: language.t("knowledge.workspace.library.allFiles") },
    ...folderOptions().map((folder) => ({ value: folder, label: folder })),
  ])

  /** A document whose text opens with its own name already shows that name in the page header. */
  const docText = () => {
    const text = ws.knowledge.previewText()
    const entry = docFile()
    const heading = text.match(/^\s*#\s+([^\n]*)\n+/)

    if (!heading || !entry) return text

    return heading[1].trim() === fileName(entry) ? text.slice(heading[0].length) : text
  }
  const counts = createMemo(() => {
    const result = { all: own().length, ready: 0, busy: 0, flag: 0 }

    for (const file of own()) {
      result[fileState(fileStatus(file))] += 1
    }

    return result
  })

  const docFile = createMemo(() => {
    const path = ws.ui.store.docPath

    return path ? own().find((file) => file.path === path) : undefined
  })

  const importing = () => {
    const id = ws.ui.store.libraryID

    return id ? knowledgeImports.get(id) : undefined
  }

  const stageLabel = () => {
    const job = importing()

    if (!job) return ""

    return language.t(`knowledge.import.stage.${job.stage === "done" ? "scan" : job.stage}`)
  }

  let book!: HTMLDivElement
  let spread!: HTMLDivElement
  const [phase, setPhase] = createSignal<"closed" | "open" | "closing">("closed")
  // The contents page is a working column, not half the volume: it opens at 30% and the reader can widen or narrow it.
  const [split, setSplit] = createSignal(30)

  const close = () => {
    if (phase() === "closing") return
    setPhase("closing")
    window.setTimeout(() => ws.ui.closeLibrary(), CLOSING_MS)
  }

  onMount(() => {
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        setPhase("open")
        book?.focus()
      }),
    )
  })

  /**
   * Escape closes the volume only while focus is in it. A menu, dialog or select popup portals
   * outside the reader, so the same key that dismisses them never closes the book as well.
   */
  const onEscape = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return
    if (ws.ui.dialog() || ws.ui.menu()) return
    // The folder select keeps focus on its trigger, so its own Escape reaches this handler after the popup closed.
    if (event.target instanceof Element && event.target.closest("[data-component='select-v2']")) return

    event.stopPropagation()
    close()
  }

  createEffect(
    on(
      () => ws.ui.store.libraryID,
      (id) => {
        if (!id) return
        const current = ws.knowledge.libraries.get(id)

        if (current && ws.knowledge.library()?.id !== current.id) ws.knowledge.openLibrary(current)
        void ws.data.refreshLibrary().catch(() => undefined)
      },
    ),
  )

  // A book opens on its first chapter, the way the shelf card promised a readable volume.
  createEffect(
    on(
      () => [ws.ui.store.libraryID, own().length] as const,
      () => {
        if (ws.ui.store.docPath) return
        const current = library()
        const first = own()[0]

        if (!current || !first) return
        void ws.knowledge.openFile(current, first)
        ws.ui.openDoc(current.id, first.path)
      },
    ),
  )

  createEffect(
    on(
      () => [ws.ui.store.query, ws.ui.store.status, ws.ui.store.folder] as const,
      () => ws.ui.setStore("filePage", 1),
      { defer: true },
    ),
  )

  const upload = async (paths?: ReadonlyArray<string>) => {
    await ws.knowledge.runImport(paths)
  }

  const retry = async (file: KnowledgeFile) => {
    ws.ui.notify(language.t("knowledge.workspace.toast.requeued", { name: fileName(file) }))
    await upload([file.source || file.path])
  }

  const exportDoc = async (target: KnowledgeLibrary, file: KnowledgeFile) => {
    const saved = await ws.data.exportText(target.id, file.path, fileName(file))

    if (!saved) ws.ui.notify(language.t("knowledge.workspace.toast.downloadFailed"))
  }

  const fileMenu = (event: MouseEvent, target: KnowledgeLibrary, file: KnowledgeFile) => {
    event.stopPropagation()

    if (!(event.currentTarget instanceof HTMLElement)) return

    const rect = event.currentTarget.getBoundingClientRect()

    const items: MenuItem[] = [
      {
        label: language.t("knowledge.workspace.menu.open"),
        icon: "file-document",
        onSelect: () => ws.openDocument(target.id, file.path),
      },
      {
        label: language.t("knowledge.workspace.doc.download"),
        icon: "outline-square-arrow",
        onSelect: () => void exportDoc(target, file),
      },
      {
        label: language.t("knowledge.workspace.menu.reprocess"),
        icon: "refresh",
        onSelect: () => void retry(file),
      },
      { separator: true },
      {
        label: language.t("knowledge.workspace.menu.removeDocument"),
        icon: "outline-trash",
        danger: true,
        onSelect: () => {
          const open = ws.ui.store.docPath === file.path

          ws.knowledge.confirmRemovePaths(target, [file.path], () => {
            if (open) ws.ui.closeDoc()
          })
        },
      },
    ]

    ws.ui.openMenu({ x: rect.right, y: rect.bottom + 4, items })
  }

  const drop = async (event: DragEvent) => {
    event.preventDefault()
    ws.ui.setDragging(false)

    const paths = [...(event.dataTransfer?.files ?? [])].flatMap((file) => {
      const path = platform.getPathForFile?.(file)

      return path ? [path] : []
    })

    if (!paths.length) return

    await upload(paths)
  }

  const filtersActive = () =>
    Boolean(ws.ui.store.query) || ws.ui.store.status !== "all" || Boolean(ws.ui.store.folder)

  const tabLabel = (status: StatusFilter) => {
    if (status === "ready") return language.t("knowledge.workspace.status.ready")
    if (status === "busy") return language.t("knowledge.workspace.library.status.active")
    if (status === "flag") return language.t("knowledge.workspace.status.failed")

    return language.t("knowledge.workspace.toc.all")
  }

  return (
    <Show when={library()} fallback={<div class="kb-reader" data-state="closed" />}>
      {(current) => (
        <div
          class="kb-reader"
          data-state={phase()}
          data-tone={libraryTone(current().name)}
          onKeyDown={onEscape}
          onDragOver={(event) => {
            if (!event.dataTransfer?.types.includes("Files")) return
            event.preventDefault()
            ws.ui.setDragging(true)
          }}
          onDragLeave={() => ws.ui.setDragging(false)}
          onDrop={(event) => void drop(event)}
        >
          <div class="kb-scrim" aria-hidden="true" onClick={close} />

          <div class="kb-reader-bar">
            <div class="kb-reader-bar-left">
              <button class="kb-back" type="button" onClick={close}>
                <Icon name="outline-arrow-left" />
                {language.t("knowledge.workspace.title")}
              </button>
              <span class="kb-reader-name">{current().name}</span>
            </div>
            <div class="kb-reader-bar-right">
              <button class="kb-pill" type="button" onClick={() => void upload()}>
                <Icon name="outline-square-arrow" />
                {language.t("knowledge.workspace.library.addFiles")}
              </button>
            </div>
          </div>

          <div
            class="kb-book"
            role="dialog"
            aria-modal="true"
            aria-label={current().name}
            tabindex="-1"
            ref={book}
            onKeyDown={(event) => trapModalTab(event, book)}
          >
            <div class="kb-spread" ref={spread} style={{ "--kb-split": `${split()}%` }}>

              <div
                class="kb-gutter"
                role="separator"
                aria-orientation="vertical"
                aria-label={language.t("knowledge.workspace.reader.contents")}
                aria-valuenow={Math.round(split())}
                aria-valuemin={20}
                aria-valuemax={46}
                tabindex="0"
                onPointerDown={(event) => {
                  event.preventDefault()
                  event.currentTarget.setPointerCapture(event.pointerId)
                  event.currentTarget.dataset.dragging = ""
                }}
                onPointerMove={(event) => {
                  if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
                  const rect = spread.getBoundingClientRect()
                  const ratio = ((event.clientX - rect.left) / rect.width) * 100

                  setSplit(Math.min(46, Math.max(20, ratio)))
                }}
                onPointerUp={(event) => {
                  event.currentTarget.releasePointerCapture(event.pointerId)
                  delete event.currentTarget.dataset.dragging
                }}
                onKeyDown={(event) => {
                  if (event.key === "ArrowLeft") setSplit((value) => Math.max(20, value - 2))
                  if (event.key === "ArrowRight") setSplit((value) => Math.min(46, value + 2))
                }}
              />

              <section class="kb-page kb-page-left" aria-label={language.t("knowledge.workspace.reader.contents")}>
                <div class="kb-page-head">
                  <span>{current().name}</span>
                  <span class="kb-folio">i</span>
                </div>

                <h2 class="kb-toc-title">{language.t("knowledge.workspace.reader.contents")}</h2>
                <p class="kb-toc-sub">
                  {language.plural("knowledge.files", own().length, { count: own().length })}
                  {` · ${language.plural("knowledge.workspace.chunks", chunks(), { count: chunks() })}`}
                  {` · ${language.plural("knowledge.workspace.vectors", vectors(), { count: vectors() })}`}
                </p>

                <Show when={indexing()}>
                  <p class="kb-toc-index">
                    <Loader class="kb-import-spin" />
                    {language.t("knowledge.workspace.indexing", {
                      embedded: vectors(),
                      chunks: library()?.index.chunks ?? 0,
                    })}
                  </p>
                </Show>

                <Show when={importing()}>
                  {(job) => (
                    <div class="kb-import" role="status">
                      <Loader class="kb-import-spin" />
                      <span class="kb-import-stage">{stageLabel()}</span>
                      <span class="kb-import-count">
                        {language.t("knowledge.import.progress", { processed: job().processed, total: job().total })}
                      </span>
                    </div>
                  )}
                </Show>

                <Show when={ws.knowledge.importError()}>
                  {(message) => (
                    <div class="kb-callout" role="alert">
                      <span>{language.t("knowledge.import.failed", { message: message() })}</span>
                      <button
                        type="button"
                        aria-label={language.t("knowledge.workspace.dialog.close")}
                        onClick={() => ws.knowledge.dismissImportError()}
                      >
                        <Icon name="outline-xmark" />
                      </button>
                    </div>
                  )}
                </Show>

                <label class="kb-line-search" data-toc>
                  <Icon name="magnifying-glass" />
                  <input
                    type="search"
                    placeholder={language.t("knowledge.workspace.library.search")}
                    aria-label={language.t("knowledge.workspace.library.search")}
                    autocomplete="off"
                    value={ws.ui.store.query}
                    onInput={(event) => ws.ui.setStore("query", event.currentTarget.value)}
                  />
                </label>

                <Show when={own().length > 0}>
                  <div class="kb-toc-filter" role="group" aria-label={language.t("knowledge.workspace.library.statusFilter")}>
                    <For each={STATUS_TABS}>
                      {(status) => (
                        <Show when={status === "all" || counts()[status] > 0}>
                          <button
                            type="button"
                            aria-pressed={ws.ui.store.status === status}
                            onClick={() => ws.ui.setStore("status", status)}
                          >
                            {tabLabel(status)}
                            <span class="kb-num">{counts()[status]}</span>
                          </button>
                        </Show>
                      )}
                    </For>
                  </div>
                </Show>

                <Show when={folderOptions().length > 0}>
                  <div class="kb-toc-folder">
                    <Select
                      options={folderChoices()}
                      current={folderChoices().find((choice) => choice.value === (ws.ui.store.folder ?? "*"))}
                      value={(choice) => choice.value}
                      label={(choice) => choice.label}
                      appearance="small"
                      surface="invisible"
                      placement="bottom-start"
                      onSelect={(choice) =>
                        ws.ui.setStore("folder", choice && choice.value !== "*" ? choice.value : undefined)
                      }
                    />
                  </div>
                </Show>

                <div class="kb-toc-list" data-scrollable>
                  <Show
                    when={paged().length > 0}
                    fallback={
                      <div class="kb-toc-empty">
                        <p>
                          {language.t(
                            own().length > 0 || filtersActive()
                              ? "knowledge.workspace.library.filtered.title"
                              : "knowledge.workspace.library.empty.title",
                          )}
                        </p>
                        <Show when={filtersActive()}>
                          <button class="kb-back" type="button" onClick={() => ws.ui.clearFileFilters()}>
                            {language.t("knowledge.workspace.library.clearFilter")}
                          </button>
                        </Show>
                      </div>
                    }
                  >
                    <For each={paged()}>
                      {(file) => (
                        <button
                          class="kb-toc-item"
                          type="button"
                          aria-current={ws.ui.store.docPath === file.path ? "true" : undefined}
                          onClick={() => ws.openDocument(current().id, file.path)}
                          onContextMenu={(event) => fileMenu(event, current(), file)}
                        >
                          <span class="kb-toc-no">
                            {String(folia().get(file.path) ?? 0).padStart(2, "0")}
                          </span>
                          <span class="kb-toc-name">{fileName(file)}</span>
                          <Show when={fileStatus(file) !== "ready"}>
                            <span
                              class="kb-toc-state"
                              data-state={fileState(fileStatus(file))}
                              title={language.t(statusLabelKey(fileStatus(file)))}
                            />
                          </Show>
                          <span class="kb-toc-leader" aria-hidden="true" />
                          <span class="kb-toc-page">{folia().get(file.path)}</span>
                        </button>
                      )}
                    </For>
                  </Show>
                </div>

                <div class="kb-toc-foot">
                  <span>
                    {language.t("knowledge.workspace.library.foot.range", {
                      from: filtered().length ? (page() - 1) * PAGE_SIZE + 1 : 0,
                      to: Math.min(page() * PAGE_SIZE, filtered().length),
                      total: filtered().length,
                    })}
                  </span>
                  <Pager page={page()} count={pageCount()} onPage={(next) => ws.ui.setStore("filePage", next)} />
                </div>
              </section>

              <section class="kb-page kb-page-right" aria-label={language.t("knowledge.workspace.reader.chapter")}>
                <div class="kb-page-head">
                  <span>{docFile() ? fileName(docFile()!) : current().name}</span>
                  <span class="kb-folio">{docFile() ? folia().get(docFile()!.path) : ""}</span>
                </div>

                <div class="kb-doc-body" data-scrollable>
                  <Show
                    when={docFile()}
                    fallback={
                      <div class="kb-title-page">
                        <p class="kb-doc-kicker">{current().name}</p>
                        <h2 class="kb-doc-title">{language.t("knowledge.workspace.reader.empty.title")}</h2>
                        <p class="kb-doc-meta">{language.t("knowledge.workspace.reader.empty.hint")}</p>
                      </div>
                    }
                  >
                    {(entry) => (
                      <article class="kb-doc">
                        <header class="kb-doc-head">
                          <div>
                            <p class="kb-doc-kicker">
                              {fileFolder(entry())
                                ? language.t("knowledge.workspace.doc.kicker.folder", {
                                    library: current().name,
                                    folder: fileFolder(entry()),
                                  })
                                : language.t("knowledge.workspace.doc.kicker", { library: current().name })}
                            </p>
                            <h2 class="kb-doc-title">{fileName(entry())}</h2>
                            <p class="kb-doc-meta">
                              <span>{language.t(typeLabelKey(fileType(entry())))}</span>
                              <span class="kb-bar" aria-hidden="true" />
                              <span>{formatBytes(entry().size)}</span>
                              <span class="kb-bar" aria-hidden="true" />
                              <span>
                                {language.plural("knowledge.workspace.chunks", fileChunks(entry()), {
                                  count: fileChunks(entry()),
                                })}
                              </span>
                              <span class="kb-bar" aria-hidden="true" />
                              <span>
                                {language.plural("knowledge.workspace.vectors", fileVectors(entry()), {
                                  count: fileVectors(entry()),
                                })}
                              </span>
                            </p>
                          </div>
                          <div class="kb-doc-tools">
                            <button
                              class="kb-icon-only"
                              type="button"
                              aria-label={language.t("knowledge.workspace.doc.reprocess")}
                              onClick={() => void retry(entry())}
                            >
                              <Icon name="refresh" />
                            </button>
                            <button
                              class="kb-icon-only"
                              type="button"
                              aria-label={language.t("knowledge.workspace.doc.download")}
                              onClick={() => void exportDoc(current(), entry())}
                            >
                              <Icon name="outline-square-arrow" />
                            </button>
                            <button
                              class="kb-icon-only"
                              type="button"
                              aria-label={language.t("knowledge.workspace.doc.more")}
                              onClick={(event) => fileMenu(event, current(), entry())}
                            >
                              <Icon name="outline-dots" />
                            </button>
                          </div>
                        </header>

                        <div class="kb-prose">
                          <Show
                            when={ws.knowledge.preview().status !== "loading"}
                            fallback={
                              <div class="kb-reading">
                                <Loader class="kb-import-spin" />
                                {language.t("knowledge.workspace.doc.loading")}
                              </div>
                            }
                          >
                            <Show
                              when={ws.knowledge.preview().status === "failed"}
                              fallback={
                                <MarkdownProvider>
                                  <Markdown text={docText()} cacheKey={entry().path} />
                                </MarkdownProvider>
                              }
                            >
                              <p class="kb-reading" data-failed>
                                {language.t("knowledge.workspace.doc.failed", {
                                  message: ws.knowledge.previewMessage(),
                                })}
                              </p>
                            </Show>
                          </Show>
                        </div>
                      </article>
                    )}
                  </Show>
                </div>

                <div class="kb-doc-foot">
                  <span>{current().name}</span>
                  <span class="kb-folio">{docFile() ? folia().get(docFile()!.path) : ""}</span>
                </div>
              </section>
            </div>
          </div>
        </div>
      )}
    </Show>
  )
}
