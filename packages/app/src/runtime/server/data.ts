import type { Data } from "@vulkara/client/solid"
// PMT [270102]: 主工作区会话数据过滤 btw 隔离会话。
import { excludeBtwSessions } from "@/btw-session"
import { isSessionNotFoundError, type VulkaraEvent, type SessionInfo } from "@vulkara/client/promise"
import { onCleanup } from "solid-js"
import { createStore } from "solid-js/store"
import { uuid } from "@vulkara/util/uuid"

type SessionMutation = { readonly id: string; readonly type: "remove"; readonly sessionID: string }

const REMOVED_SESSION_LIMIT = 512

// The events on which the server advances a session's `time.updated` to the event's time.
const SESSION_ACTIVITY = [
  "session.inbox.enqueued",
  "session.step.started",
  "session.step.ended",
  "session.step.failed",
  "session.renamed",
  "session.agent.selected",
  "session.model.selected",
  "session.metadata.updated",
  "session.permissions",
  "session.moved",
  "session.archived",
  "session.unarchived",
  "session.revert.staged",
  "session.revert.cleared",
  "session.revert.committed",
] satisfies VulkaraEvent["type"][]

type TerminalIdle = { readonly idle: number; readonly outcome: "succeeded" | "failed" | "interrupted" }

export function createDesktopData(input: {
  data: Data
  remove: (sessionID: string) => Promise<void>
  trash: (sessionID: string) => Promise<void>
}) {
  const mutation = createSessionMutations({ remove: input.remove, trash: input.trash })
  const [activity, setActivity] = createStore<Record<string, number | undefined>>({})
  // The projected idle watermark of each session's newest terminal execution, so a cached list (the Home index)
  // shows the unread dot and re-sorts at the end of a reply before its session is loaded or refetched.
  const [terminal, setTerminal] = createStore<Record<string, TerminalIdle | undefined>>({})

  const forget = (sessionID: string) => {
    setActivity(sessionID, undefined)
    setTerminal(sessionID, undefined)
  }

  onCleanup(
    input.data.on("session.deleted", (event) => {
      forget(event.data.sessionID)
      mutation.deleted(event.data.sessionID)
    }),
  )
  // Trash hides a session the same way a delete does, but the row stays on the server: restoring clears the
  // hidden mark instead of the session being gone for good.
  onCleanup(
    input.data.on("session.trashed", (event) => {
      forget(event.data.sessionID)
      mutation.deleted(event.data.sessionID)
    }),
  )
  onCleanup(input.data.on("session.restored", (event) => mutation.restored(event.data.sessionID)))

  // Lists loaded earlier (the Home index, the live store, search results) learn each session's newer
  // `time.updated` from its events, so they rank sessions in the server's order without reloading.
  SESSION_ACTIVITY.forEach((type) =>
    onCleanup(
      input.data.on(type, (event) => {
        if (event.created > (activity[event.data.sessionID] ?? 0)) setActivity(event.data.sessionID, event.created)
      }),
    ),
  )

  // A terminal execution advances the server's idle and updated stamps. Mirror both here; a shutdown interruption
  // leaves the run unsettled and moves nothing.
  const recordTerminal = (sessionID: string, created: number, outcome: TerminalIdle["outcome"]) => {
    const previous = terminal[sessionID]?.idle
    const idle = previous === undefined ? created : Math.max(created, previous + 1)

    if (created > (activity[sessionID] ?? 0)) setActivity(sessionID, created)

    if (terminal[sessionID]?.idle !== idle || terminal[sessionID]?.outcome !== outcome) {
      setTerminal(sessionID, { idle, outcome })
    }
  }

  onCleanup(
    input.data.on("session.execution.succeeded", (event) =>
      recordTerminal(event.data.sessionID, event.created, "succeeded"),
    ),
  )
  onCleanup(
    input.data.on("session.execution.failed", (event) =>
      recordTerminal(event.data.sessionID, event.created, "failed"),
    ),
  )
  onCleanup(
    input.data.on("session.execution.interrupted", (event) => {
      if (event.data.reason === "shutdown") return
      recordTerminal(event.data.sessionID, event.created, "interrupted")
    }),
  )

  const apply = (sessions: readonly SessionInfo[], options?: { activity?: boolean }) =>
    mutation.apply(sessions).map((session) => {
      if (options?.activity === false) return session

      const updated = activity[session.id]
      const terminalIdle = terminal[session.id]
      const previousIdle = session.time.idle

      const idle =
        terminalIdle && (previousIdle === undefined || terminalIdle.idle > previousIdle)
          ? terminalIdle.idle
          : previousIdle

      const outcome = terminalIdle && idle === terminalIdle.idle ? terminalIdle.outcome : session.outcome
      const nextUpdated = updated && updated > session.time.updated ? updated : session.time.updated

      if (nextUpdated === session.time.updated && idle === previousIdle && outcome === session.outcome)
        return session

      const time = { ...session.time, updated: nextUpdated }

      if (idle !== undefined) time.idle = idle

      return { ...session, outcome, time }
    })

  return {
    ...input.data,
    session: {
      ...input.data.session,
      // PMT [270102]: 主工作区的本地会话列表排除 btw 隔离会话。
      list: () => excludeBtwSessions(apply(input.data.session.list())),
      apply,
      remove: (sessionID: string) =>
        mutation.remove(sessionID).then(() => {
          forget(sessionID)
          input.data.session.forget(sessionID)
        }),
      trash: (sessionID: string) =>
        mutation.trash(sessionID).then(() => {
          forget(sessionID)
        }),
    },
  }
}

export function createSessionMutations(actions: {
  remove: (sessionID: string) => Promise<void>
  trash: (sessionID: string) => Promise<void>
}) {
  const [store, setStore] = createStore<{ session: SessionMutation[] }>({ session: [] })

  const clear = (id: string) => {
    setStore("session", (current) => current.filter((mutation) => mutation.id !== id))
  }

  const append = (current: readonly SessionMutation[], next: SessionMutation) =>
    [...current.filter((mutation) => mutation.sessionID !== next.sessionID), next].slice(-REMOVED_SESSION_LIMIT)

  // A trashed session is hidden but still on the server, so the hidden mark must be clearable when it comes back.
  const hide = (request: (sessionID: string) => Promise<void>, sessionID: string) => {
    const mutation = { id: uuid(), type: "remove" as const, sessionID }
    setStore("session", (current) => append(current, mutation))

    return Promise.resolve()
      .then(() => request(sessionID))
      .catch((error) => {
        if (isSessionNotFoundError(error)) return

        clear(mutation.id)
        throw error
      })
  }

  return {
    apply(sessions: readonly SessionInfo[]) {
      const removed = new Set(
        store.session.flatMap((mutation) => (mutation.type === "remove" ? [mutation.sessionID] : [])),
      )

      return removed.size === 0 ? [...sessions] : sessions.filter((session) => !removed.has(session.id))
    },
    remove: (sessionID: string) => hide(actions.remove, sessionID),
    trash: (sessionID: string) => hide(actions.trash, sessionID),
    // Keep the deleted session hidden: cached lists such as the Home index still hold it until they refetch.
    deleted(sessionID: string) {
      setStore("session", (current) => append(current, { id: uuid(), type: "remove", sessionID }))
    },
    restored(sessionID: string) {
      setStore("session", (current) => current.filter((mutation) => mutation.sessionID !== sessionID))
    },
  }
}
