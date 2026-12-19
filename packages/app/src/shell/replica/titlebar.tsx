import { createEffect, createMemo, onCleanup, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { makeEventListener } from "@solid-primitives/event-listener"
import { Icon } from "@vulkara/ui/icon"
import { MainSurface, type MainSurfaceTitlebar } from "@vulkara/vkx/gui"
import { useLanguage } from "@/runtime/i18n/language"
import { useGlobal } from "@/runtime/server/runtime"
import { displayName } from "@vulkara/ui/project-avatar"
import { containsDirectory, getFilename } from "@vulkara/util/path"
import { workspaceSelectionDirectories } from "@/workspaces/paths"
import { useCommand } from "@/shell/commands/command"
import { goBackCommand, goForwardCommand } from "@/shell/titlebar/history-commands"
import { createTitlebarHistory } from "@/shell/titlebar/history-store"
import { useLayout } from "@/shell/state/layout"
import { usePlatform } from "@/runtime/platform/platform"
import { usePluginHost } from "@/runtime/plugin/host"
import { findMainSurface } from "@/runtime/plugin/main-surface"
import { SidebarToggle } from "@/shell/sidebar-toggle"
import { WindowsMenuBar } from "@/shell/titlebar/windows-menu"
import { ReplicaTitlebarActions } from "./titlebar-actions"
import { SessionViewTabs } from "./session-view-tabs"
import { WorkspaceBadge } from "./workspace-badge"

const BUTTON =
  "flex size-7 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-[var(--color-icon-secondary)] hover:bg-[var(--color-hover)] hover:text-[var(--color-icon-primary)] focus-visible:outline-none focus-visible:[box-shadow:inset_0_0_0_1px_var(--color-icon-secondary)] disabled:opacity-40 disabled:pointer-events-none"

/**
 * The window bar spans the whole window: its left segment is the navigation column's own head and shares the column's
 * width and surface, and its right segment heads the workspace. Collapsed, the left segment gives its width back and
 * the way to reopen the column moves into the workspace bar.
 */
export function ReplicaTitleBar(props: {
  sidebarOpen: boolean
  width: number
  empty?: boolean
  /** The home starfield is mounted behind the bar, so its workspace segment drops its fill and lets the canvas reach
   * the top edge. */
  starfield?: boolean
  /** A full-bleed plugin page owns the workspace's top edge, so the bar keeps only the navigation column's head. */
  workspace?: boolean
}) {
  const language = useLanguage()
  const layout = useLayout()
  const global = useGlobal()
  const command = useCommand()
  const history = createTitlebarHistory()
  const platform = usePlatform()
  const pluginHost = usePluginHost()

  // A plugin's page may paint the workspace segment in its own colors, so the bar and the page below read as one
  // surface. Leaving the page restores the app's chrome.
  const pluginTitlebar = createMemo(() => {
    const route = layout.route()

    if (route.type !== "plugin") return

    return findMainSurface(pluginHost.items(MainSurface), route.plugin, route.surface)?.value.titlebar?.()
  })

  // The Windows caption buttons are native, so they take the plugin bar's foreground outside CSS.
  createEffect(() => void platform.setTitlebarControls?.(pluginTitlebar()?.foreground))

  const back = history.back
  const forward = history.forward

  // Windows keeps the bar for the caption strip and the navigation column's controls; the conversation's actions
  // live in the workspace panel's head, so they are rendered there instead of here.
  const windows = () => platform.platform === "desktop" && platform.os === "windows"

  command.register(() => [
    {
      ...goBackCommand,
      title: language.t("common.goBack"),
      category: language.t("command.category.view"),
      onSelect: back,
    },
    {
      ...goForwardCommand,
      title: language.t("common.goForward"),
      category: language.t("command.category.view"),
      onSelect: forward,
    },
  ])

  /** The open conversation's title, the only thing the topbar says about where the window is. */
  const conversation = () => {
    const route = layout.route()

    if (route.type !== "session") return
    const session = global.serverCtx(route.server)?.data.session.get(route.sessionId)

    return session?.title
  }

  const macos = () => platform.platform === "desktop" && platform.os === "macos"

  /** The workspace and branch the open conversation runs in, named after the title the way Windows names them in
   *  its answer head. */
  const workspace = createMemo(() => {
    if (!macos()) return
    const route = layout.route()

    if (route.type !== "session") return
    const ctx = global.serverCtx(route.server)
    const session = ctx?.data.session.get(route.sessionId)

    if (!ctx || !session) return
    const directory = session.location.directory
    const project = ctx.projects.forSession(session)

    if (!project) return
    const root = workspaceSelectionDirectories(project, []).find((item) => containsDirectory(item, directory))

    return {
      workspace: root ? getFilename(root) : displayName(project),
      branch: ctx.data.location.vcs.info({ directory })?.branch.current,
    }
  })

  // The conversation's own screens sync its directory; the bar can mount ahead of them and asks once.
  createEffect(() => {
    const route = layout.route()

    if (route.type !== "session") return
    const ctx = global.serverCtx(route.server)
    const directory = ctx?.data.session.get(route.sessionId)?.location.directory

    if (!ctx || !directory) return
    void ctx.data.location.vcs.sync({ directory }).catch(() => undefined)
  })

  // The conversation title is edited in place, the way session rows and tab titles do it: double-click opens
  // the editor, Enter or an outside click saves, Escape restores.
  let titleElement!: HTMLSpanElement

  const [titleState, setTitleState] = createStore({ editing: false })

  createEffect(() => {
    if (!titleElement || titleState.editing) return

    titleElement.textContent = conversation() ?? ""
  })

  const beginRename = (event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()

    if (titleState.editing) return
    const current = conversation()

    if (!titleElement || !current) return
    titleElement.textContent = current
    setTitleState("editing", true)

    requestAnimationFrame(() => {
      titleElement.focus()
      const range = document.createRange()
      range.selectNodeContents(titleElement)
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
    })
  }

  const commitRename = async (save: boolean) => {
    if (!titleState.editing) return

    const original = conversation() ?? ""
    const next = (titleElement.textContent ?? "").trim()
    setTitleState("editing", false)
    titleElement.textContent = original

    if (!save || !next || next === original) return

    const route = layout.route()

    if (route.type !== "session") return
    const ctx = global.serverCtx(route.server)
    const session = ctx?.data.session.get(route.sessionId)

    if (!ctx || !session) return

    await ctx.sdk.api.session
      .update({ sessionID: session.id, title: next })
      .then(() => {
        ctx.data.session.remember({ ...session, title: next })
        // A rename advances time.updated server-side, so re-read the canonical record.
        ctx.data.session.invalidate(session.id)
        void ctx.data.session.sync(session.id).catch(() => undefined)
      })
      .catch(() => undefined)
  }

  createEffect(() => {
    if (!titleState.editing) return

    const cleanup = makeEventListener(
      document,
      "pointerdown",
      (event) => {
        const target = event.target

        if (!(target instanceof Node)) return

        if (titleElement.contains(target)) return

        // A pointer that lands before the editor took focus belongs to whatever is still closing, not to
        // an outside click on the editor.
        if (document.activeElement !== titleElement) return

        void commitRename(true)
      },
      { capture: true },
    )

    onCleanup(cleanup)
  })

  return (
    <header data-slot="replica-titlebar" data-ui="content-topbar" data-shell-empty={props.empty ? "" : undefined}>
      {/* The navigation column's own head. It carries the column's width and surface so the window bar and the
          column below read as one piece of chrome, and the collapse control sits at its trailing edge. */}
      <div
        data-slot="replica-titlebar-side"
        data-ui="titlebar-side"
        data-collapsed={props.sidebarOpen ? undefined : ""}
        inert={!props.sidebarOpen}
        style={{ "flex-basis": props.sidebarOpen ? `${props.width}px` : "0px" }}
      >
        {/* Stays mounted and is carried off-frame by its own narrowing and clip. Unmounting dropped the controls on
            the first frame of a close while the column beside them still had 220ms of travel, so the bar finished
            first. The segment is inert once collapsed, so clipped controls take no focus and no clicks. */}
        <SidebarToggle />
        <WindowsMenuBar empty={props.empty} />
      </div>

      <Show when={props.workspace ?? true}>
        <div
          data-slot="replica-titlebar-main"
          data-ui="titlebar-main"
          data-shell-empty={props.empty ? "" : undefined}
          class="relative"
          style={{ ...titlebarColors(pluginTitlebar()), "background-color": props.starfield ? "transparent" : undefined }}
        >
          {/* Collapsed, the column's head is gone, so the workspace bar offers the way back in and the menu bar that
              otherwise sits beside it. It keeps its own track rather than a `Show`: the group is inserted or removed
              while the column is still moving, and the insert alone pushed the title by one control's width. The track
              goes 0fr → 1fr on the column's own timing, so the title travels with the column instead of jumping ahead
              of it. The navigation controls follow, and the views strip below starts on their edge. */}
          <div data-slot="replica-titlebar-leading">
            <div
              data-slot="replica-titlebar-collapsed-slot"
              data-shown={props.sidebarOpen ? undefined : ""}
              inert={props.sidebarOpen}
            >
              <div data-slot="replica-titlebar-collapsed" class="flex shrink-0 items-center gap-3">
                <SidebarToggle />
                {/* The docked segment above stays mounted and owns the accelerator listener in both states. */}
                <WindowsMenuBar keys={false} empty={props.empty} />
              </div>
            </div>

            <div
              data-slot="replica-titlebar-nav"
              data-ui="titlebar-nav"
              data-session-only
              data-shell-empty={props.empty ? "" : undefined}
              class="flex shrink-0 items-center gap-0.5"
            >
              <button
                type="button"
                data-replica-control
                class={BUTTON}
                aria-label={language.t("replica.titlebar.back")}
                disabled={!history.canBack()}
                onClick={back}
              >
                <Icon name="outline-arrow-left" size="small" />
              </button>
              <button
                type="button"
                data-replica-control
                class={BUTTON}
                aria-label={language.t("replica.titlebar.forward")}
                disabled={!history.canForward()}
                onClick={forward}
              >
                <Icon name="outline-arrow-right" size="small" />
              </button>
            </div>
          </div>

          {/* The workspace's head: the title band, with the window's actions at its trailing edge. */}
          <div data-slot="replica-titlebar-head">
            <div data-slot="replica-titlebar-title">
              <span
                data-session-only
                data-shell-empty={props.empty ? "" : undefined}
                class="flex min-w-0 flex-1 items-center gap-2.5"
              >
                <span
                  ref={titleElement}
                  class="min-w-0 truncate text-[14px] leading-5 font-medium text-[var(--color-text-main)] outline-none"
                  classList={{ "cursor-text select-text": titleState.editing }}
                  contenteditable={titleState.editing ? "plaintext-only" : undefined}
                  data-ui="titlebar-title"
                  dir="auto"
                  onDblClick={beginRename}
                  onKeyDown={(event) => {
                    if (!titleState.editing) return
                    event.stopPropagation()

                    if (event.key === "Enter") {
                      event.preventDefault()
                      void commitRename(true)

                      return
                    }

                    if (event.key !== "Escape") return
                    event.preventDefault()
                    void commitRename(false)
                  }}
                  onBlur={() => {
                    // Losing the window is not the user leaving the editor; keep it open so the rename survives.
                    if (!document.hasFocus()) return
                    void commitRename(true)
                  }}
                />
                <Show when={workspace()}>
                  {(item) => <WorkspaceBadge workspace={item().workspace} branch={item().branch} />}
                </Show>
              </span>

              {/* Windows gives the three window buttons the caption row, so the conversation's controls head the panel
                  instead: the bar keeps only the menu, centred on the same 40px band as the buttons. */}
              <Show when={!windows()}>
                <div class="ms-auto flex shrink-0 items-center gap-2">
                  <ReplicaTitlebarActions placement="workspace" fps={!props.empty} empty={props.empty} />
                </div>
              </Show>
            </div>
          </div>

          {/* The answer page's views: the bar's own second row, starting at the leading controls' edge so the strip
              hangs off the same line they do. Windows gives that row to the panel's head instead. */}
          <Show when={!windows()}>
            <SessionViewTabs />
          </Show>

          {/* Closes the workspace's head off against the page below. The navigation column and the side panel keep
              their own continuous surfaces, so the rule stops at this segment's edges instead of running across the
              window. A new chat keeps the bar as a transparent strip, so it draws no rule there. */}
          <Show when={!props.empty}>
            <div
              aria-hidden="true"
              data-slot="replica-titlebar-rule"
              class="pointer-events-none absolute inset-x-0 bottom-0 h-[0.5px] bg-[var(--color-divider)]"
            />
          </Show>
        </div>

        {/* The side panel's own head. The session side region writes its width, and the panel itself rises over this
            segment, so the three columns each read as one column of chrome: navigation, workspace, and the panel. */}
        <div data-slot="replica-titlebar-panel" aria-hidden="true" />
      </Show>
    </header>
  )
}

/**
 * The chrome tokens a plugin page's colors replace on the workspace segment. The segment's own background comes from
 * `background`; the rest fade the given foreground so the title, icons, hover states and dividers stay legible on it.
 */
function titlebarColors(tint: MainSurfaceTitlebar | undefined) {
  if (!tint) return

  const faded = (percent: number) => `color-mix(in srgb, ${tint.foreground} ${percent}%, transparent)`

  return {
    "--color-main": tint.background,
    "--color-text-main": tint.foreground,
    "--color-text-primary": tint.foreground,
    "--color-text-secondary": faded(70),
    "--color-text-tertiary": faded(56),
    "--color-icon-primary": tint.foreground,
    "--color-icon-secondary": faded(64),
    "--color-hover": faded(9),
    "--color-selected": faded(14),
    "--color-border": faded(18),
    "--color-divider": faded(12),
  }
}
