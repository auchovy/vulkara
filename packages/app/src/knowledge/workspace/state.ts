import { createSignal } from "solid-js"
import { createStore } from "solid-js/store"
import type { IconName } from "./bits"

/** The three surfaces of the knowledge destination: the shelf, one open book, and full-text search. */
export type WorkspaceView = "libraries" | "library" | "search"

export type LibrarySort = "updated" | "name" | "count"

/** The contents page narrows the chapter list to one processing state at a time. */
export type StatusFilter = "all" | "ready" | "busy" | "flag"

export type MenuItem =
  | {
      label: string
      icon?: IconName
      danger?: boolean
      checked?: boolean
      onSelect: () => void
    }
  | { separator: true }

export type MenuState = { x: number; y: number; items: MenuItem[] }

export type ToastState = { id: number; message: string; actionLabel?: string; onAction?: () => void }

export type DialogState =
  | { type: "new-library" }
  | { type: "rename-library"; libraryID: string }
  | { type: "delete-library"; libraryID: string }
  | { type: "settings"; libraryID: string }
  | { type: "access"; libraryID: string }

type WorkspaceStore = {
  view: WorkspaceView
  libraryID: string | undefined
  docPath: string | undefined
  /** The table of contents' own find-in-book query. */
  query: string
  status: StatusFilter
  /** The imported source a chapter must come from; absent means every folder. */
  folder?: string
  /** 1-based page of the table of contents; the book clamps it against the filtered length. */
  filePage: number
  /** The shelf's title filter. */
  libraryQuery: string
  librarySort: LibrarySort
  searchQuery: string
  /** Bumped to refocus the search field when the shortcut reopens a visible search view. */
  searchFocused: number
}

/**
 * Where the user left the destination. The route unmounts whenever another destination opens, so
 * this state has to outlive it: coming back must land on the same book and chapter instead of the
 * shelf. It stays per window because each window renders its own document.
 */
const [store, setStore] = createStore<WorkspaceStore>({
  view: "libraries",
  libraryID: undefined,
  docPath: undefined,
  query: "",
  status: "all",
  folder: undefined,
  filePage: 1,
  libraryQuery: "",
  librarySort: "updated",
  searchQuery: "",
  searchFocused: 0,
})

/**
 * The workspace's own navigation and selection. Library content stays in the knowledge store, so
 * this state only holds what the user is looking at. Dialogs, menus and toasts stay per mount:
 * they belong to the screen that opened them.
 */
export function createWorkspaceState() {
  const [dialog, setDialog] = createSignal<DialogState>()
  const [menu, setMenu] = createSignal<MenuState>()
  const [toast, setToast] = createSignal<ToastState>()
  const [dragging, setDragging] = createSignal(false)

  const go = (view: WorkspaceView) => setStore("view", view)

  const openLibrary = (libraryID: string) => {
    setStore({
      libraryID,
      view: "library",
      query: "",
      status: "all",
      folder: undefined,
      filePage: 1,
      docPath: undefined,
    })
  }

  const closeLibrary = () => {
    setStore({ libraryID: undefined, docPath: undefined })
    go("libraries")
  }

  /** The open book's right page. */
  const openDoc = (libraryID: string, path: string) => {
    setStore({ libraryID, docPath: path })
  }

  const closeDoc = () => setStore("docPath", undefined)

  const clearFileFilters = () => setStore({ query: "", status: "all", folder: undefined, filePage: 1 })

  const openSearch = () => {
    go("search")
    setStore("searchFocused", store.searchFocused + 1)
  }

  return {
    store,
    setStore,
    dialog,
    openDialog: (next: DialogState) => setDialog(next),
    closeDialog: () => setDialog(),
    menu,
    openMenu: (next: MenuState) => setMenu(next),
    closeMenu: () => setMenu(),
    toast,
    notify: (message: string, actionLabel?: string, onAction?: () => void) =>
      setToast({ id: Date.now(), message, actionLabel, onAction }),
    dismissToast: () => setToast(),
    dragging,
    setDragging,
    go,
    openLibrary,
    closeLibrary,
    openDoc,
    closeDoc,
    clearFileFilters,
    openSearch,
  }
}

export type WorkspaceState = ReturnType<typeof createWorkspaceState>
