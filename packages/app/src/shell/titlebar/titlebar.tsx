import { createEffect, createMemo, Match, onCleanup, Show, Switch } from "solid-js"
import { createStore } from "solid-js/store"
import { Portal } from "solid-js/web"
import { useNavigate } from "@solidjs/router"
import { useDialog } from "@vulkara/ui/context/dialog"
import { Icon } from "@vulkara/ui/icon"
import { Keybind } from "@vulkara/ui/keybind"
import { Tooltip } from "@vulkara/ui/tooltip"

import { useLayout } from "@/shell/state/layout"
import { usePlatform } from "@/runtime/platform/platform"
import { useCommand } from "@/shell/commands/command"
import { useLanguage } from "@/runtime/i18n/language"
import { useSettings } from "@/settings/model"
import { WindowsAppMenu } from "./windows-menu"
import { goBackCommand, goForwardCommand } from "./history-commands"
import { createTitlebarHistory } from "./history-store"
import { TitlebarTabStrip } from "@/shell/titlebar/tab-strip"
import { macVerticalTrafficLights, SidebarToggle } from "@/shell/sidebar-toggle"
import { makeEventListener } from "@solid-primitives/event-listener"
import { createMediaQuery } from "@solid-primitives/media"
import { readSessionTabsRemovedDetail, SESSION_TABS_REMOVED_EVENT } from "@/shell/titlebar/session-events"
import { useGlobal } from "@/runtime/server/runtime"
import { ServerConnection } from "@/runtime/server/registry"
import { tabKey, useTabs } from "@/shell/tabs/tabs"
import type { ComposerState } from "@/composer/persistence"
import "./titlebar.css"
import { MobileDrawer, MobileDrawerContent, MobileDrawerLabel, MobileDrawerTrigger } from "@/shell/mobile-drawer"
import { sessionTabTitle } from "./tab-title"
import { SessionTabAvatarView } from "@/shell/layout/session-tab-avatar"
import { useSessionTabAvatarState } from "@/shell/layout/project-avatar-state"
import { ActivityRing } from "@vulkara/ui/activity-ring"
import { RecentlyClosedTabsMenu } from "./recently-closed-tabs-menu"
import { DestinationToggle } from "./destination-toggle"
import { createSessionInbox } from "./inbox-model"
import { useSettingsDialog } from "@/settings/command"
import { TitlebarItems, useTitlebarItems } from "@/runtime/plugin/titlebar-items"
import { SessionSettingsDialog } from "@/session/settings-dialog"
import type { SessionInfo } from "@vulkara/client/promise"
import { createRouteTabSync } from "./route-sync"

export const newTabCommand = { id: "tab.new", keybind: "mod+t,mod+n" }

/** Search projects: a draft searches in place; everywhere else it opens a new draft with the project picker open. */
export const projectSearchCommand = { id: "project.select", keybind: "mod+shift+o" }

export { goBackCommand, goForwardCommand }

const titlebarHeight = 36

const windowsTitlebarHeight = 48 // Includes the content inset; matches the native Windows overlay.

const minTitlebarZoom = 0.25

const windowsControlsBaseWidth = 138 // 3 native Windows caption buttons at 46px each.

const macTrafficLightsBaseWidth = 74

const macTrafficLightsTopClearance = 28

// iOS blurs page content just below the status bar in Home Screen web apps, so with a top safe area the phone
// titlebar row stays 16px clear of it, as ChatGPT's phone header does. Without one, 8px matches the content gap below.
const mobileTopClearance = "max(8px, min(16px, env(safe-area-inset-top, 0px) * 1000))"

export function Titlebar(props: { verticalTabs?: { mount?: HTMLElement } }) {
  const platform = usePlatform()
  const command = useCommand()
  const language = useLanguage()
  const settings = useSettings()

  const openSettings = useSettingsDialog()
  const dialog = useDialog()
  const sessionInbox = createSessionInbox()
  const pendingInbox = createMemo(
    () =>
      sessionInbox
        .entries()
        .filter((entry) => entry.status === "approval" || entry.status === "input" || entry.status === "failed").length,
  )

  const openSessionSettings = (server: ServerConnection.Key, session: SessionInfo) =>
    dialog.show(() => <SessionSettingsDialog server={server} session={session} />)
  const navigate = useNavigate()
  const mobile = createMediaQuery("(max-width: 767px)")
  const bottom = createMemo(() => mobile() && settings.general.mobileTitlebarPosition() === "bottom")
  const mobileTop = createMemo(() => platform.platform === "web" && mobile() && !bottom())

  const mac = createMemo(() => platform.platform === "desktop" && platform.os === "macos")
  const windows = createMemo(() => platform.platform === "desktop" && platform.os === "windows")
  const linux = createMemo(() => platform.platform === "desktop" && platform.os === "linux")
  const macTrafficLights = createMemo(() => mac() && !platform.windowFullscreen?.())
  const macVerticalTabs = createMemo(() => mac() && !!props.verticalTabs)
  const zoom = () => platform.webviewZoom?.() ?? 1
  const titlebarZoom = () => (windows() ? Math.max(zoom(), minTitlebarZoom) : zoom())

  const minHeight = () => {
    if (mac()) return `${titlebarHeight / zoom()}px`

    if (windows()) return `env(titlebar-area-height, ${windowsTitlebarHeight / Math.min(titlebarZoom(), 1)}px)`

    return undefined
  }

  const windowsControlsWidth = () => `${windowsControlsBaseWidth / Math.max(titlebarZoom(), 1)}px`

  let titlebarRow!: HTMLDivElement

  // Native buttons stay 14pt tall while the renderer scales. The tabs center in the row's padded content box.
  createEffect(() => {
    if (!mac()) return

    const scale = zoom()

    if (macVerticalTabs()) {
      void platform.setTrafficLightsPosition?.(macVerticalTrafficLights(scale))

      return
    }

    // The native buttons stay at the window's top edge when a narrow window moves the titlebar row to the bottom.
    if (bottom()) {
      void platform.setTrafficLightsPosition?.({ x: 14, y: 14 })

      return
    }

    const frame = requestAnimationFrame(() => {
      const bounds = titlebarRow.getBoundingClientRect()

      const style = getComputedStyle(titlebarRow)

      void platform.setTrafficLightsPosition?.({
        x: 14,
        y:
          (bounds.top + (bounds.height + parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)) / 2) * scale -
          7,
      })
    })

    onCleanup(() => cancelAnimationFrame(frame))
  })

  const history = createTitlebarHistory()

  const titlebarItems = useTitlebarItems()
  const hideVerticalTitlebar = createMemo(() => !!props.verticalTabs && !windows())

  const back = history.back
  const forward = history.forward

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

  return (
    <header
      data-slot="titlebar-v2"
      hidden={hideVerticalTitlebar()}
      classList={{
        "shrink-0 relative flex flex-row h-9 overflow-visible": true,
        "order-last": bottom(),
      }}
      style={{
        /* The titlebar belongs to the shell chrome, so it takes the chrome variable: `rgb(20 20 20 / 86%)` in dark,
           the light rail colour in light. A literal dark grey here painted a black bar under the light scheme. */
        background: "var(--color-titlebar, var(--v2-background-bg-deep))",
        height:
          platform.platform === "web"
            ? bottom()
              ? "calc(28px + max(8px, var(--shell-safe-area-bottom, var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)))))"
              : mobileTop()
                ? `calc(28px + ${mobileTopClearance} + env(safe-area-inset-top, 0px))`
                : "calc(28px + max(8px, env(safe-area-inset-top, 0px)))"
            : undefined,
        "padding-top": bottom()
          ? "0px"
          : mobileTop()
            ? `calc(${mobileTopClearance} + env(safe-area-inset-top, 0px))`
            : "env(safe-area-inset-top, 0px)",
        // A docked composer touch bar below takes over the safe area.
        "padding-bottom": bottom()
          ? "var(--shell-safe-area-bottom, var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)))"
          : "0px",
        "min-height": minHeight(),
        // Keep native macOS traffic lights clear even when the desktop window is narrow.
        "padding-left": macTrafficLights() ? `${macTrafficLightsBaseWidth / zoom()}px` : 0,
        width: windows() ? `env(titlebar-area-width, calc(100vw - ${windowsControlsWidth()}))` : undefined,
        "max-width": windows() ? `env(titlebar-area-width, calc(100vw - ${windowsControlsWidth()}))` : undefined,
        // Native Windows caption controls remain on the physical right in both writing directions.
        "margin-right": windows() ? "auto" : undefined,
      }}
      data-tauri-drag-region
    >
      <Switch>
        <Match when>
          {(_) => {
            const layout = useLayout()
            const global = useGlobal()

            const tabs = useTabs()
            const tabsStore = tabs.store

            createEffect(() => {
              if (tabs.preview()) tabs.keepPreview()
            })
            const tabsStoreActions = tabs

            const routeSync = createRouteTabSync()
            const preparing = routeSync.preparing
            const session = routeSync.session
            const currentTab = routeSync.currentTab

            makeEventListener(window, SESSION_TABS_REMOVED_EVENT, (event) => {
              const detail = readSessionTabsRemovedDetail(event)

              if (!detail) return
              tabsStoreActions.removeSessions(detail)
            })

            /** Opens a new session draft for the current context. Returns false when there is nothing to open it in. */
            const openNewTab = () => {
              const route = layout.route()

              switch (route.type) {
                case "session": {
                  const pending = tabs.pendingSession(route.server, route.sessionId)

                  if (pending) {
                    const model = tabs.stateValue<ComposerState>(pending.draft, "prompt")?.model.current()
                    void tabs.newDraft({ server: route.server, directory: pending.draft.directory }, "", model)

                    return true
                  }

                  const activeSession = session()

                  if (!activeSession) return false

                  const sessionTab = {
                    type: "session" as const,
                    server: route.server,
                    sessionId: activeSession.id,
                  }

                  const model = tabs.stateValue<ComposerState>(sessionTab, "prompt")?.model.current()
                  void tabs.openDraft(
                    { server: sessionTab.server, directory: activeSession.location.directory },
                    "",
                    model,
                  )

                  return true
                }

                case "draft": {
                  const activeTab = currentTab()

                  if (activeTab?.type !== "draft") return false

                  const model = tabs.stateValue<ComposerState>(activeTab, "prompt")?.model.current()
                  void tabs.openDraft({ server: activeTab.server, directory: activeTab.directory }, "", model)

                  return true
                }

                case "settings":
                case "connect":
                case "components":
                case "knowledge":
                case "explore":
                case "scheduled":
                case "home": {
                  const selection = layout.home.selection()

                  const conn =
                    global.servers.list().find((item) => ServerConnection.key(item) === selection.server) ??
                    global.servers.list()[0]

                  const projects = conn ? global.serverCtx(ServerConnection.key(conn))?.projects : undefined

                  const project =
                    projects?.list().find((item) => item.worktree === selection.directory) ??
                    projects?.last() ??
                    projects?.list()[0]

                  if (conn && project) {
                    void tabs.openDraft({ server: ServerConnection.key(conn), directory: project.worktree })

                    return true
                  }

                  return false
                }
              }
            }

            const toggleHome = () => tabs.toggleHome({ home: layout.route().type === "home", current: currentTab() })

            command.register("titlebar-home", () => [
              {
                id: "home.toggle",
                title: language.t("home.title"),
                category: language.t("command.category.view"),
                keybind: windows() ? "alt+home" : "mod+b",
                hidden: true,
                onSelect: () => {
                  if (layout.route().type !== "home") layout.home.searchFocus.request()
                  toggleHome()
                },
              },
              {
                id: "sessions.search",
                title: language.t("command.session.search"),
                category: language.t("command.category.session"),
                keybind: "mod+shift+f",
                onSelect: async () => {
                  const { DialogSessionSearch } = await import("@/shell/commands/session-search")
                  void dialog.show(() => <DialogSessionSearch />)
                },
              },
            ])

            command.register("tabs", () => {
              const current = currentTab()

              return [
                {
                  ...newTabCommand,
                  category: "tab",
                  title: language.t("command.session.new"),
                  hidden: true,
                  onSelect: openNewTab,
                },
                current && {
                  id: "tab.close",
                  category: "tab",
                  title: language.t("command.tab.close"),
                  keybind: "mod+w",
                  hidden: true,
                  onSelect: () => {
                    if (current === tabs.preview()) {
                      tabs.closePreview()

                      return
                    }

                    tabsStoreActions.closeTab(tabsStore.findIndex((tab) => current === tab))
                  },
                },
                {
                  id: "tab.reopenClosed",
                  category: language.t("command.category.file"),
                  title: language.t("command.tab.reopenClosed"),
                  keybind: "mod+shift+t",
                  onSelect: () => tabsStoreActions.reopenClosedTab(),
                },
              ].filter((v) => v !== undefined)
            })

            // A draft registers this command under the same key and shadows it while mounted, searching projects in place.
            // Sharing the key, not checking the route, keeps exactly one owner while the router commits a transition.
            command.register(projectSearchCommand.id, () => [
              {
                ...projectSearchCommand,
                title: language.t("session.new.project.search"),
                category: language.t("command.category.project"),
                onSelect: () => {
                  layout.draft.projectSearch.request()

                  if (!openNewTab()) layout.draft.projectSearch.take()
                },
              },
            ])

            const [mobileTabs, setMobileTabs] = createStore({ open: false, settings: false })

            // The current tab's project avatar stays put; while it works, its activity ring shows beside the tab count.
            const currentStatus = useSessionTabAvatarState(
              () => currentTab()?.server,
              () => session()?.id ?? "",
              () => true,
            )

            const currentProject = createMemo(() => {
              const tab = currentTab()
              const value = session()

              if (!tab || !value) return

              return global.serverCtx(tab.server)?.projects.forSession(value)
            })

            const currentTitle = () => {
              const tab = currentTab()

              if (!tab) return language.t("home.title")

              if (tab.type === "draft") return language.t("session.tab.session")
              const value = session()

              return sessionTabTitle(
                value ? value.title : tabs.info[tabKey(tab)]?.title,
                language.t("session.tab.session"),
              )
            }

            createEffect(() => {
              history.path()
              mobile()
              setMobileTabs("open", false)
            })

            return (
              <div
                ref={titlebarRow}
                class="h-full flex-1 overflow-hidden flex flex-row items-center gap-1.5 px-2 md:pe-3"
                classList={{
                  "pt-[max(0px,calc(8px-env(safe-area-inset-top,0px)))]": !bottom() && !windows() && !mobileTop(),
                  "pb-[max(0px,calc(8px-var(--shell-safe-area-bottom,var(--safe-area-inset-bottom,env(safe-area-inset-bottom,0px)))))]":
                    bottom(),
                  "pl-2.5": macTrafficLights(),
                  // The menu glyph sits 2px further into its slot than the sidebar icons sit into their rows.
                  "ps-[calc(var(--sidebar-inset-start)-2px)]": windows() && !!props.verticalTabs,
                  "ps-3.5": windows() && !props.verticalTabs,
                }}
              >
                <Show when={windows() || linux()}>
                  <WindowsAppMenu command={command} platform={platform} />
                </Show>
                <Show when={windows() && props.verticalTabs}>
                  <SidebarToggle />
                </Show>
                <Show
                  when={!mobile()}
                  fallback={
                    <MobileDrawer
                      open={mobileTabs.open}
                      onOpenChange={(open) => setMobileTabs("open", open)}
                      onContentPresentChange={(present) => {
                        if (present || !mobileTabs.settings) return
                        setMobileTabs("settings", false)
                        openSettings()
                      }}
                    >
                      <MobileDrawerTrigger
                        data-slot="mobile-tabs-trigger"
                        class="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-[8px] px-2 text-[13px] leading-[var(--line-height-compact)] text-v2-text-text-base focus-visible:outline-none focus-visible:[box-shadow:inset_0_0_0_1px_var(--v2-border-border-focus)] [app-region:no-drag]"
                        aria-label={language.t("titlebar.tabs")}
                      >
                        <Show when={currentTab()} fallback={<Icon name="grid-plus" class="shrink-0" />}>
                          {(tab) => (
                            <span
                              data-slot="project-avatar-slot"
                              class="flex size-4 shrink-0 items-center justify-center"
                            >
                              <Show
                                when={session()}
                                fallback={
                                  tab().type === "draft" ? (
                                    <Icon name="edit" />
                                  ) : (
                                    <span
                                      class="block size-4 rounded-[3px] border border-v2-border-border-muted"
                                      aria-hidden="true"
                                    />
                                  )
                                }
                              >
                                {(value) => (
                                  <SessionTabAvatarView
                                    project={currentProject()}
                                    directory={value().location.directory}
                                    unread={currentStatus.unread() && !currentStatus.loading()}
                                  />
                                )}
                              </Show>
                            </span>
                          )}
                        </Show>
                        <span data-slot="mobile-tab-title" dir="auto" class="min-w-0 flex-1 truncate text-start">
                          {currentTitle()}
                        </span>
                        <Show when={preparing() || currentStatus.loading()}>
                          <ActivityRing />
                        </Show>
                        <span class="shrink-0 text-v2-text-text-muted">{tabsStore.length}</span>
                      </MobileDrawerTrigger>
                      <MobileDrawerContent>
                        <MobileDrawerLabel class="sr-only">{language.t("titlebar.tabs")}</MobileDrawerLabel>
                        <div data-slot="mobile-tabs-drawer" data-corvu-no-drag>
                          <div data-slot="mobile-tabs-drawer-list">
                            <TitlebarTabStrip
                              orientation="vertical"
                              tabs={tabsStore}
                              currentTab={currentTab()}
                              onSessionSettings={openSessionSettings}
                              onNavigate={(tab) => {
                                tabs.select(tab)
                                setMobileTabs("open", false)
                              }}
                              onClose={(tab) => {
                                const index = tabsStore.findIndex((item) => tabKey(item) === tabKey(tab))

                                if (index !== -1) tabsStoreActions.closeTab(index)
                              }}
                              onCloseTabs={(items, keep) => tabsStoreActions.closeTabs(items.map(tabKey), keep)}
                              onReorder={(keys) => tabsStoreActions.reorder(keys)}
                            />
                          </div>
                          <button
                            type="button"
                            data-action="mobile-tabs-new-session"
                            class="flex h-7 w-full shrink-0 items-center gap-2 rounded-[8px] px-2 text-[13px] leading-[var(--line-height-compact)] text-v2-text-text-base hover:bg-v2-background-bg-layer-02 focus-visible:outline-none focus-visible:bg-v2-background-bg-layer-02"
                            onClick={() => {
                              openNewTab()
                              setMobileTabs("open", false)
                            }}
                          >
                            <Icon name="plus" />
                            {language.t("command.session.new")}
                          </button>
                          <div class="flex shrink-0 flex-col gap-1 border-t border-v2-border-border-muted pt-2">
                            <button
                              type="button"
                              data-action="mobile-tabs-home"
                              data-state={layout.route().type === "home" ? "pressed" : undefined}
                              aria-current={layout.route().type === "home" ? "page" : undefined}
                              class="flex h-7 w-full items-center gap-2 rounded-[8px] px-2 text-[13px] leading-[var(--line-height-compact)] text-v2-text-text-faint data-[state=pressed]:text-v2-text-text-base focus-visible:outline-none"
                              onClick={() => {
                                if (layout.route().type !== "home") toggleHome()
                                setMobileTabs("open", false)
                              }}
                            >
                              <Icon name="grid-plus" />
                              {language.t("home.title")}
                            </button>
                            <div class="flex items-center gap-1">
                              <button
                                type="button"
                                data-action="mobile-tabs-settings"
                                class="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-[8px] px-2 text-[13px] leading-[var(--line-height-compact)] text-v2-text-text-faint hover:bg-v2-background-bg-layer-02 focus-visible:outline-none focus-visible:bg-v2-background-bg-layer-02"
                                onClick={() => setMobileTabs({ open: false, settings: true })}
                              >
                                <Icon name="settings-gear" size="small" />
                                {language.t("sidebar.settings")}
                              </button>
                              <button
                                type="button"
                                data-action="mobile-tabs-help"
                                class="flex h-7 shrink-0 items-center gap-2 rounded-[8px] px-2 text-[13px] leading-[var(--line-height-compact)] text-v2-text-text-faint hover:bg-v2-background-bg-layer-02 focus-visible:outline-none focus-visible:bg-v2-background-bg-layer-02"
                                onClick={() => {
                                  setMobileTabs("open", false)
                                  platform.openExternal("https://vulk.auchovy.com/desktop-feedback")
                                }}
                              >
                                <Icon name="help" size="small" />
                                {language.t("sidebar.help")}
                              </button>
                            </div>
                          </div>
                        </div>
                      </MobileDrawerContent>
                    </MobileDrawer>
                  }
                >
                  <Show
                    when={props.verticalTabs}
                    fallback={
                      <>
                        <TitlebarTabStrip
                          tabs={tabsStore}
                          currentTab={currentTab()}
                          onSessionSettings={openSessionSettings}
                          onNavigate={(tab, el) => {
                            tabs.select(tab)
                            el?.scrollIntoView({ behavior: "instant" })
                          }}
                          onClose={(tab) => {
                            const index = tabsStore.findIndex((item) => tabKey(item) === tabKey(tab))

                            if (index !== -1) tabsStoreActions.closeTab(index)
                          }}
                          onCloseTabs={(items, keep) => tabsStoreActions.closeTabs(items.map(tabKey), keep)}
                          onReorder={(keys) => tabsStoreActions.reorder(keys)}
                        />
                        <RecentlyClosedTabsMenu
                          onNewTab={openNewTab}
                          tooltip={
                            <>
                              {language.t("command.session.new")}
                              <Keybind keys={command.keybindParts("tab.new")} variant="neutral" />
                            </>
                          }
                        />
                      </>
                    }
                  >
                    {(vertical) => (
                      <Show when={vertical().mount} keyed>
                        {(mount) => (
                          <Portal
                            mount={mount}
                            ref={(element) => (element.className = "flex size-full min-h-0 flex-col")}
                          >
                            <Show when={!windows()}>
                              {/* The top row keeps the traffic lights' clear space and the trailing actions;
                                  navigation starts on the row below, as in a macOS sidebar. */}
                              <div
                                data-slot="sidebar-header"
                                class="flex w-full shrink-0 items-center gap-2"
                                style={{
                                  "min-height": macVerticalTabs()
                                    ? `${macTrafficLightsTopClearance / zoom()}px`
                                    : undefined,
                                }}
                                data-tauri-drag-region
                              >
                                <Show when={macTrafficLights()}>
                                  {/* The sidebar's start padding already covers part of the traffic lights. */}
                                  <div
                                    class="shrink-0"
                                    style={{
                                      width: `calc(${macVerticalTrafficLights(zoom()).width / zoom()}px - var(--sidebar-inset-start))`,
                                    }}
                                    aria-hidden="true"
                                  />
                                </Show>
                                {/* The top row keeps only the window controls' clear space and the trailing
                                    actions; navigation itself starts on the next row, like a macOS sidebar. */}
                                <div class="ms-auto flex shrink-0 items-center gap-2">
                                  <Tooltip
                                    placement="bottom"
                                    value={
                                      <>
                                        {language.t("command.palette")}
                                        <Keybind keys={command.keybindParts("command.palette")} variant="neutral" />
                                      </>
                                    }
                                  >
                                    <button
                                      type="button"
                                      data-slot="sidebar-brand-search"
                                      class="[app-region:no-drag] shrink-0"
                                      onClick={() => command.trigger("command.palette")}
                                      aria-label={language.t("command.palette")}
                                    >
                                      <bdi dir="ltr">{command.keybind("command.palette")}</bdi>
                                    </button>
                                  </Tooltip>
                                  {/* Optically aligns the toggle's glyph with the selected session's end edge. */}
                                  <div class="flex shrink-0">
                                    <SidebarToggle handoff="out" />
                                  </div>
                                </div>
                              </div>
                              {/* New session is the one primary action; the destinations above the list only switch views. */}
                              <div class="flex w-full shrink-0 flex-col gap-1">
                                <RecentlyClosedTabsMenu
                                  vertical
                                  onNewTab={openNewTab}
                                  keybind={command.keybindParts("tab.new")}
                                />
                              </div>
                              <DestinationToggle
                                pressed={(id) => layout.route().type === id}
                                pending={pendingInbox()}
                                onSelect={(id) => {
                                  if (id === "home") {
                                    toggleHome()

                                    return
                                  }

                                  navigate(`/${id}`)
                                }}
                              />
                            </Show>
                            <div class="flex min-h-0 flex-1 flex-col gap-1">
                              <TitlebarTabStrip
                                orientation="vertical"
                                tabs={tabsStore}
                                currentTab={currentTab()}
                                onSessionSettings={openSessionSettings}
                                onNavigate={(tab, el) => {
                                  tabs.select(tab)
                                  el?.scrollIntoView({ behavior: "instant", block: "nearest" })
                                }}
                                onClose={(tab) => {
                                  const index = tabsStore.findIndex((item) => tabKey(item) === tabKey(tab))

                                  if (index !== -1) tabsStoreActions.closeTab(index)
                                }}
                                onCloseTabs={(items, keep) => tabsStoreActions.closeTabs(items.map(tabKey), keep)}
                                onReorder={(keys) => tabsStoreActions.reorder(keys)}
                              />
                            </div>
                            <Show when={titlebarItems.ids().length > 0}>
                              <div data-slot="vertical-tabs-footer" class="mt-2 flex w-full shrink-0 flex-col">
                                <TitlebarItems items={titlebarItems} vertical />
                              </div>
                            </Show>
                          </Portal>
                        )}
                      </Show>
                    )}
                  </Show>
                </Show>
                <Show when={!mobile()}>
                  <div class="flex-1" />
                </Show>
                <Show when={!props.verticalTabs}>
                  <div class="relative z-20 flex shrink-0 items-center justify-end gap-0 overflow-visible">
                    <TitlebarItems items={titlebarItems} />
                  </div>
                </Show>
              </div>
            )
          }}
        </Match>
      </Switch>
    </header>
  )
}
