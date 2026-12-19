import {
  createEffect,
  createMemo,
  createSignal,
  lazy,
  onCleanup,
  onMount,
  Show,
  Suspense,
  untrack,
  type JSX,
  type ParentProps,
} from "solid-js"
import { createMediaQuery } from "@solid-primitives/media"
import { useDialog } from "@vulkara/ui/context/dialog"
import { ToastRegion } from "@/shell/notifications/toast"
import { UploadToastHost } from "@/composer/attachments/uploads"
import { useSettings } from "@/settings/model"
import { preloadSettings } from "@/settings/preload"
import { PluginServerCover } from "@/runtime/plugin/server-shell"
import { usePluginHost } from "@/runtime/plugin/host"
import { findMainSurface } from "@/runtime/plugin/main-surface"
import { MainSurface } from "@vulkara/vkx/gui"
import { PluginSlot } from "@/runtime/plugin/render"
import { COMMAND_SEARCH_ID, useCommand } from "@/shell/commands/command"
import { useLanguage } from "@/runtime/i18n/language"
import { usePlatform } from "@/runtime/platform/platform"
import { useGlobal } from "@/runtime/server/runtime"
import { ServerConnection } from "@/runtime/server/registry"
import { useTabs, type DraftTab } from "@/shell/tabs/tabs"
import { SessionStage } from "@/shell/session-stage"
import { useCurrentRoute, useLayout } from "@/shell/state/layout"
import { Navigate, useLocation, useNavigate } from "@solidjs/router"
import { ResizeHandle } from "@vulkara/ui/resize-handle"
import { DestinationToggle } from "@/shell/titlebar/destination-toggle"
import { createSessionInbox } from "@/shell/titlebar/inbox-model"
import { ExploreInstalledProvider } from "@/explore/installed"
import { InboxProvider } from "@/inbox/context"
import { KnowledgeProvider } from "@/knowledge/context"
import { ScheduledProvider } from "@/scheduled/context"
import { ReplicaSidebar } from "./replica/sidebar"
import { ReplicaTitleBar } from "./replica/titlebar"
import { HomeStarfield } from "@/new-session/home-starfield"
import "./replica/replica.css"

const DraftPage = lazy(() => import("@/new-session/route").then((module) => ({ default: module.DraftPage })))

export const sidebarToggleCommand = { id: "sidebar.toggle", keybind: "mod+shift+b" }

/** The native View menu's FPS checkbox sends this to flip the same layout flag the titlebar meter reads. */
export const perfMonitorToggleCommand = { id: "perfMonitor.toggle" }

/**
 * The replica frame is two full-height columns: the navigation sidebar on the left and the content on the right,
 * separated by a hairline instead of a card edge. Pages keep their routes and data; the empty home route shows the
 * new-conversation welcome.
 */
export default function Layout(props: ParentProps) {
  return (
    <InboxProvider>
      <ScheduledProvider>
        <KnowledgeProvider>
          <ExploreInstalledProvider>
            <ReplicaLayer {...props} />
          </ExploreInstalledProvider>
        </KnowledgeProvider>
      </ScheduledProvider>
    </InboxProvider>
  )
}

/**
 * 首页与 `/new-session` 共用的新会话页。
 *
 * 首页展示的本来就是最近一份草稿，点“新会话”只是把地址切到 `/new-session?draftId=…` 指向同一份草稿。过去两个路由分支
 * 各自挂载一份 `DraftPage`，这一步会把 provider、composer 和编辑器整套卸载再重建。和会话阶段一样，草稿页放在外壳里、
 * 不随路由切换重建：路由只决定显示哪份草稿，不决定页面是否存在。
 */
function DraftStage() {
  const route = useCurrentRoute()
  const tabs = useTabs()
  const global = useGlobal()

  const draft = createMemo(() => {
    const current = route()

    if (current.type === "draft") {
      return tabs.store.find((tab): tab is DraftTab => tab.type === "draft" && tab.draftID === current.draftID)
    }

    return tabs.store.findLast((tab): tab is DraftTab => tab.type === "draft")
  })

  // 首页打开最近一份草稿；没有就新建一份。
  createEffect(() => {
    if (route().type !== "home" || !tabs.ready() || draft()) return

    const conn = global.servers.list()[0]

    if (!conn) return

    const ctx = global.serverCtx(ServerConnection.key(conn))

    if (!ctx) return

    const directory = ctx.projects.last()?.worktree ?? ctx.projects.list()[0]?.worktree

    if (!directory) return

    void tabs.newDraft({ server: ServerConnection.key(conn), directory }, undefined, undefined, { navigate: false })
  })

  // 草稿已经离开标签页、但仍在一次未提交的提升里时，不能回首页，否则会和会话路由争抢同一次跳转。
  const missing = () => {
    const current = route()

    return current.type === "draft" && tabs.ready() && !tabs.promotionHoldsDraft(current.draftID) && <Navigate href="/" />
  }

  return (
    <Show when={draft()} fallback={missing()}>
      {(value) => (
        <Suspense>
          <DraftPage draft={value()} />
        </Suspense>
      )}
    </Show>
  )
}

function ReplicaLayer(props: ParentProps) {
  const preferences = useSettings()
  const command = useCommand()
  const language = useLanguage()
  const platform = usePlatform()
  const dialog = useDialog()
  const layout = useLayout()
  const host = usePluginHost()
  const navigate = useNavigate()
  const location = useLocation()
  /**
   * The routed page, resolved once per URL.
   *
   * `props.children` is a getter: every read re-runs the route's JSX and hands back new nodes. `Suspense`
   * reads that getter inside its own effect, so any signal the route touches — including a plugin pushing
   * its own state while opening another conversation — made the boundary drop the current page, wait, and
   * mount the new one: a visible blank frame on every switch. Resolving the nodes once and handing `Suspense`
   * a plain reference keeps the page it already has, and the URL key still rebuilds it on real navigation.
   */
  let pageCache: { key: string; node: JSX.Element } | undefined

  const page = createMemo(() => {
    const key = `${location.pathname}${location.search}${location.hash}`

    if (pageCache?.key === key) return pageCache.node

    const content = untrack(() => props.children)
    const node = <Suspense>{content}</Suspense>
    pageCache = { key, node }

    return node
  })
  /**
   * A plugin page keeps its own state in the plugin, so the router may unmount it like any other destination and
   * rebuild it on the way back. Caching the routed node here instead kept the DOM but not its owner: after one
   * navigation the visible page was inert, and its controls — the back button included — stopped responding.
   */

  const mobile = createMediaQuery("(max-width: 767px)")
  const sessionInbox = createSessionInbox()

  const pendingInbox = () =>
    sessionInbox
      .entries()
      .filter((entry) => entry.status === "approval" || entry.status === "input" || entry.status === "failed").length

  // The v6 column is 300px until dragging pins an explicit width, so the resize handle starts from the width
  // the sidebar is really laid out at instead of snapping to another value on the first move.
  // The window paints an opaque surface everywhere: a window-level system material made the compositor blur the
  // whole frame on every frame, and the chrome reads the same without it. `translucent` stays in the stylesheet as
  // the previous design, but no platform selects it.
  createEffect(() => {
    document.documentElement.dataset.replicaWindow = "opaque"

    // The frame height differs per OS, so the stylesheet sizes the window bar from the platform, not the viewport.
    if (platform.platform === "desktop" && platform.os) document.documentElement.dataset.os = platform.os
  })

  // The traffic lights sit in the window bar's left segment. That segment starts at the window's top edge and is a
  // fixed 44px tall, so the buttons' centre is always 22px down and needs no DOM measurement.
  const mac = () => platform.platform === "desktop" && platform.os === "macos"

  createEffect(() => {
    if (!mac()) return

    const scale = platform.webviewZoom?.() ?? 1

    void platform.setTrafficLightsPosition?.({ x: 14, y: Math.round(22 * scale - 7) })
  })

  // Hand the buttons back at the window's default position when the shell unmounts.
  onCleanup(() => {
    if (!mac()) return
    void platform.setTrafficLightsPosition?.({ x: 14, y: 14 })
  })

  // Settings arrives as one lazy route chunk. Warm it once the shell has settled, so a menu or a keybind opens it
  // without the chunk's first download, while startup keeps the network and the main thread to itself.
  // The home welcome and `/new-session` share one more lazy chunk. Warm that one just after the first frame: the window
  // bar paints before the route resolves, so without it the first new conversation shows the coloured bar and then
  // waits for the download, while every later one opens immediately.
  onMount(() => {
    const draft = setTimeout(() => void import("@/new-session/route"), 200)
    const settings = setTimeout(preloadSettings, 1500)
    onCleanup(() => {
      clearTimeout(draft)
      clearTimeout(settings)
    })
  })

  const sidebarWidth = () => preferences.appearance.sidebarWidth()
  const [resizing, setResizing] = createSignal(false)
  // The handle clamps while dragging; clamp again so an edited store cannot push the column out of range.
  const sidebarSize = () => Math.min(Math.max(sidebarWidth(), 220), 480)

  let root: HTMLDivElement | undefined
  let draggingWidth: number | undefined
  let frame = 0

  // Dragging writes the slot's own flex-basis, coalesced to one write per frame. The root variable is left alone:
  // changing an inherited custom property invalidates the whole tree's style, which is the cost this avoids.
  const writeSidebarWidth = (width: number) => {
    const next = Math.round(width / 2) * 2

    if (next === draggingWidth) return
    draggingWidth = next

    if (frame) return

    frame = requestAnimationFrame(() => {
      frame = 0

      if (draggingWidth === undefined) return

      const slot = root?.querySelector<HTMLElement>('[data-slot="replica-sidebar-slot"]')

      if (slot) slot.style.flexBasis = showSidebar() ? `${draggingWidth}px` : "0px"

      // The window bar's left segment shares the column's width, so it follows the same frame write.
      const bar = root?.querySelector<HTMLElement>('[data-slot="replica-titlebar-side"]')

      if (bar) bar.style.flexBasis = draggingWidth ? `${draggingWidth}px` : "0px"
    })
  }

  const commitSidebarWidth = () => {
    if (frame) {
      cancelAnimationFrame(frame)
      frame = 0
    }

    const width = draggingWidth
    draggingWidth = undefined

    // Commit the width. The slot's own style now carries it, so the store write is the only hand-off needed: removing
    // the inline value here would drop the column back to the stylesheet's default for a frame.
    if (width !== undefined) preferences.appearance.setSidebarWidth(width)
  }

  // Every column follows the pointer live: the sidebar slot and the main column are flex items, so both reflow each
  // frame of the drag and land where the pointer leaves them. No extra variable is written for the topbar, which now
  // lives inside the content column and follows it for free.
  const onDraggingChange = (value: boolean) => {
    setResizing(value)

    if (!value) commitSidebarWidth()
  }

  onCleanup(() => {
    if (frame) cancelAnimationFrame(frame)
  })

  const sidebarOpen = () => preferences.appearance.sidebarOpen()
  const toggleSidebar = () => preferences.appearance.setSidebarOpen(!sidebarOpen())

  // A plugin page that asks for immersive mode owns the whole window while it is open. The user's own sidebar
  // preference is untouched, so the column returns as they leave the page.
  const immersive = () => {
    const route = layout.route()

    if (route.type !== "plugin") return false

    return findMainSurface(host.items(MainSurface), route.plugin, route.surface)?.value.immersive === true
  }

  // Settings ships its own category column and search, so the navigation sidebar would duplicate it.
  const showSidebar = () => !mobile() && sidebarOpen() && layout.route().type !== "settings" && !immersive()
  const welcome = () => layout.route().type === "home"
  // A new chat keeps the window bar as a draggable strip only: no history controls, title or usage readout above the
  // welcome, so the empty state starts at the brand mark instead of under a toolbar.
  const empty = () => welcome() || layout.route().type === "draft"
  // The starfield only takes over the window once every sidebar is out of the way; with a column open the welcome
  // keeps its ordinary surfaces.
  const starfield = () => empty() && !showSidebar()
  const settingsOpen = () => layout.route().type === "settings"
  // A plugin page can take the window's top edge on the workspace side. The navigation column's head stays, so the
  // window is still draggable from it and the traffic lights keep their room. An immersive page takes that edge too:
  // it owns the whole window, so the workspace's own top bar has nowhere left to sit.

  const workspaceFullBleed = () => {
    if (immersive()) return true

    const route = layout.route()

    if (route.type !== "plugin") return false

    return findMainSurface(host.items(MainSurface), route.plugin, route.surface)?.value.fullBleed === true
  }

  command.register("sidebar", () => [
    {
      ...sidebarToggleCommand,
      title: language.t("command.sidebar.toggle"),
      category: language.t("command.category.view"),
      onSelect: toggleSidebar,
    },
  ])

  // A native menu cannot read the store, so a checked View row only happens by sending every change back.
  createEffect(() => void platform.setDesktopMenuToggle?.("perfMonitor", layout.perfMonitor.enabled()))

  command.register("perf-monitor", () => [
    {
      ...perfMonitorToggleCommand,
      title: language.t("desktop.menu.perfMonitor"),
      hidden: true,
      onSelect: () => layout.perfMonitor.setEnabled(!layout.perfMonitor.enabled()),
    },
  ])

  const destinations = [
    { id: "destination.home", path: "/", titleKey: "home.title", keybind: "mod+1" },
    { id: "destination.inbox", path: "/inbox", titleKey: "inbox.title", keybind: "mod+2" },
    { id: "destination.knowledge", path: "/knowledge", titleKey: "knowledge.title", keybind: "mod+3" },
    { id: "destination.scheduled", path: "/scheduled", titleKey: "scheduled.title", keybind: "mod+4" },
  ] as const

  command.register("destinations", () =>
    destinations.map((item) => ({
      id: item.id,
      title: language.t(item.titleKey),
      category: language.t("command.category.view"),
      keybind: item.keybind,
      onSelect: () => navigate(item.path),
    })),
  )

  command.register("palette", () => [
    {
      id: "command.palette",
      title: language.t("command.palette"),
      hidden: true,
      onSelect: async () => {
        const { Spotlight } = await import("@/shell/commands/spotlight")
        void dialog.show(() => <Spotlight />)
      },
    },
  ])
  command.register("commands", () => [
    {
      id: COMMAND_SEARCH_ID,
      title: language.t("command.commands.search"),
      category: language.t("command.category.view"),
      onSelect: async () => {
        const { DialogCommandSearch } = await import("@/shell/commands/command-search")
        void dialog.show(() => <DialogCommandSearch />)
      },
    },
  ])

  return (
    <div
      ref={root}
      data-replica
      class="relative flex min-h-0 min-w-0 flex-1 select-none flex-col [&_input]:select-text [&_textarea]:select-text [&_[contenteditable]]:select-text"
      data-resizing={resizing() ? "" : undefined}
      data-fullbleed={workspaceFullBleed() ? "" : undefined}
      /* Only a full-bleed page's bar needs the shell to tell it the column is gone, to reserve the traffic lights' room.
         Announcing it on every route made Blink run the invalidation set of every `[data-sidebar-collapsed]` rule in
         the app across this whole subtree on each toggle. */
      data-sidebar-collapsed={workspaceFullBleed() && !showSidebar() ? "" : undefined}
      style={{
        /* Every desktop window fills the workspace to the window edges and keeps only a rounded top-left corner, the
           way the reference apps do. The values live on the shell root so the sidebar hairline and the workspace share
           one origin. Web squares off instead: it has no window frame to align against. */
        "--shell-inline-inset": "0px",
        "--shell-top-inset": "0px",
        "--shell-bottom-inset": "0px",
        "--shell-panel-radius": "0px",
        /* While the starfield is mounted the empty page's panels drop their fill and the shell holds the surface
           colour underneath them, so the canvas never shows the frame through its fade-in. Kept inline rather than in
           a root-attribute rule: toggling one re-resolved the whole window's style. */
        "background-color": starfield() ? "var(--color-main)" : undefined,
      }}
    >
      {/* DEBUG guide (kept for future alignment checks): a line through the traffic lights' centre. The lights are
          native and sit at y = 16 * zoom - 7 (14pt tall), which puts their centre at CSS 16px. Uncomment to show it.
      <Show when={mac()}>
        <div
          data-slot="traffic-light-guide"
          aria-hidden="true"
          class="pointer-events-none absolute inset-x-0 z-[999] h-px bg-[#ff2d92]"
          style={{ top: "16px" }}
        />
      </Show>
      */}

      {/* The home field spans the window's top edge once the sidebar is collapsed, so the titlebar and the page
          below sit on one backdrop. */}
      <Show when={starfield()}>
        <HomeStarfield />
      </Show>

      {/* Settings is a full-workspace surface: it draws its own page heading, so the window bar would only push
          it down and repeat the title one row above it. */}
      <Show when={!settingsOpen()}>
        <ReplicaTitleBar
          sidebarOpen={showSidebar()}
          width={showSidebar() ? sidebarSize() : 0}
          empty={empty()}
          starfield={starfield()}
          workspace={!workspaceFullBleed()}
        />
      </Show>

      <div data-slot="replica-shell" style={{ "background-color": starfield() ? "transparent" : undefined }}>
        <div
          data-slot="replica-sidebar-slot"
          data-collapsed={showSidebar() ? undefined : ""}
          class="relative flex min-h-0 min-w-0"
          /* The width stays on the slot itself. An inherited custom property on the shell root invalidated the style of
             every element in the window on each toggle, so a collapse or expand restyled the whole transcript. */
          style={{ "flex-basis": showSidebar() ? `${sidebarSize()}px` : "0px" }}
        >
          <ReplicaSidebar />
          {/* Stays mounted: inserting it with the column flipped the sidebar's `:last-child` state, which Blink turned
              into a subtree invalidation over every row. The collapsed slot clips it. */}
          <ResizeHandle
            direction="horizontal"
            edge="end"
            size={sidebarSize()}
            min={220}
            max={480}
            onResize={writeSidebarWidth}
            onDraggingChange={onDraggingChange}
          />
        </div>

        <main
          data-slot="replica-main"
          data-ui="main-workspace"
          data-shell-empty={empty() ? "" : undefined}
          class="relative flex min-h-0 min-w-0 flex-col"
          style={{ "background-color": starfield() ? "transparent" : undefined }}
        >
          {/* The one workspace surface: every route mounts inside this container instead of each screen painting its
              own sheet, so the fill and the corner belong to the workspace rather than to a session, a module or a
              plugin. It clips, so nothing inside reaches the caption strip above it. */}
          <div
            data-slot="workspace-sheet"
            class="relative flex min-h-0 min-w-0 flex-1 flex-col"
            style={{ "background-color": starfield() ? "transparent" : undefined }}
          >
            {/* Session screens are painted by the stage, outside the routed page, so switching conversations
                hides a layer instead of rebuilding the transcript. It is always mounted: a layer has to outlive
                a visit to Home or Settings, or coming back would rebuild the session it was meant to keep. */}
            <SessionStage />

            <Show when={empty()}>
              <PluginServerCover>
                <div class="flex min-h-0 min-w-0 flex-1 flex-col">
                  <DraftStage />
                </div>
              </PluginServerCover>
            </Show>

            <Show when={!empty()}>
              <PluginServerCover>{page()}</PluginServerCover>
            </Show>
          </div>
        </main>
      </div>

      <Show when={mobile()}>
        <nav
          data-slot="destination-bar"
          class="relative z-10 flex shrink-0 items-stretch border-t border-[var(--color-divider)] bg-[var(--color-titlebar)] px-2 pt-1 pb-[env(safe-area-inset-bottom,0px)] [height:calc(52px+env(safe-area-inset-bottom,0px))] [&_[data-slot=destination-toggle]]:h-full [&_button]:h-full"
        >
          <DestinationToggle
            pressed={(id) => layout.route().type === id}
            pending={pendingInbox()}
            onSelect={(id) => navigate(id === "home" ? "/" : `/${id}`)}
          />
        </nav>
      </Show>

      <div data-slot="composer-touch-bar-mount" class="order-last shrink-0" />
      <PluginSlot at="window.bottom" input={{}} />
      <ToastRegion />
      <UploadToastHost />
    </div>
  )
}
