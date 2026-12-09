import { Icon } from "@vulkara/ui/icon"
import { createMemo, For, Show } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import type { KnowledgeLibrary } from "../store"
import { libraryTone } from "./bits"
import { useWorkspace } from "./context"
import { fileChunks, formatWhen, libraryUpdatedAt, sourceLabel } from "./format"
import type { LibrarySort, MenuItem } from "./state"

const SORTS: ReadonlyArray<LibrarySort> = ["updated", "name", "count"]

/**
 * The shelf: every library is a bound volume standing on it. Opening one hands the id to the
 * workspace, which draws the whole book over the shelf as the shelf fades back.
 */
export function Shelf(props: { away: boolean }) {
  const ws = useWorkspace()
  const language = useLanguage()

  const libraries = () => ws.knowledge.libraries.libraries()
  const query = () => ws.ui.store.libraryQuery.trim().toLocaleLowerCase()

  const documents = (library: KnowledgeLibrary) => library.files.filter((file) => !file.deletedAt)

  const chunks = (library: KnowledgeLibrary) =>
    documents(library).reduce((total, file) => total + fileChunks(file), 0)

  const vectors = (library: KnowledgeLibrary) => library.index.embedded

  const totalDocuments = createMemo(() =>
    libraries().reduce((total, library) => total + documents(library).length, 0),
  )
  const totalChunks = createMemo(() => libraries().reduce((total, library) => total + chunks(library), 0))
  const totalVectors = createMemo(() => libraries().reduce((total, library) => total + vectors(library), 0))

  const rows = createMemo(() => {
    const needle = query()

    const list = libraries().filter(
      (library) =>
        !needle || `${library.name}\n${library.description ?? ""}`.toLocaleLowerCase().includes(needle),
    )

    if (ws.ui.store.librarySort === "name") {
      return [...list].sort((left, right) => left.name.localeCompare(right.name, "zh-Hans-CN"))
    }

    if (ws.ui.store.librarySort === "count") {
      return [...list].sort((left, right) => documents(right).length - documents(left).length)
    }

    return [...list].sort((left, right) => libraryUpdatedAt(right) - libraryUpdatedAt(left))
  })

  const ordinal = (index: number) => String(index + 1).padStart(2, "0")

  const cardMenu = (event: MouseEvent, library: KnowledgeLibrary) => {
    event.preventDefault()
    event.stopPropagation()

    if (!(event.currentTarget instanceof HTMLElement)) return

    const rect = event.currentTarget.getBoundingClientRect()

    const items: MenuItem[] = [
      {
        label: language.t("knowledge.workspace.menu.open"),
        icon: "library",
        onSelect: () => ws.openLibrary(library.id),
      },
      {
        label: language.t("knowledge.workspace.library.addFiles"),
        icon: "outline-square-arrow",
        onSelect: () => {
          // The import belongs to an open library, so the card hands over to its book and the picker
          // runs there, where the progress banner already lives.
          ws.openLibrary(library.id)
          void ws.knowledge.runImport()
        },
      },
      {
        label: language.t("knowledge.workspace.access.title"),
        icon: "outline-share",
        onSelect: () => ws.ui.openDialog({ type: "access", libraryID: library.id }),
      },
      {
        label: language.t("knowledge.workspace.menu.rename"),
        icon: "edit",
        onSelect: () => ws.ui.openDialog({ type: "rename-library", libraryID: library.id }),
      },
      {
        label: language.t("knowledge.workspace.menu.settings"),
        icon: "settings-gear",
        onSelect: () => ws.ui.openDialog({ type: "settings", libraryID: library.id }),
      },
      { separator: true },
      {
        label: language.t("knowledge.workspace.menu.deleteLibrary"),
        icon: "outline-trash",
        danger: true,
        onSelect: () => ws.ui.openDialog({ type: "delete-library", libraryID: library.id }),
      },
    ]

    ws.ui.openMenu({ x: rect.right, y: rect.bottom + 4, items })
  }

  const sortMenu = (event: MouseEvent) => {
    if (!(event.currentTarget instanceof HTMLElement)) return

    const rect = event.currentTarget.getBoundingClientRect()

    ws.ui.openMenu({
      x: rect.right - 168,
      y: rect.bottom + 4,
      items: SORTS.map((option) => ({
        label: language.t(`knowledge.workspace.libraries.sort.${option}`),
        checked: ws.ui.store.librarySort === option,
        onSelect: () => ws.ui.setStore("librarySort", option),
      })),
    })
  }

  return (
    <div class="kb-shelf" data-away={props.away ? "" : undefined} aria-hidden={props.away ? "true" : undefined}>
      <header class="kb-topbar">
        <div class="kb-crumb">
          <b>{language.t("knowledge.workspace.title")}</b>
          <span>{language.t("knowledge.workspace.shelf.crumb")}</span>
        </div>
        <div class="kb-topbar-actions">
          <label class="kb-line-search">
            <Icon name="magnifying-glass" />
            <input
              type="search"
              placeholder={language.t("knowledge.workspace.libraries.search")}
              aria-label={language.t("knowledge.workspace.libraries.search")}
              autocomplete="off"
              value={ws.ui.store.libraryQuery}
              onInput={(event) => ws.ui.setStore("libraryQuery", event.currentTarget.value)}
            />
          </label>
          <button class="kb-btn" type="button" onClick={() => ws.ui.openSearch()}>
            {language.t("knowledge.workspace.search.entry")}
          </button>
          <button class="kb-btn" data-solid type="button" onClick={() => ws.ui.openDialog({ type: "new-library" })}>
            <Icon name="plus" />
            {language.t("knowledge.new")}
          </button>
        </div>
      </header>

      <main class="kb-shelf-scroll" data-scrollable>
        <div class="kb-shelf-inner">
          <header class="kb-shelf-head">
            <div>
              <h1 class="kb-shelf-title">{language.t("knowledge.workspace.shelf.title")}</h1>
              <p class="kb-shelf-note">
                <span>
                  <b>{libraries().length}</b> {language.t("knowledge.workspace.shelf.libraries")}
                </span>
                <span class="kb-bar" aria-hidden="true" />
                <span>
                  <b>{totalDocuments()}</b> {language.t("knowledge.workspace.shelf.documents")}
                </span>
                <span class="kb-bar" aria-hidden="true" />
                <span>
                  <b>{totalChunks()}</b> {language.t("knowledge.workspace.shelf.chunks")}
                </span>
                <span class="kb-bar" aria-hidden="true" />
                <span>
                  <b>{totalVectors()}</b> {language.t("knowledge.workspace.shelf.vectors")}
                </span>
              </p>
            </div>
            <button class="kb-sort-line" type="button" onClick={sortMenu}>
              {language.t(`knowledge.workspace.libraries.sort.${ws.ui.store.librarySort}`)}
              <Icon name="outline-chevron-down" />
            </button>
          </header>

          <Show
            when={rows().length > 0}
            fallback={
              <div class="kb-shelf-empty">
                <h2>
                  {language.t(
                    query()
                      ? "knowledge.workspace.shelf.empty.filtered"
                      : "knowledge.workspace.libraries.empty.title",
                    { query: ws.ui.store.libraryQuery.trim() },
                  )}
                </h2>
                <p>
                  {language.t(
                    query()
                      ? "knowledge.workspace.shelf.empty.filteredHint"
                      : "knowledge.workspace.libraries.empty.hint",
                  )}
                </p>
                <Show
                  when={query()}
                  fallback={
                    <button class="kb-btn" data-solid type="button" onClick={() => ws.ui.openDialog({ type: "new-library" })}>
                      <Icon name="plus" />
                      {language.t("knowledge.new")}
                    </button>
                  }
                >
                  <button class="kb-btn" type="button" onClick={() => ws.ui.setStore("libraryQuery", "")}>
                    {language.t("knowledge.workspace.library.clearFilter")}
                  </button>
                </Show>
              </div>
            }
          >
            <div class="kb-grid">
              <For each={rows()}>
                {(library, index) => (
                  <article class="kb-card" data-tone={libraryTone(library.name)}>
                    <button
                      class="kb-card-open"
                      type="button"
                      aria-label={library.name}
                      onClick={() => ws.openLibrary(library.id)}
                      onContextMenu={(event) => cardMenu(event, library)}
                    >
                      <span class="kb-cover">
                        <span class="kb-cover-grain" aria-hidden="true" />
                        <span class="kb-cover-inner">
                          <span class="kb-cover-tag">
                            {library.sources[0]
                              ? language.t("knowledge.workspace.shelf.cover.tag", {
                                  ordinal: ordinal(index()),
                                  source: sourceLabel(library.sources[0]),
                                })
                              : ordinal(index())}
                          </span>
                          <span class="kb-cover-name">{library.name}</span>
                          <span class="kb-cover-rule" aria-hidden="true" />
                          <span class="kb-cover-count">
                            {language.plural("knowledge.files", documents(library).length, {
                              count: documents(library).length,
                            })}
                            {` · ${language.plural("knowledge.workspace.chunks", chunks(library), {
                              count: chunks(library),
                            })}`}
                          </span>
                        </span>
                      </span>
                      <span class="kb-card-meta">
                        <span class="kb-card-name">{library.name}</span>
                        <span class="kb-card-time">
                          {formatWhen(libraryUpdatedAt(library), language)}
                        </span>
                      </span>
                    </button>
                    <button
                      class="kb-card-dots"
                      type="button"
                      aria-label={language.t("knowledge.workspace.library.more")}
                      onClick={(event) => cardMenu(event, library)}
                    >
                      <Icon name="outline-dots" />
                    </button>
                  </article>
                )}
              </For>
            </div>
          </Show>

          <div class="kb-shelf-end">
            <span>
              {language.t("knowledge.workspace.shelf.order", {
                order: language.t(`knowledge.workspace.libraries.sort.${ws.ui.store.librarySort}`),
              })}
            </span>
          </div>
        </div>
      </main>
    </div>
  )
}
