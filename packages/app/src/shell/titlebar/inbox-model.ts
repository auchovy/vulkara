import { isSessionNotFoundError, type SessionInfo } from "@vulkara/client/promise"
import { useQueries, useQueryClient } from "@tanstack/solid-query"
import { createStore } from "solid-js/store"
import { createEffect, createMemo, onCleanup, startTransition } from "solid-js"
import { useGlobal, type ServerCtx } from "@/runtime/server/runtime"
import { ServerConnection, useServers } from "@/runtime/server/registry"
import { canUseServer } from "@/runtime/server/health-machine"
import { useLanguage } from "@/runtime/i18n/language"
import { projectSettingsKey, useSettings } from "@/settings/model"
import { useCurrentRoute } from "@/shell/state/layout"
import { useTabs } from "@/shell/tabs/tabs"
import { sessionBusy, sessionRequests, type SessionRequests } from "@/shell/layout/project-avatar-state"
import { pathKey } from "@/workspaces/path-key"
import { parseHomeSessionIndex } from "@/home/sessions/index"
import { sessionFormRequest, sessionPermissionRequest, sessionTreeIDs } from "@/session/requests/session-request-tree"
import { notifySessionTabsRemoved } from "./session-events"
import { errorMessage } from "@/shell/layout/helpers"
import { showToast } from "@/shell/notifications/toast"
import { workingSince } from "./inbox-working"

// Keep the immutable result opaque so Solid Query does not recursively unwrap every session.
const selectSessions = (sessions: SessionInfo[]) => () => sessions

// Paging appends to what is already shown, so a session that came back in two pages keeps one row.
const mergeSessions = (current: SessionInfo[], next: SessionInfo[]) => [
  ...new Map([...current, ...next].map((session) => [session.id, session] as const)).values(),
]

// Branch lookups each run git on the server, so load them a few at a time.
const BRANCH_BATCH = 4

// Root sessions fetched per page.
const INDEX_LIMIT = 50

// The index excludes archived sessions, so a view that lists them loads the newest archived ones separately.
const ARCHIVED_LIMIT = 50

export type InboxStatus = "approval" | "input" | "working" | "failed" | "done" | "ready"

export type InboxEntry = {
  key: string
  conn: ServerConnection.Any
  server: ServerConnection.Key
  ctx: ServerCtx
  session: SessionInfo
  status: InboxStatus
  since: number | undefined
}

/**
 * Root sessions across every visible server with the state a person acts on: waiting for an answer, working,
 * finished and unread, or read. Home and the experimental Inbox sidebar list them; only the sidebar loads archived
 * sessions.
 */
export function createSessionInbox(options: { archived?: boolean } = {}) {
  const global = useGlobal()
  const servers = useServers()
  const settings = useSettings()
  const route = useCurrentRoute()
  const tabs = useTabs()
  const language = useLanguage()
  const queryClient = useQueryClient()

  const [clock, setClock] = createStore({ second: Date.now(), minute: Date.now() })
  const timer = setInterval(() => setClock("minute", Date.now()), 60_000)
  onCleanup(() => clearInterval(timer))

  const [requestTimes, setRequestTimes] = createStore<Record<string, number | undefined>>({})

  // A server that rejects our credentials has no controller, so it lists nothing until it signs in again.
  const connections = createMemo(() =>
    servers.visible.flatMap((conn) => {
      const ctx = global.serverCtx(ServerConnection.key(conn))

      return ctx ? [{ conn, ctx }] : []
    }),
  )

  // Sessions loaded past the first page, and where the next page starts, per server.
  const [pages, setPages] = createStore<Record<string, SessionInfo[] | undefined>>({})

  const [paging, setPaging] = createStore<{
    cursor: Record<string, string | undefined>
    loading: Record<string, boolean>
  }>({ cursor: {}, loading: {} })

  // The inbox stays mounted and rarely refetches the index, so drop sessions the server no longer has.
  const forget = (conn: ServerConnection.Any, sessionID: string) => {
    queryClient.setQueryData<SessionInfo[]>(["inbox-sessions", conn], (current) =>
      current?.filter((session) => session.id !== sessionID),
    )
    setPages(ServerConnection.key(conn), (current) => current?.filter((session) => session.id !== sessionID))
    queryClient.setQueryData<SessionInfo[]>(["inbox-archived-sessions", conn], (current) =>
      current?.filter((session) => session.id !== sessionID),
    )
  }

  createEffect(() => {
    connections().forEach((item) => {
      onCleanup(item.ctx.data.on("session.deleted", (event) => forget(item.conn, event.data.sessionID)))
      // Trash leaves every list too; another window's delete must not linger here until the next refetch.
      onCleanup(item.ctx.data.on("session.trashed", (event) => forget(item.conn, event.data.sessionID)))
      const server = ServerConnection.key(item.conn)

      // Request snapshots have no timestamp; live events let newly waiting rows show their actual waiting age.
      onCleanup(
        item.ctx.data.on("permission.asked", (event) => setRequestTimes(`${server}\0${event.data.id}`, event.created)),
      )
      onCleanup(
        item.ctx.data.on("form.created", (event) => setRequestTimes(`${server}\0${event.data.form.id}`, event.created)),
      )
      onCleanup(
        item.ctx.data.on("permission.replied", (event) =>
          setRequestTimes(`${server}\0${event.data.requestID}`, undefined),
        ),
      )
      onCleanup(item.ctx.data.on("form.replied", (event) => setRequestTimes(`${server}\0${event.data.id}`, undefined)))
      onCleanup(
        item.ctx.data.on("form.cancelled", (event) => setRequestTimes(`${server}\0${event.data.id}`, undefined)),
      )
    })
  })

  // Keep this cache separate from Home's paginated index so changing interface modes cannot reuse a partial index.
  // One page of the newest root sessions: what needs a person is recent, and paging the whole history first made the
  // first paint wait on every session the server has. `cursor.next` is kept so scrolling can ask for the next page.
  const queries = useQueries(() => ({
    queries: connections().map((item) => ({
      queryKey: ["inbox-sessions", item.conn] as const,
      enabled: item.ctx.sdk.connection.status() === "connected",
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        // PMT [270102]: 收件箱首批列表在服务端排除 btw 隔离会话。
        const response = await item.ctx.sdk.api.session.list(
          { limit: INDEX_LIMIT, order: "desc", subagent: false, archived: false, btw: false },
          { signal },
        )

        setPaging("cursor", ServerConnection.key(item.conn), response.cursor?.next ?? undefined)
        // A refetch starts the index over, so the pages loaded past the first one no longer apply.
        setPages(ServerConnection.key(item.conn), () => undefined)

        return parseHomeSessionIndex(response.data)
      },
      retry: false,
      staleTime: 30_000,
      refetchOnMount: true,
      refetchOnReconnect: true,
      select: selectSessions,
    })),
  }))

  const archivedQueries = useQueries(() => ({
    queries: connections().map((item) => ({
      queryKey: ["inbox-archived-sessions", item.conn] as const,
      enabled: !!options.archived && item.ctx.sdk.connection.status() === "connected",
      // PMT [270102]: 收件箱归档列表在服务端排除 btw 隔离会话。
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        item.ctx.sdk.api.session
          .list({ limit: ARCHIVED_LIMIT, order: "desc", subagent: false, archived: true, btw: false }, { signal })
          .then((response) => response.data),
      retry: false,
      staleTime: 30_000,
      refetchOnMount: true,
      refetchOnReconnect: true,
      select: selectSessions,
    })),
  }))

  const entries = createMemo(() =>
    connections()
      .flatMap((item, index) => {
        const data = item.ctx.data
        const notification = item.ctx.notification.session
        const server = ServerConnection.key(item.conn)

        // A subagent has no row of its own, so its work belongs to the root that displays it. A plain
        // child session is listed beside its parent, and lending its work to the parent made the
        // parent spin while the session that was actually running showed nothing.
        const known = new Map(data.session.list().map((session) => [session.id, session] as const))

        const busy = new Set(
          [...known.keys(), ...data.session.active()].flatMap((id) => {
            if (!sessionBusy(data, id)) return []
            const session = known.get(id)

            return [session === undefined || session.subagent ? data.session.root(id) : id]
          }),
        )

        const status = (session: SessionInfo, requests: SessionRequests): InboxStatus => {
          if (requests.permission) return "approval"

          if (requests.form) return "input"

          if (busy.has(session.id)) return "working"

          if (!notification.unread(session.id, session)) return "ready"

          return session.outcome === "failed" ? "failed" : "done"
        }

        // A waiting session ages from the request it shows, not from one auto-approve still answers.
        const since = (value: InboxStatus, session: SessionInfo, requests: SessionRequests) => {
          if (value === "working") return workingSince(session)

          if (!inboxBusy(value)) return session.time.idle ?? session.time.updated

          const request = value === "approval" ? requests.permission : requests.form

          return (request && requestTimes[`${server}\0${request.id}`]) ?? workingSince(session) ?? session.time.updated
        }

        // Locally known sessions come last so live archive and unarchive events win over cached indexes.
        const sessions = new Map(
          [
            ...(queries[index]?.data?.() ?? []),
            ...(pages[server] ?? []),
            ...(options.archived ? (archivedQueries[index]?.data?.() ?? []) : []),
            ...data.session.list(),
          ].map((session) => [session.id, session] as const),
        )

        return data.session
          .apply([...sessions.values()].filter((session) => !session.subagent))
          .map((session): InboxEntry => {
            const project = projectSettingsKey(item.ctx.sdk.scope, session.projectID)
            const requests = sessionRequests(item.ctx, session.id, true, settings.permissions.autoApproves(project))
            const value = status(session, requests)

            return {
              key: `${server}\0${session.id}`,
              conn: item.conn,
              server,
              ctx: item.ctx,
              session,
              status: value,
              since: since(value, session, requests),
            }
          })
      })
      .toSorted((a, b) => b.session.time.updated - a.session.time.updated),
  )

  const hasWorking = createMemo(() => entries().some((entry) => entry.status === "working"))

  createEffect(() => {
    if (!hasWorking()) return
    setClock("second", Date.now())
    const interval = setInterval(() => setClock("second", Date.now()), 1_000)

    onCleanup(() => clearInterval(interval))
  })

  // The index can arrive before the active-session snapshot. Check unfinished runs too so pending requests
  // settle before the first paint.
  const [requests, setRequests] = createStore<{ checked: Record<string, true> }>({ checked: {} })

  createEffect(() => {
    entries().forEach((entry) => {
      if ((entry.status !== "working" && workingSince(entry.session) === undefined) || requests.checked[entry.key])
        return
      void Promise.allSettled([
        entry.ctx.data.session.permission.sync(entry.session.id),
        entry.ctx.data.session.form.sync(entry.session.id),
      ]).then(() => setRequests("checked", entry.key, true))
    })
  })

  // Settled once every reachable server answered the index and every working root's requests loaded. A server that
  // never connects or fails its health check does not hold the screen.
  // Once settled it stays settled, so a session starting later never blanks the screen again.
  const settled = createMemo(
    (previous: boolean) =>
      previous ||
      (servers.hydrated() &&
        connections().every((item, index) => {
          if (!canUseServer(global.servers.health[ServerConnection.key(item.conn)])) return true

          return !!queries[index]?.isSuccess || !!queries[index]?.isError
        }) &&
        entries().every(
          (entry) =>
            (entry.status !== "working" && workingSince(entry.session) === undefined) || !!requests.checked[entry.key],
        )),
    false,
  )

  // Rows are keyed by stable strings so live session updates do not remount them.
  const byKey = createMemo(() => new Map(entries().map((entry) => [entry.key, entry])))

  const selected = (entry: InboxEntry) => {
    const current = route()

    if (current.type !== "session" || current.server !== entry.server) return false

    return (
      current.sessionId === entry.session.id ||
      entry.ctx.data.session.root(current.sessionId) === entry.session.id
    )
  }

  // Git info is not stored on the session, so load it for the rows a view shows and mark each location settled once
  // its load ends.
  const [vcs, setVcs] = createStore<{ settled: Record<string, true> }>({ settled: {} })
  const queued = new Set<string>()
  const queue: InboxEntry[] = []
  const drain = { running: false }

  const run = async () => {
    if (drain.running) return
    drain.running = true

    while (queue.length) {
      await Promise.all(
        queue.splice(0, BRANCH_BATCH).map((entry) => {
          const location = entry.ctx.data.location

          return (location.info(entry.session.location) ? Promise.resolve() : location.syncInfo(entry.session.location))
            .then(() => location.vcs.sync(entry.session.location))
            .catch(() => undefined)
            .then(() => setVcs("settled", locationKey(entry), true))
        }),
      )
    }

    drain.running = false
  }

  const loadBranches = (list: InboxEntry[]) => {
    list.forEach((entry) => {
      const key = locationKey(entry)

      if (queued.has(key)) return

      queued.add(key)
      queue.push(entry)
    })
    void run()
  }

  const open = (entry: InboxEntry) => {
    const directory = entry.ctx.projects.forSession(entry.session)?.worktree ?? entry.session.location.directory
    void entry.ctx.data.session.message.sync(entry.session.id).catch((error) => {
      if (isSessionNotFoundError(error)) forget(entry.conn, entry.session.id)
    })
    void startTransition(() => {
      tabs.select(tabs.addSessionTab({ server: entry.server, sessionId: entry.session.id }))
      entry.ctx.data.session.remember(entry.session)
      entry.ctx.projects.touch(directory)
    })
  }

  const requestFailed = (cause: unknown) =>
    showToast({
      title: language.t("common.requestFailed"),
      description: errorMessage(cause, language.t("common.requestFailed")),
    })

  // Move the session between the cached indexes so it changes section before either refetches.
  const move = (entry: InboxEntry, archivedAt: number | undefined) => {
    const session = { ...entry.session, time: { ...entry.session.time, archived: archivedAt } }

    forget(entry.conn, entry.session.id)
    queryClient.setQueryData<SessionInfo[]>(
      [archivedAt === undefined ? "inbox-sessions" : "inbox-archived-sessions", entry.conn],
      (current) => current && [session, ...current],
    )
    // Home keeps its own index, so archiving from any other list has to prune it and unarchiving has to reload the
    // page that archiving took the session out of.
    void queryClient.invalidateQueries({ queryKey: ["home-sessions", entry.conn], exact: true })
  }

  // The pending request anywhere in the session's family, for views that answer it inline.
  const family = (entry: InboxEntry) =>
    [...new Set([entry.session.id, ...entry.ctx.data.session.family(entry.session.id)])].flatMap((id) => {
      const info = entry.ctx.data.session.get(id)

      return info ? [info] : []
    })

  // The index loads one page at a time; a list that scrolls past what is loaded asks for the next one.
  const loadMore = (server?: ServerConnection.Key) => {
    const targets = connections().filter((item) => !server || ServerConnection.key(item.conn) === server)

    return Promise.allSettled(
      targets.map(async (item) => {
        const key = ServerConnection.key(item.conn)
        const cursor = paging.cursor[key]

        // A failed page keeps its cursor, so the next scroll retries it instead of skipping the rest.
        if (!cursor || paging.loading[key]) return

        setPaging("loading", key, true)

        // PMT [270102]: 收件箱翻页同样在服务端排除 btw 隔离会话。
        const response = await item.ctx.sdk.api.session
          .list({ limit: INDEX_LIMIT, order: "desc", subagent: false, btw: false, cursor })
          .catch(() => undefined)

        setPaging("loading", key, false)

        if (!response) return

        setPages(key, (current) => mergeSessions(current ?? [], parseHomeSessionIndex(response.data)))
        setPaging("cursor", key, response.cursor?.next ?? undefined)
      }),
    )
  }

  return {
    now: (status: InboxStatus) => (status === "working" ? clock.second : clock.minute),
    entries,
    /** The first load has not settled: lists would still move or claim nothing needs you. */
    loading: () => !settled(),
    /** Appends the next page for every visible server, or only the one asked for. */
    loadMore,
    /** Whether any server still has a page after the ones already loaded. */
    hasMore: (server: ServerConnection.Key) => !!paging.cursor[server],
    byKey,
    selected,
    open,
    loadBranches,
    branchLoading: (entry: InboxEntry) =>
      !vcs.settled[locationKey(entry)] && !entry.ctx.data.location.vcs.info(entry.session.location),
    branch: (entry: InboxEntry) =>
      entry.ctx.data.location.vcs.info(entry.session.location)?.branch.current ?? undefined,
    inWorktree: inboxInWorktree,
    permission: (entry: InboxEntry) =>
      sessionPermissionRequest(family(entry), entry.ctx.data.session.permission.list, entry.session.id),
    form: (entry: InboxEntry) => sessionFormRequest(family(entry), entry.ctx.data.session.form.list, entry.session.id),
    decide: (entry: InboxEntry, decision: "once" | "always" | "reject") => {
      const request = sessionPermissionRequest(family(entry), entry.ctx.data.session.permission.list, entry.session.id)

      if (!request) return
      // The data store's reply drops the request at once, so the row leaves Needs you without waiting for an event.
      void entry.ctx.data.session.permission
        .reply({ sessionID: request.sessionID, requestID: request.id, decision })
        .catch(requestFailed)
    },
    // Marking viewed reads the loaded session, and rows from the index usually are not loaded, so load it first.
    markViewed: (entry: InboxEntry) => {
      if (!entry.ctx.data.session.get(entry.session.id)) entry.ctx.data.session.remember(entry.session)
      entry.ctx.notification.session.markViewed(entry.session.id)
    },
    archive: (entry: InboxEntry) =>
      entry.ctx.sdk.api.session
        .update({ sessionID: entry.session.id, archived: true })
        .then(() => {
          move(entry, Date.now())
          notifySessionTabsRemoved({
            server: entry.server,
            directory: entry.session.location.directory,
            sessionIDs: [entry.session.id],
          })
        })
        .catch(requestFailed),
    unarchive: (entry: InboxEntry) =>
      entry.ctx.sdk.api.session
        .update({ sessionID: entry.session.id, archived: false })
        .then(() => move(entry, undefined))
        .catch(requestFailed),
    // Dragging a row into another project folder moves the session to that project's directory.
    relocate: (entry: InboxEntry, target: { directory: string; projectID?: string }) =>
      entry.ctx.sdk.api.session
        .move({ sessionID: entry.session.id, directory: target.directory })
        .then(() => {
          const patch = (sessions?: SessionInfo[]) =>
            sessions?.map((item) =>
              item.id === entry.session.id
                ? {
                    ...item,
                    location: { ...item.location, directory: target.directory },
                    projectID: target.projectID ?? item.projectID,
                  }
                : item,
            )

          queryClient.setQueryData<SessionInfo[]>(["inbox-sessions", entry.conn], patch)
          queryClient.setQueryData<SessionInfo[]>(["inbox-archived-sessions", entry.conn], patch)
        })
        .catch((cause) =>
          showToast({
            title: language.t("session.location.moveFailed"),
            description: errorMessage(cause, language.t("session.location.moveFailed")),
          }),
        ),
    // Deleting moves the session to the trash: it leaves every list now, and the server deletes it for good after
    // seven days unless it is restored first.
    trash: (entry: InboxEntry) => {
      const ids = sessionTreeIDs(entry.ctx.data.session.list(), entry.session.id)

      return entry.ctx.data.session
        .trash(entry.session.id)
        .then(() => {
          forget(entry.conn, entry.session.id)
          notifySessionTabsRemoved({
            server: entry.server,
            directory: entry.session.location.directory,
            sessionIDs: ids,
          })
        })
        .catch((cause) =>
          showToast({
            title: language.t("session.delete.failed.title"),
            description: errorMessage(cause, language.t("session.delete.failed.title")),
          }),
        )
    },
  }
}

export type SessionInbox = ReturnType<typeof createSessionInbox>

export function inboxArchived(entry: InboxEntry) {
  return entry.session.time.archived !== undefined
}

export function inboxBusy(status: InboxStatus) {
  return status === "working" || status === "approval" || status === "input"
}

function locationKey(entry: InboxEntry) {
  return `${entry.server}\0${pathKey(entry.session.location.directory)}`
}

export function inboxInWorktree(entry: InboxEntry) {
  const root = entry.ctx.projects.forSession(entry.session)?.worktree

  return !!root && pathKey(root) !== pathKey(entry.session.location.directory)
}
