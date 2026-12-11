import type { SessionInfo } from "@vulkara/client/promise"
import { useDialog } from "@vulkara/ui/context/dialog"
import { ConfirmDialog } from "@vulkara/ui/confirm-dialog"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import { type Accessor, createEffect, createMemo, createSignal, type JSX, on, startTransition, untrack } from "solid-js"
import { usePinnedSessions } from "@/session/pins"
import { notifySessionTabsRemoved } from "@/shell/titlebar/session-events"
import { useCommand } from "@/shell/commands/command"
import { HOME_SESSION_LIMIT, mergeHomeSessionIndex, retainHomeSessions } from "@/home/sessions/index"
import type { LocalProject } from "@/shell/state/layout"
import { useLanguage } from "@/runtime/i18n/language"
import { ServerConnection } from "@/runtime/server/registry"
import { sessionHasOpenTab, useTabs } from "@/shell/tabs/tabs"
import { errorMessage } from "@/shell/layout/helpers"
import { useSessionTabAvatarState } from "@/shell/layout/project-avatar-state"
import { sessionTreeIDs } from "@/session/requests/session-request-tree"
import { pathKey } from "@/workspaces/path-key"
import { fetchSessionExport, saveSessionExport, sessionExportFilename } from "@/session/commands/export"
import { usePlatform } from "@/runtime/platform/platform"
import { sessionLabel, sessionTitle } from "@/session/title"
import { showToast } from "@/shell/notifications/toast"
import { archiveHomeSession } from "./archive"
import { SessionSettingsDialog } from "@/session/settings-dialog"
import { homeSessionsQuery } from "./queries"
import { transition, type HomeSessionsState } from "./machine"
import type { HomeController } from "../model"
import { buildHomeSessionRecords, homeProjectForSession, homeSessionLocation, type HomeSessionRecord } from "./records"

export type { HomeSessionRecord } from "./records"

export type HomeSessionGroup = {
  id: "pinned" | "today" | "yesterday" | "older"
  title: string
  sessions: HomeSessionRecord[]
}

export type OpenSessionOptions = { background?: boolean }

export function createHomeSessionsController(home: HomeController) {
  const tabs = useTabs()
  const command = useCommand()
  const dialog = useDialog()
  const language = useLanguage()
  const platform = usePlatform()
  const queryClient = useQueryClient()
  const pins = usePinnedSessions()
  const pinnedIDs = pins.ids

  const projectDirectories = createMemo(() => {
    const selected = home.selection.value().directory

    if (!selected) return
    const project = home.project.selected()

    return project ? directories(project) : [selected]
  })

  const sessionLoad = useQuery(() => {
    const ctx = home.server.focusedContext()
    const conn = home.server.focused()

    return {
      ...homeSessionsQuery(conn, ctx),
      enabled: !!ctx && ctx.sdk.connection.status() === "connected",
    }
  })

  const indexedSessions = createMemo(() => {
    const ctx = home.server.focusedContext()
    const conn = home.server.focused()

    if (!ctx || !conn) return []

    return retainHomeSessions(
      ctx.data.session.apply(
        mergeHomeSessionIndex(sessionLoad.isPending ? [] : (sessionLoad.data?.() ?? []), ctx.data.session.list()),
      ),
      HOME_SESSION_LIMIT,
      Date.now(),
    )
  })

  const allRecords = createMemo(() =>
    buildHomeSessionRecords({
      sessions: indexedSessions,
      projectDirectories,
      projects: home.project.list,
      resolveProject: (session) => home.server.focusedContext()?.projects.forSession(session),
    }),
  )

  const records = createMemo(() => {
    const list = allRecords()
    const pinned = new Set(pinnedIDs())
    // Pinned rows survive the limit and keep the order they were pinned in.

    const promoted = pinnedIDs().flatMap((id) => {
      const record = list.find((item) => item.session.id === id)

      return record ? [record] : []
    })

    return [...promoted, ...list.filter((record) => !pinned.has(record.session.id))].slice(0, HOME_SESSION_LIMIT)
  })

  const groups = createMemo(() => groupSessions(records(), pinnedIDs(), language))

  // The server owns whether a session is pinned so tools can report it, while the client keeps
  // deciding pin order here. Mirror each difference to the server once.
  const mirroredPins = new Map<string, boolean>()

  createEffect(() => {
    const ctx = home.server.focusedContext()
    const conn = home.server.focused()

    if (!ctx || !conn) return
    const pinned = new Set(pinnedIDs())

    for (const record of allRecords()) {
      const sessionID = record.session.id
      const key = `${ServerConnection.key(conn)}\0${sessionID}`
      const next = pinned.has(sessionID)

      if (next === (record.session.time.pinned !== undefined)) {
        mirroredPins.delete(key)
        continue
      }

      if (mirroredPins.get(key) === next) continue
      mirroredPins.set(key, next)
      void ctx.sdk.api.session
        .update({ sessionID, pinned: next })
        .catch(() => mirroredPins.delete(key))
    }
  })
  const [state, setState] = createSignal<HomeSessionsState>({ status: "loading" })

  createEffect(
    on(
      () => ({
        pending: sessionLoad.isPending,
        fetching: sessionLoad.isFetching,
        error:
          sessionLoad.isError && !sessionLoad.isFetching
            ? errorMessage(sessionLoad.error, language.t("common.requestFailed"))
            : undefined,
        count: records().length,
      }),
      (input) => {
        setState((current) => {
          if (input.error) return transition(current, { type: "failed", message: input.error })

          if (input.pending || input.fetching) return transition(current, { type: "refresh" })

          return transition(current, { type: "loaded", count: input.count })
        })
      },
    ),
  )

  const retry = () => {
    setState(transition(state(), { type: "reset" }))
    void sessionLoad.refetch()
  }

  const prefetched = new Set<string>()

  const location = (record: HomeSessionRecord) => {
    const branch = home.server.focusedContext()?.data.location.vcs.info(record.session.location)?.branch.current

    return homeSessionLocation(record.session.location.directory, branch)
  }

  const syncLocations = (record?: HomeSessionRecord) => {
    if (platform.platform !== "desktop") return
    const ctx = home.server.focusedContext()

    if (!ctx) return

    if (record) {
      if (!ctx.data.location.info(record.session.location)) return
      void ctx.data.location.vcs.sync(record.session.location).catch(() => undefined)

      return
    }

    const locations = new Map(
      records()
        .filter((record) => !!ctx.data.location.info(record.session.location))
        .map((record) => [pathKey(record.session.location.directory), record.session.location] as const),
    )

    void Promise.allSettled(Array.from(locations.values(), (location) => ctx.data.location.vcs.sync(location)))
  }

  createEffect(() => {
    const ctx = home.server.focusedContext()
    const conn = home.server.focused()

    if (!ctx || !conn) return
    records()
      .slice(0, 2)
      .forEach((record) => {
        const key = `${ServerConnection.key(conn)}\0${record.session.id}`

        if (prefetched.has(key)) return
        prefetched.add(key)
        void untrack(() => ctx.data.session.sync(record.session.id)).catch(() => {})
      })
  })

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

  const rename = async (server: ServerConnection.Key, session: SessionInfo, title: string) => {
    const conn = home.server.list().find((item) => ServerConnection.key(item) === server)
    const ctx = conn ? home.server.context(conn) : undefined

    if (!conn || !ctx) return false
    const next = title.trim()

    if (!next || next === sessionLabel(session)) return true

    return ctx.sdk.api.session
      .update({ sessionID: session.id, title: next })
      .then(() => {
        ctx.data.session.remember({ ...(ctx.data.session.get(session.id) ?? session), title: next })
        // Rename advances time.updated server-side; re-sync the canonical
        // record so date grouping and ordering do not go stale.
        ctx.data.session.invalidate(session.id)
        void ctx.data.session.sync(session.id).catch(() => {})
        queryClient.setQueryData<SessionInfo[]>(["home-sessions", conn], (current) =>
          current?.map((item) => (item.id === session.id ? { ...item, title: next } : item)),
        )

        return true
      })
      .catch((cause) => {
        showToast({
          title: language.t("common.requestFailed"),
          description: errorMessage(cause, language.t("common.requestFailed")),
        })

        return false
      })
  }

  const exportSession = async (server: ServerConnection.Key, session: SessionInfo) => {
    const conn = home.server.list().find((item) => ServerConnection.key(item) === server)
    const ctx = conn ? home.server.context(conn) : undefined

    if (!ctx) return

    try {
      const data = await fetchSessionExport({ sessionID: session.id, api: ctx.sdk.api })
      const filename = sessionExportFilename(data.info)

      if (!(await saveSessionExport(filename, data, platform))) return
      showToast({
        variant: "success",
        icon: "circle-check",
        title: language.t("toast.session.export.success.title"),
        description: language.t("toast.session.export.success.description", { filename }),
      })
    } catch (cause) {
      showToast({
        variant: "error",
        title: language.t("toast.session.export.failed.title"),
        description: cause instanceof Error ? cause.message : language.t("toast.session.export.failed.description"),
      })
    }
  }

  // Sharing is relayed by the destination's own server, so the status comes from the server that owns the
  // session, the same connection the export uses.
  const fleetMachines = (server: ServerConnection.Key) => {
    const conn = home.server.list().find((item) => ServerConnection.key(item) === server)
    const ctx = conn ? home.server.context(conn) : undefined

    if (!ctx) return Promise.reject(new Error("the server is not connected"))

    return ctx.sdk.api.experimental.fleet.status()
  }

  const shareSession = async (
    server: ServerConnection.Key,
    session: SessionInfo,
    target: { readonly id: string; readonly name: string },
  ) => {
    const conn = home.server.list().find((item) => ServerConnection.key(item) === server)
    const ctx = conn ? home.server.context(conn) : undefined

    if (!ctx) return

    try {
      await ctx.sdk.api.experimental.fleet.share({ sessionID: session.id, target: target.id })
      showToast({
        variant: "success",
        icon: "circle-check",
        title: language.t("toast.session.share.success.title"),
        description: language.t("toast.session.share.success.description", {
          session: sessionLabel(session),
          machine: target.name,
        }),
      })
    } catch (cause) {
      showToast({
        variant: "error",
        title: language.t("toast.session.share.failed.title"),
        description: errorMessage(cause, language.t("toast.session.share.failed.description")),
      })
    }
  }

  const remove = async (server: ServerConnection.Key, session: SessionInfo) => {
    const conn = home.server.list().find((item) => ServerConnection.key(item) === server)
    const ctx = conn ? home.server.context(conn) : undefined

    if (!conn || !ctx) return false
    const ids = sessionTreeIDs(ctx.data.session.list(), session.id)
    const rows = homeRowTops()
    // session.deleted clears the local hide mutation before the refetch lands,
    // so the cached index must drop the row now or it briefly reappears.
    queryClient.setQueryData<SessionInfo[]>(["home-sessions", conn], (current) =>
      current?.filter((item) => item.id !== session.id),
    )
    const request = ctx.data.session.remove(session.id)
    animateHomeRowsUp(rows)

    return request
      .then(() => {
        pins.remove(ids)
        notifySessionTabsRemoved({
          server: ServerConnection.key(conn),
          directory: session.location.directory,
          sessionIDs: ids,
        })

        return true
      })
      .catch((cause) => {
        showToast({
          title: language.t("session.delete.failed.title"),
          description: errorMessage(cause, language.t("session.delete.failed.title")),
        })

        return false
      })
      .finally(() => {
        void queryClient.invalidateQueries({ queryKey: ["home-sessions", conn], exact: true })
      })
  }

  return {
    copy: {
      language,
    },
    data: {
      records,
      groups,
      state,
      retry,
      searchRecords: allRecords,
    },
    platform: {
      desktop: platform.platform === "desktop",
    },
    location: {
      value: location,
      sync: syncLocations,
    },
    session: {
      showProjectName: () => !home.project.selected(),
      server: () => home.selection.value().server,
      canCreate: () => !!home.project.newSession(),
      lookup: async (sessionID: string) => {
        const ctx = home.server.focusedContext()

        if (!ctx) return
        const result = await ctx.sdk.api.session.get({ sessionID })

        if (result.time.archived) return

        return buildHomeSessionRecords({
          sessions: () => [result],
          projectDirectories,
          projects: home.project.list,
          resolveProject: ctx.projects.forSession,
        })[0]
      },
      create: home.project.openNewSession,
      open: (session: SessionInfo, options?: OpenSessionOptions) => {
        const project = homeProjectForSession(session, home.project.list())
        const conn = home.server.focused()

        if (!conn) return
        const connKey = ServerConnection.key(conn)
        const directory = project?.worktree ?? session.location.directory
        const ctx = home.server.focusedContext()

        if (!ctx) return

        if (!options?.background) void ctx.data.session.message.sync(session.id).catch(() => undefined)
        // Commit cache/project changes with navigation instead of rebuilding
        // the outgoing Home list before leaving it.
        void startTransition(() => {
          const tab = tabs.addSessionTab({ server: connKey, sessionId: session.id })

          if (!options?.background) tabs.select(tab)
          ctx.data.session.remember(session)

          if (!options?.background) ctx.projects.touch(directory)
        })
      },
      archive: async (session: SessionInfo) => {
        const conn = home.server.focused()
        const ctx = home.server.focusedContext()

        if (!conn || !ctx) return
        await archiveHomeSession({
          server: ServerConnection.key(conn),
          session,
          archive: (sessionID) => ctx.sdk.api.session.update({ sessionID, archived: true }),
          remove() {
            const rows = homeRowTops()

            // The archive event prunes Home's index as soon as the response lands (`inbox-model.ts` invalidates this
            // query), so anything that waits for the fade is cut short by that refetch. Dropping the row in the same
            // frame the neighbours are measured is what deleting does, and it survives the event: by the time the
            // index refetches, the layout has already closed over the gap.
            queryClient.setQueryData<SessionInfo[]>(["home-sessions", conn], (current) =>
              current?.filter((item) => item.id !== session.id),
            )
            ctx.data.session.invalidate(session.id)
            void ctx.data.session.sync(session.id).catch(() => {})
            animateHomeRowsUp(rows)
          },
          onError: (cause) =>
            showToast({
              title: language.t("common.requestFailed"),
              description: errorMessage(cause, language.t("common.requestFailed")),
            }),
        })
      },
      rename,
      unarchive: async (session: SessionInfo) => {
        const conn = home.server.focused()
        const ctx = home.server.focusedContext()

        if (!conn || !ctx) return
        await ctx.sdk.api.session
          .update({ sessionID: session.id, archived: false })
          .then(() => {
            // Archiving pruned the cached page, so reload it instead of waiting for `staleTime` to expire.
            void queryClient.invalidateQueries({ queryKey: ["home-sessions", conn], exact: true })
            void ctx.data.session.sync(session.id).catch(() => {})
          })
          .catch((cause) =>
            showToast({
              title: language.t("common.requestFailed"),
              description: errorMessage(cause, language.t("common.requestFailed")),
            }),
          )
      },
      export: exportSession,
      share: { status: fleetMachines, session: shareSession },
      pin: {
        isPinned: (session: SessionInfo) => pins.isPinned(session.id),
        toggle: (session: SessionInfo) => pins.toggle(session.id),
      },
      showDelete: (server: ServerConnection.Key, session: SessionInfo) => {
        const conn = home.server.list().find((item) => ServerConnection.key(item) === server)
        const ctx = conn ? home.server.context(conn) : undefined
        const children = ctx ? sessionTreeIDs(ctx.data.session.list(), session.id).length - 1 : 0

        return dialog.show(() => (
          <ConfirmDialog
            title={language.t("session.delete.title")}
            description={language.t("session.delete.confirm", {
              name: sessionTitle(session.title) ?? language.t("command.session.new"),
            })}
            details={children > 0 ? [language.plural("session.delete.details.sessions", children)] : undefined}
            confirmLabel={language.t("session.delete.button")}
            cancelLabel={language.t("common.cancel")}
            tone="danger"
            onConfirm={() => void remove(server, session)}
          />
        ))
      },
      settings: (server: ServerConnection.Key, session: SessionInfo) =>
        dialog.show(() => <SessionSettingsDialog server={server} session={session} />),
    },
    tab: {
      isOpen: (record: HomeSessionRecord) => {
        const server = home.selection.value().server

        return !!server && sessionHasOpenTab(tabs.store, server, record.session)
      },
    },
  }
}

function directories(project: LocalProject) {
  return [project.worktree, ...(project.sandboxes ?? [])]
}

const HOME_ROW_SELECTOR = '[data-component="home-session-row-container"]'

function homeRowTops() {
  return new Map(
    Array.from(document.querySelectorAll<HTMLElement>(HOME_ROW_SELECTOR), (row) => {
      return [row.dataset.sessionId, row.getBoundingClientRect().top] as const
    }),
  )
}

// FLIP: rows below a removed row jump up in layout; play the difference back as a short transform.
function animateHomeRowsUp(tops: Map<string | undefined, number>) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return

  document.querySelectorAll<HTMLElement>(HOME_ROW_SELECTOR).forEach((row) => {
    const before = tops.get(row.dataset.sessionId)
    const delta = before === undefined ? 0 : before - row.getBoundingClientRect().top

    if (delta === 0) return
    row.animate([{ transform: `translateY(${delta}px)` }, { transform: "translateY(0)" }], {
      duration: 180,
      easing: "cubic-bezier(0.645, 0.045, 0.355, 1)",
    })
  })
}

export function homeSessionSearchKey(record: HomeSessionRecord) {
  return `${pathKey(record.session.location.directory)}:${record.session.id}`
}

// Calendar day in the local time zone, comparable as a number.
function localDay(date: Date) {
  return date.getFullYear() * 10_000 + date.getMonth() * 100 + date.getDate()
}

function groupSessions(
  records: HomeSessionRecord[],
  pinnedIDs: readonly string[],
  language: ReturnType<typeof useLanguage>,
): HomeSessionGroup[] {
  const pinnedSet = new Set(pinnedIDs)
  const pinned = records.filter((record) => pinnedSet.has(record.session.id))
  const remaining = records.filter((record) => !pinnedSet.has(record.session.id))
  const now = new Date()
  const today = localDay(now)
  const yesterday = localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))

  const day = (record: HomeSessionRecord) =>
    localDay(new Date(record.session.time.updated ?? record.session.time.created))

  const todaySessions = remaining.filter((record) => day(record) === today)
  const yesterdaySessions = remaining.filter((record) => day(record) === yesterday)
  const olderSessions = remaining.filter((record) => day(record) !== today && day(record) !== yesterday)

  const olderTitle =
    todaySessions.length === 0 && yesterdaySessions.length === 0
      ? language.t("sidebar.project.recentSessions")
      : language.t("home.sessions.group.older")

  return [
    { id: "pinned" as const, title: language.t("home.sessions.group.pinned"), sessions: pinned },
    { id: "today" as const, title: language.t("home.sessions.group.today"), sessions: todaySessions },
    { id: "yesterday" as const, title: language.t("home.sessions.group.yesterday"), sessions: yesterdaySessions },
    { id: "older" as const, title: olderTitle, sessions: olderSessions },
  ].filter((group) => group.sessions.length > 0)
}

export type HomeSessionsController = ReturnType<typeof createHomeSessionsController>

export function HomeSessionStatusController(props: {
  server: ServerConnection.Key
  record: HomeSessionRecord
  isOpenTab: (record: HomeSessionRecord) => boolean
  render: (state: { unread: Accessor<boolean>; loading: Accessor<boolean>; open: Accessor<boolean> }) => JSX.Element
}) {
  const avatar = useSessionTabAvatarState(
    () => props.server,
    () => props.record.session.id,
    () => true,
    // Home rows can come from the fetched index before the session is loaded.
    () => props.record.session,
  )

  return props.render({
    unread: avatar.unread,
    loading: avatar.loading,
    open: () => props.isOpenTab(props.record),
  })
}
