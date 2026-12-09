import type { SessionMessageInfo } from "@vulkara/client/promise"
import { ConfirmDialog } from "@vulkara/ui/confirm-dialog"
import { useNavigate } from "@solidjs/router"
import { createEffect, createMemo, on, type Accessor } from "solid-js"
import { createStore } from "solid-js/store"
import { Option, Predicate, Schema } from "effect"
import { notifySessionTabsRemoved } from "@/shell/titlebar/session-events"
import { useDialog } from "@vulkara/ui/context/dialog"
import { useLanguage } from "@/runtime/i18n/language"
import { useSettings } from "@/settings/model"
import { useWorkspaceLocation } from "@/workspaces/location"
import { useTabs } from "@/shell/tabs/tabs"
import type { SessionModel } from "@/session/model"
import { sessionTreeIDs } from "@/session/requests/session-request-tree"
import { useServerSDK } from "@/runtime/server/client"
import { sessionHref } from "@/shell/routes/session"
import { sessionTitle } from "@/session/title"
import { fetchSessionExport, saveSessionExport, sessionExportFilename } from "@/session/commands/export"
import { showToast } from "@/shell/notifications/toast"
import { usePlatform } from "@/runtime/platform/platform"
import { applyTimelineMessageHandoff, timelineChildTitle, visibleTimelineMessages } from "./controller-projection"
import { createTimelineProjection } from "./projection"
import { useServer } from "@/runtime/server/current"
import { getSessionMessageHandoff } from "@/session/handoff"
import type { ReasoningMode } from "@vulkara/session-ui/timeline/projection"
import { timelinePresets } from "@vulkara/session-ui/timeline/detail"

const emptyMessages: SessionMessageInfo[] = []

const decodeErrorData = Schema.decodeUnknownOption(Schema.Struct({ data: Schema.Struct({ message: Schema.String }) }))

const taskDescription = (message: SessionMessageInfo, sessionID: string): string | undefined => {
  if (message.type !== "assistant") return

  const tool = message.content.findLast((item) => {
    if (item.type !== "tool" || (item.name !== "task" && item.name !== "subagent")) return false

    const metadata =
      item.state.status === "running" || item.state.status === "completed" ? item.state.metadata : undefined

    return metadata?.sessionId === sessionID || metadata?.sessionID === sessionID
  })

  if (tool?.type !== "tool") return
  const input = Predicate.isString(tool.state.input) ? undefined : tool.state.input
  const value = input?.description

  if (Predicate.isString(value) && value) return value

  return undefined
}

export type TimelineSessionSource = {
  identity: Pick<SessionModel["identity"], "params" | "sessionID" | "sessionKey">
  data: Pick<SessionModel["data"], "info" | "parent" | "parentID" | "status">
  history: Pick<SessionModel["history"], "messages">
  view: Pick<SessionModel["view"], "clearedAt">
}

export function createTimelineController(input: { session: TimelineSessionSource; active: Accessor<boolean> }) {
  const navigate = useNavigate()
  const sdk = useWorkspaceLocation()
  const serverSDK = useServerSDK()
  const server = useServer()
  const data = server.ctx.data
  const settings = useSettings()
  const tabs = useTabs()
  const dialog = useDialog()
  const language = useLanguage()
  const platform = usePlatform()

  // Pending inputs hold with the history while the view is detached, so a hidden view never shows one against
  // history it has not caught up with.
  const pendingItems = createMemo<{ value: ReturnType<typeof data.session.pending.list> } | undefined>(
    (previous) => {
      if (previous && !input.active()) return previous
      const id = input.session.identity.sessionID()

      return { value: id ? data.session.pending.list(id) : [] }
    },
    undefined,
    { equals: (previous, next) => previous?.value === next?.value },
  )

  const pendingList = () => pendingItems()!.value

  const visibleMessages = createMemo(() =>
    visibleTimelineMessages(
      input.session.history.messages(),
      pendingList(),
      input.session.data.info()?.revert?.messageID,
    ),
  )

  // A handoff projects after visibility: its prompt commits any staged revert, so the boundary does not hide it.
  const projectedMessages = createMemo(() =>
    applyTimelineMessageHandoff(
      visibleMessages(),
      getSessionMessageHandoff(input.session.identity.sessionKey()),
      input.session.data.info(),
    ),
  )

  // Clearing the screen hides the rendered transcript up to a boundary while the session keeps its full history.
  const displayedMessages = createMemo(() => {
    const boundary = input.session.view.clearedAt()
    const messages = projectedMessages()

    if (boundary === undefined) return messages

    return messages.filter((message) => message.time.created > boundary)
  })

  // Inputs that wait behind the active turn. A starting steer opens the next turn instead, so the turn before it
  // stays finished, as it will once the steer is delivered.
  const pendingInputIDs = createMemo(() => {
    const id = input.session.identity.sessionID()

    if (!id) return new Set<string>()

    return new Set(
      pendingList().flatMap((item) =>
        (item.type === "user" &&
          item.delivery === "steer" &&
          data.session.pending.status(id, item.id) !== "starting") ||
        item.type === "synthetic"
          ? [item.id]
          : [],
      ),
    )
  })

  const queuedCompactionIDs = createMemo(() =>
    pendingList().flatMap((item) => (item.type === "compaction" ? [item.id] : [])),
  )

  const titleValue = createMemo(() => input.session.data.info()?.title)
  const titleLabel = createMemo(() => sessionTitle(titleValue()) ?? language.t("session.tab.session"))

  const parentMessages = createMemo(() => {
    const id = input.session.data.parentID()

    return id ? data.session.message.list(id) : emptyMessages
  })

  const parentTitle = createMemo(
    () => sessionTitle(input.session.data.parent()?.title) ?? language.t("session.tab.session"),
  )

  const childTaskDescription = createMemo(() => {
    const id = input.session.identity.sessionID()

    if (!id) return undefined

    return parentMessages()
      .map((message) => taskDescription(message, id))
      .findLast((value): value is string => !!value)
  })

  const childTitle = createMemo(() => {
    return timelineChildTitle({
      parentID: input.session.data.parentID(),
      taskDescription: childTaskDescription(),
      title: titleLabel(),
      fallback: language.t("session.tab.session"),
    })
  })

  const showHeader = createMemo(() => !!input.session.identity.sessionID())

  const timelineDetail = () => timelinePresets.find((preset) => preset.id === "text-only")!.value
  const reasoningMode = (): ReasoningMode => "hidden"
  const shellToolPartsExpanded = () => false
  const editToolPartsExpanded = () => false

  const projection = createTimelineProjection({
    sessionMessages: displayedMessages,
    status: input.session.data.status,
    reasoningMode,
    shellToolDefaultOpen: shellToolPartsExpanded,
    editToolDefaultOpen: editToolPartsExpanded,
    timelineDetail,
    pendingInputIDs,
    queuedCompactionIDs,
    turnDiffs: () => false,
  })

  const [pending, setPending] = createStore({ rename: false })

  const errorMessage = (cause: unknown) =>
    Option.match(decodeErrorData(cause), {
      onSome: (error) => error.data.message,
      onNone: () => (cause instanceof Error ? cause.message : language.t("common.requestFailed")),
    })

  const rename = async (title: string) => {
    const id = input.session.identity.sessionID()

    if (!id || pending.rename) return false
    const next = title.trim()

    if (!next || next === (titleLabel() ?? "")) return true
    setPending("rename", true)

    const success = await serverSDK.api.session
      .update({ sessionID: id, title: next })
      .then(() => true)
      .catch((error) => {
        showToast({ title: language.t("common.requestFailed"), description: errorMessage(error) })

        return false
      })

    setPending("rename", false)

    if (!success) return false
    const current = data.session.get(id)

    if (current) data.session.remember({ ...current, title: next })

    return true
  }

  const href = (id: string) => sessionHref(server.key, id)

  const navigateAfterRemoval = (id: string, parent?: string, next?: string) => {
    if (input.session.identity.params.id !== id) return

    if (parent) return navigate(href(parent))

    if (next) return navigate(href(next))

    return tabs.newDraft({ server: server.key, directory: sdk().directory })
  }

  const exportSession = async (id: string) => {
    try {
      const data = await fetchSessionExport({ sessionID: id, api: serverSDK.api })
      const filename = sessionExportFilename(data.info)

      if (!(await saveSessionExport(filename, data, platform))) return
      showToast({
        variant: "success",
        icon: "circle-check",
        title: language.t("toast.session.export.success.title"),
        description: language.t("toast.session.export.success.description", { filename }),
      })
    } catch (error) {
      showToast({
        variant: "error",
        title: language.t("toast.session.export.failed.title"),
        description: error instanceof Error ? error.message : language.t("toast.session.export.failed.description"),
      })
    }
  }

  const remove = async (id: string) => {
    const session = data.session.get(id)

    if (!session) return false
    const sessions = data.session.list().filter((item) => !item.subagent && !item.time?.archived)
    const index = sessions.findIndex((item) => item.id === id)
    const next = index === -1 ? undefined : (sessions[index + 1] ?? sessions[index - 1])
    const removed = sessionTreeIDs(data.session.list(), id)

    const success = await data.session
      .remove(id)
      .then(() => true)
      .catch((error) => {
        showToast({ title: language.t("session.delete.failed.title"), description: errorMessage(error) })

        return false
      })

    if (!success) return false
    void navigateAfterRemoval(id, session.parentID, next?.id)
    notifySessionTabsRemoved({ server: server.key, directory: sdk().directory, sessionIDs: removed })

    return true
  }

  createEffect(
    on(
      () => [input.session.data.parentID(), childTaskDescription()] as const,
      ([id, description]) => {
        if (!id || description || data.session.message.list(id).length > 0) return
        void Promise.all([data.session.sync(id), data.session.message.sync(id)])
      },
      { defer: true },
    ),
  )

  return {
    data: {
      sessionKey: input.session.identity.sessionKey,
      sessionID: input.session.identity.sessionID,
      status: input.session.data.status,
      titleValue,
      titleLabel,
      parentID: input.session.data.parentID,
      parentTitle,
      childTitle,
      showHeader,
      projection,
      messages: displayedMessages,
      pendingInputIDs,
      transcriptView: settings.general.transcriptView,
      collapseTiming: settings.general.collapseTiming,
      timelineDetail,
      reasoningMode,
      shellToolPartsExpanded,
      editToolPartsExpanded,
    },
    pending: {
      rename: () => pending.rename,
    },
    action: {
      rename,
      export: exportSession,
      showDelete: (id: string) => {
        const name = sessionTitle(data.session.get(id)?.title) ?? language.t("session.tab.session")
        const children = sessionTreeIDs(data.session.list(), id).length - 1

        return dialog.show(() => (
          <ConfirmDialog
            title={language.t("session.delete.title")}
            description={language.t("session.delete.confirm", { name })}
            details={children > 0 ? [language.plural("session.delete.details.sessions", children)] : undefined}
            confirmLabel={language.t("session.delete.button")}
            cancelLabel={language.t("common.cancel")}
            tone="danger"
            onConfirm={() => void remove(id)}
          />
        ))
      },
      navigateParent: () => {
        const id = input.session.data.parentID()

        if (id) navigate(href(id))
      },
    },
  }
}

export type TimelineController = ReturnType<typeof createTimelineController>
