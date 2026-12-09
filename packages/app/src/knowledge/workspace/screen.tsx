import { Icon } from "@vulkara/ui/icon"
import { Loader } from "@vulkara/ui/loader"
import { createEffect, For, onCleanup, onMount, Show, type JSX } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { PagePanel } from "@/shell/page"
import { Book } from "./book"
import { useWorkspace } from "./context"
import { WorkspaceDialog } from "./dialogs"
import { SearchView } from "./search"
import { Shelf } from "./shelf"
import "./workspace.css"

const MENU_WIDTH = 208

const MENU_MAX_HEIGHT = 260

/**
 * The knowledge destination: a shelf of books, one book open over it, and a search desk.
 * The app's rail and titlebar stay outside this route; the shelf owns the whole surface.
 */
export function WorkspaceScreen() {
  const ws = useWorkspace()
  const language = useLanguage()

  onMount(() => {
    // The server owns the libraries, so the shelf reads them once when the destination opens. The
    // open book also survives a visit elsewhere, so a library deleted in the meantime closes here
    // instead of leaving the shelf hidden behind a reader with nothing in it.
    void ws.data.refreshLibrary().then(() => {
      const id = ws.ui.store.libraryID

      if (id && !ws.knowledge.libraries.get(id)) ws.ui.closeLibrary()
    })
  })

  onMount(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLocaleLowerCase() === "k") {
        event.preventDefault()
        ws.ui.openSearch()

        return
      }

      if (event.key !== "Escape") return

      if (ws.ui.dialog()) {
        ws.ui.closeDialog()

        return
      }

      if (ws.ui.menu()) {
        ws.ui.closeMenu()

        return
      }

      if (ws.ui.store.view === "search") ws.ui.go("libraries")
    }

    window.addEventListener("keydown", onKeyDown)
    onCleanup(() => window.removeEventListener("keydown", onKeyDown))
  })

  return (
    <PagePanel>
      <div class="kbw">
        <Show when={ws.knowledge.libraries.loaded()} fallback={<LoadingPage />}>
          <Show when={ws.ui.store.view !== "search"} fallback={<SearchView />}>
            <Shelf away={ws.ui.store.view === "library"} />
          </Show>

          <Show when={ws.ui.store.view === "library" && ws.ui.store.libraryID}>
            <Book />
          </Show>
        </Show>

        <WorkspaceDialog />
        <WorkspaceMenu />
        <WorkspaceToast />

        <Show when={ws.ui.dragging()}>
          <div class="kb-drop">
            <div class="kb-drop-card">
              <Icon name="outline-square-arrow" class="kb-drop-ico" />
              <strong>
                {ws.ui.store.libraryID
                  ? language.t("knowledge.workspace.drop.title")
                  : language.t("knowledge.workspace.drop.noLibrary")}
              </strong>
              <span>{language.t("knowledge.workspace.drop.hint")}</span>
            </div>
          </div>
        </Show>
      </div>
    </PagePanel>
  )
}

/**
 * The shelf and an open book are both read from the server, so the destination waits for that first
 * answer instead of painting an empty shelf and an empty book that fill in a moment later.
 */
function LoadingPage() {
  const language = useLanguage()

  return (
    <div class="kb-loading" role="status">
      <Loader class="kb-import-spin" />
      <span>{language.t("common.loading")}</span>
    </div>
  )
}

/** Menus are placed by pointer position, then clamped so they never leave the window. */
function WorkspaceMenu() {
  const ws = useWorkspace()

  const style = (): JSX.CSSProperties => {
    const menu = ws.ui.menu()

    if (!menu) return {}
    const left = Math.max(8, Math.min(menu.x, window.innerWidth - MENU_WIDTH - 8))
    const top = Math.max(8, Math.min(menu.y, window.innerHeight - MENU_MAX_HEIGHT))

    return { left: `${left}px`, top: `${top}px` }
  }

  return (
    <Show when={ws.ui.menu()}>
      {(menu) => (
        <MenuSurface style={style()}>
          <For each={menu().items}>
            {(item) =>
              "separator" in item ? (
                <div class="kb-menu-sep" aria-hidden="true" />
              ) : (
                <button
                  type="button"
                  role="menuitem"
                  data-danger={item.danger ? "true" : undefined}
                  onClick={() => {
                    ws.ui.closeMenu()
                    item.onSelect()
                  }}
                >
                  <Show when={item.icon}>{(icon) => <Icon name={icon()} class="kb-menu-ico" />}</Show>
                  <span>{item.label}</span>
                  <Show when={item.checked}>
                    <span class="kb-menu-check">
                      <Icon name="check" class="kb-menu-ico" />
                    </span>
                  </Show>
                </button>
              )
            }
          </For>
        </MenuSurface>
      )}
    </Show>
  )
}

function MenuSurface(props: { style: JSX.CSSProperties; children: JSX.Element }) {
  const ws = useWorkspace()

  onMount(() => {
    const close = () => ws.ui.closeMenu()

    // The opening click already finished, so the next pointer down anywhere else dismisses the menu.
    window.addEventListener("pointerdown", close)
    onCleanup(() => window.removeEventListener("pointerdown", close))
  })

  return (
    <div class="kb-menu" role="menu" style={props.style} onPointerDown={(event) => event.stopPropagation()}>
      {props.children}
    </div>
  )
}

function WorkspaceToast() {
  const ws = useWorkspace()
  const language = useLanguage()

  createEffect(() => {
    const toast = ws.ui.toast()

    if (!toast) return
    const timer = setTimeout(() => ws.ui.dismissToast(), 4000)

    onCleanup(() => clearTimeout(timer))
  })

  return (
    <Show when={ws.ui.toast()}>
      {(toast) => (
        <div class="kb-toast" role="status">
          <Icon name="check" class="kb-toast-ico" />
          <span>{toast().message}</span>
          <Show when={toast().actionLabel}>
            <button
              type="button"
              onClick={() => {
                toast().onAction?.()
                ws.ui.dismissToast()
              }}
            >
              {toast().actionLabel}
            </button>
          </Show>
          <button
            type="button"
            aria-label={language.t("knowledge.workspace.dialog.close")}
            onClick={() => ws.ui.dismissToast()}
          >
            <Icon name="close" class="kb-toast-ico" />
          </button>
        </div>
      )}
    </Show>
  )
}
