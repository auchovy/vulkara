import { DataProvider, type TurnDiffInput } from "@vulkara/session-ui/context"
import { MarkdownProvider, type MarkdownPathAction, type ReadMarkdownImage } from "@vulkara/session-ui/context/markdown"
// PMT ISSUE [261231]: resolve workspace-relative markdown paths for "copy full path".
import { resolveFilePath } from "@vulkara/util/path"
import { useNavigate, useParams } from "@solidjs/router"
import { useQuery } from "@tanstack/solid-query"
import { createMemo, onCleanup, untrack, type ParentProps } from "solid-js"
import { useProviders } from "@/providers/catalog/providers"
import { usePlatform } from "@/runtime/platform/platform"
import { LocalProvider } from "@/providers/models/selection"
import type { ServerConnection } from "@/runtime/server/registry"
import { sessionHref } from "@/shell/routes/session"
import { useData } from "@/runtime/server/current"
import { useGlobal } from "@/runtime/server/runtime"
import { pathKey } from "@/workspaces/path-key"
import { useServerSDK } from "@/runtime/server/client"
import { findSessionTab, useTabs } from "@/shell/tabs/tabs"
import { readLocalImage } from "@/runtime/server/image"
import { useLanguage } from "@/runtime/i18n/language"
import { showToast } from "@/shell/notifications/toast"
import { createTurnDiffCache } from "@/session/timeline/turn-diffs"
import { useSettings } from "@/settings/model"
import { useSettingsSurface } from "@/settings/surface"

export function SessionUIProvider(
  props: ParentProps<{
    directory: string
    server: ServerConnection.Key
  }>,
) {
  const navigate = useNavigate()
  const params = useParams()
  const data = useData()
  // PMT ISSUE [261231]: desktop platform bridge, for the native context menu markdown path links open.
  const platform = usePlatform()
  const global = useGlobal()
  const serverSDK = useServerSDK()
  const tabs = useTabs()
  const language = useLanguage()
  const settings = useSettings()
  const settingsSurface = useSettingsSurface()
  const directory = () => props.directory

  const readImage = createMemo<ReadMarkdownImage>(() => {
    const dir = directory()

    return (path, signal) => readLocalImage(serverSDK.api, dir, path, signal)
  })

  // PMT ISSUE [261231]: path link menu rows beyond copy; labels and terminal app follow the host OS.
  const pathActions = createMemo<readonly MarkdownPathAction[]>(() => {
    const os = platform.os
    const windows = os === "windows"
    const actions: MarkdownPathAction[] = []

    if (platform.openPath && (os === "macos" || windows)) {
      const openPath = platform.openPath

      actions.push({
        id: "open-terminal",
        label: language.t(windows ? "ui.markdown.openPowerShell" : "ui.markdown.openTerminal"),
        icon: "terminal",
        nativeIcon: "terminal",
        run: (path) => {
          // PMT ISSUE [261231]: macOS prefers iTerm when installed and falls back to the default Terminal.
          const application = windows
            ? Promise.resolve("powershell")
            : (platform.checkAppExists?.("iTerm").catch(() => false) ?? Promise.resolve(false)).then((installed) =>
                installed ? "iTerm" : "Terminal",
              )

          void application
            .then((app) => openPath(path, app))
            .catch(() => showToast({ title: language.t("common.requestFailed") }))
        },
      })
    }

    if (platform.revealPath) {
      const revealPath = platform.revealPath

      actions.push({
        id: "open-file-manager",
        label: language.t(
          windows
            ? "ui.markdown.revealFileExplorer"
            : os === "macos"
              ? "ui.markdown.revealFinder"
              : "ui.markdown.revealFileManager",
        ),
        icon: "folder-open",
        nativeIcon: "reveal",
        run: (path) => {
          void revealPath(path).catch(() => showToast({ title: language.t("common.requestFailed") }))
        },
      })
    }

    return actions
  })

  const href = (sessionID: string) => sessionHref(props.server, sessionID)

  const navigateToSession = async (sessionID: string) => {
    const tab = tabs.store.find(
      (item) =>
        item.type === "session" &&
        item.server === props.server &&
        (item.sessionId === params.id || item.routeSessionId === params.id),
    )

    if (tab?.type === "session") tabs.rememberSessionRoute(tab, sessionID, params.id)
    await data.session.sync(sessionID).catch(() => undefined)
    navigate(href(sessionID))
  }

  const openReferencedSession = async (sessionID: string) => {
    // The transcript may mention a session from another server (or one that was deleted).
    // Resolve it on this server before touching tabs or the current route.
    const session = await serverSDK.api.session.get({ sessionID }).catch(() => undefined)

    if (!session || session.time.archived) {
      showToast({ title: language.t("session.error.notFound") })

      return
    }

    data.session.remember(session)
    tabs.select(tabs.addSessionTab({ server: props.server, sessionId: session.id }))
  }

  const sessionTitle = (id: string) => {
    const session = data.session.get(id)

    return session && !session.time.archived ? session.title || language.t("command.session.new") : undefined
  }

  const providers = useProviders(directory)

  const config = useQuery(() => ({
    queryKey: [serverSDK.scope, "session-ui-config", directory()],
    enabled: serverSDK.connection.status() === "connected",
    queryFn: () => serverSDK.api.config.get({ location: { directory: directory() } }),
  }))

  onCleanup(
    serverSDK.event.on("config.updated", (event) => {
      if (event.location && event.location.directory !== directory()) return
      void config.refetch()
    }),
  )

  // Matches the server: the highest-priority document that sets `experimental` decides.
  const backgroundCompaction = () =>
    config.data
      ?.flatMap((entry) => (entry.type === "document" && entry.info.experimental ? [entry.info.experimental] : []))
      .at(-1)?.background_compaction === true

  // Turn diffs live in the routed tab's in-memory state, so they outlast timeline remounts and go when the tab closes.
  // A cached timeline keeps the source it had while routed, so a child keeps its tab's diffs after the tab returns to
  // the parent. A route without an open tab, such as one whose tab is closing, loads into a loose cache rather than
  // tab state nothing would remove.
  const looseTurnDiffs = createTurnDiffCache()

  const turnDiffCache = createMemo(() => {
    const tab = params.id ? findSessionTab(tabs.store, props.server, params.id) : undefined

    return tab ? untrack(() => tabs.state(tab, "turnDiffs", createTurnDiffCache)) : looseTurnDiffs
  })

  const turnDiff = createMemo(() => {
    const cache = turnDiffCache()

    return {
      get: cache.get,
      load: (input: TurnDiffInput) => cache.load(input, () => serverSDK.api.session.diff(input)),
    }
  })

  const sessionUIData = createMemo(() => ({
    provider: providers.ready()
      ? { all: providers.all(), default: providers.default(), connected: providers.connected().map((item) => item.id) }
      : undefined,
    session: data.session.list(),
    session_status: Object.fromEntries(
      data.session
        .list()
        .map((session) => [
          session.id,
          data.session.status(session.id) === "running" ? ({ type: "busy" } as const) : ({ type: "idle" } as const),
        ]),
    ),
    session_diff: {},
  }))

  return (
    <LocalProvider>
      <DataProvider
        data={sessionUIData()}
        directory={directory()}
        sessionID={params.id}
        agents={settings.visibility.customAgents()}
        shellRunning={(id) => !!data.shell.get(id)}
        shellOutput={(input) => serverSDK.api.shell.output(input)}
        readMedia={(uri, mime, signal) => serverSDK.media.load(uri, mime, signal)}
        peekMedia={(uri, mime) => serverSDK.media.peek(uri, mime)}
        turnDiff={turnDiff()}
        onNavigateToSession={navigateToSession}
        onSessionHref={href}
        backgroundCompaction={backgroundCompaction()}
      >
        <MarkdownProvider
          readImage={readImage()}
          openSession={openReferencedSession}
          sessionTitle={sessionTitle}
          openProject={(directory) => settingsSurface.openProject({ server: props.server, project: directory })}
          // PMT ISSUE [261231]: markdown path links right-click into the native OS context menu on desktop.
          showContextMenu={platform.showContextMenu}
          // PMT ISSUE [261231]: "copy full path" resolves workspace-relative markdown paths against this directory.
          resolveLocalPath={(path) => resolveFilePath(directory(), path)}
          // PMT ISSUE [261231]: open-in-terminal and reveal-in-file-manager rows on markdown path link menus.
          pathActions={pathActions()}
          projectExists={(directory) =>
            !!global
              .serverCtx(props.server)
              ?.projects.list()
              .some((item) => pathKey(item.worktree) === pathKey(directory))
          }
        >
          {props.children}
        </MarkdownProvider>
      </DataProvider>
    </LocalProvider>
  )
}
