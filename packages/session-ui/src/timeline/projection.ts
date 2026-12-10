import type {
  ModelRef,
  SessionMessageAssistant,
  SessionMessageIdle,
  SessionMessageInfo,
  SessionMessageShell,
  SessionMessageUser,
  SessionStatus,
} from "@vulkara/client/promise"
import { Effect, Option, Predicate, Schema } from "effect"
import { createComputed, createMemo, createSignal, mapArray, type Accessor } from "solid-js"
import { currentToolFailed } from "../message/current-tool-state"
import { TimelineRow, type PartGroup, type PartRef, type TimelineRowMap } from "./timeline-row"
import { timelineCategory, timelineNoticePlacement, timelineNoticeRequired, type TimelineDetail } from "./detail"
import {
  IDLE_TURN_PHASE,
  isInterruptedError,
  sameTurnPhase,
  transitionTurnPhase,
  viewTurnPhase,
  type TurnErrorInfo,
  type TurnPhase,
  type TurnPhaseEvent,
  type TurnThinkingPlacement,
} from "./turn-phase-machine"

export { TimelineRow, type PartGroup, type PartRef, type TimelineRowMap, type TurnPhase }

// Callers that decide how a settled turn reads need the same interruption test the projection uses.
export { isInterruptedError }

export type ReasoningMode = "hidden" | "compact" | "full"

type Notice = Exclude<SessionMessageInfo, { type: "user" | "assistant" | "shell" | "idle" }>

type FailedIdle = SessionMessageIdle & {
  outcome: "failed"
  error: NonNullable<SessionMessageIdle["error"]>
}

type Entry =
  | { type: "assistant"; message: SessionMessageAssistant }
  | { type: "notice"; message: Notice }
  | { type: "idle"; message: FailedIdle }
  | { type: "diff"; message: SessionMessageIdle; from: string; files: string[]; stats: TimelineRow.TurnDiffStat[] }

type Content = SessionMessageAssistant["content"][number]

type GroupRow = Extract<TimelineRow.TimelineRow, { _tag: "AssistantPart" }>

type PriorGroup = { index: number; row: GroupRow }

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))

const decodeString = Schema.decodeUnknownOption(Schema.String)

// A field of the wrong type decodes as absent, so one bad field does not discard its neighbours.
function lenient<S extends Schema.Top>(schema: S) {
  return Schema.optionalKey(schema.pipe(Schema.catchDecoding(() => Effect.succeedNone)))
}

const decodeLocalAgent = Schema.decodeUnknownOption(Schema.Struct({ agent: Schema.String }))

const decodeLocalModel = Schema.decodeUnknownOption(
  Schema.Struct({
    model: Schema.Struct({
      id: lenient(Schema.String),
      modelID: lenient(Schema.String),
      providerID: Schema.String,
      variant: lenient(Schema.String),
    }),
  }),
)

const decodeErrorEnvelope = Schema.decodeUnknownOption(
  Schema.Struct({ error: Schema.optionalKey(Schema.Unknown), message: lenient(Schema.String) }),
)

const decodeErrorDetails = Schema.decodeUnknownOption(
  Schema.Struct({ type: lenient(Schema.String), message: lenient(Schema.String), code: lenient(Schema.String) }),
)

export type TimelineProjectionInput = {
  sessionMessages: SessionMessageInfo[]
  status: SessionStatus
  reasoningMode: ReasoningMode
  shellToolDefaultOpen?: boolean
  editToolDefaultOpen?: boolean
  timelineDetail?: TimelineDetail
  pendingInputIDs?: ReadonlySet<string>
  queuedCompactionIDs?: readonly string[]
  turnDiffs?: boolean
  previousRows?: TimelineRow.TimelineRow[]
}

export function createTimelineProjection(input: TimelineProjectionInput) {
  const sessionMessageByID = new Map(input.sessionMessages.map((message) => [message.id, message] as const))

  const projection = Timeline.constructSessionMessageRows(
    input.sessionMessages,
    input.reasoningMode !== "hidden",
    input.status,
    input.pendingInputIDs,
    input.shellToolDefaultOpen ?? false,
    input.editToolDefaultOpen ?? false,
    undefined,
    input.timelineDetail,
    input.queuedCompactionIDs,
    input.turnDiffs,
  )

  const rows = reuseTimelineRows(input.previousRows, projection.rows)
  const rowByKey = new Map(rows.map((row) => [TimelineRow.key(row), row] as const))
  const messageRowIndex = new Map<string, number>()
  const messageLastRowIndex = new Map<string, number>()
  const lastAssistantGroupKey = new Map<string, string>()

  rows.forEach((row, index) => {
    if (!messageRowIndex.has(row.userMessageID)) messageRowIndex.set(row.userMessageID, index)
    messageLastRowIndex.set(row.userMessageID, index)

    if (Predicate.isTagged(row, "AssistantPart")) lastAssistantGroupKey.set(row.userMessageID, row.group.key)
  })

  return {
    activeMessageID: projection.activeMessageID,
    turnPhaseByID: projection.turnPhaseByID,
    assistantMessagesByParent: indexAssistantMessages(input.sessionMessages),
    lastAssistantGroupKey,
    messageByID: sessionMessageByID,
    messageRowIndex,
    messageLastRowIndex,
    rowByKey,
    rows,
    sessionMessageByID,
    userContextByID: indexUserContext(input.sessionMessages),
    previousSelectionByID: indexPreviousSelection(input.sessionMessages),
  }
}

export function createReactiveTimelineProjection(input: {
  sessionMessages: Accessor<SessionMessageInfo[]>
  status: Accessor<SessionStatus>
  reasoningMode: Accessor<ReasoningMode>
  shellToolDefaultOpen?: Accessor<boolean>
  editToolDefaultOpen?: Accessor<boolean>
  timelineDetail?: Accessor<TimelineDetail>
  pendingInputIDs?: Accessor<ReadonlySet<string>>
  queuedCompactionIDs?: Accessor<readonly string[]>
  /** Summarize each finished turn's changed files after it. */
  turnDiffs?: Accessor<boolean>
}) {
  const sessionMessageByID = createMemo(
    () => new Map(input.sessionMessages().map((message) => [message.id, message] as const)),
  )

  const userContextByID = createMemo(() => indexUserContext(input.sessionMessages()))
  const previousSelectionByID = createMemo(() => indexPreviousSelection(input.sessionMessages()))
  const assistantMessagesByParent = createMemo(() => indexAssistantMessages(input.sessionMessages()))

  // Row structure depends on the empty/non-empty boundary, not each text delta.
  // Keep the original content objects so row renderers still read live text.
  const textParts = mapArray(
    () =>
      input
        .sessionMessages()
        .flatMap((message) =>
          message.type === "assistant" ? message.content.filter((content) => content.type !== "tool") : [],
        ),
    (content) => {
      // A memo here went stale on every streamed delta, which marked the projection below pending; Solid then
      // re-checked each of its thousands of sources to find nothing changed. A signal set from a computation
      // notifies only when visibility actually flips.
      const [visible, setVisible] = createSignal(false)
      createComputed(() => setVisible(!!content.text.trim()))

      return [content, visible] as const
    },
  )

  const textVisible = createMemo(() => new Map<Content, Accessor<boolean>>(textParts()))

  const projection = createMemo(() =>
    Timeline.constructSessionMessageRows(
      input.sessionMessages(),
      input.reasoningMode() !== "hidden",
      input.status(),
      input.pendingInputIDs?.(),
      input.shellToolDefaultOpen?.() ?? false,
      input.editToolDefaultOpen?.() ?? false,
      (content, showReasoning, detail) =>
        content.type === "tool"
          ? renderable(content, showReasoning, detail)
          : (content.type === "text" || (detail ? detail.thinking.placement !== "hidden" : showReasoning)) &&
            textVisible().get(content)!(),
      input.timelineDetail?.(),
      input.queuedCompactionIDs?.(),
      input.turnDiffs?.(),
    ),
  )

  const activeMessageID = createMemo(() => projection().activeMessageID)

  // Rows read their turn's phase, so a recomputed projection that leaves every phase as it was notifies none of them.
  const turnPhaseByID = createMemo(() => projection().turnPhaseByID, undefined, {
    equals: (previous, next) =>
      previous.size === next.size &&
      [...next].every(([id, phase]) => {
        const prior = previous.get(id)

        return !!prior && sameTurnPhase(prior, phase)
      }),
  })

  const rows = createMemo((previous: TimelineRow.TimelineRow[] | undefined) =>
    reuseTimelineRows(previous, projection().rows),
  )

  const rowByKey = createMemo(() => new Map(rows().map((row) => [TimelineRow.key(row), row] as const)))

  const messageRowIndex = createMemo(() => {
    const result = new Map<string, number>()
    rows().forEach((row, index) => {
      if (result.has(row.userMessageID)) return
      result.set(row.userMessageID, index)
    })

    return result
  })

  const messageLastRowIndex = createMemo(() => {
    const result = new Map<string, number>()
    rows().forEach((row, index) => result.set(row.userMessageID, index))

    return result
  })

  const lastAssistantGroupKey = createMemo(() => {
    const result = new Map<string, string>()
    rows().forEach((row) => {
      if (Predicate.isTagged(row, "AssistantPart")) result.set(row.userMessageID, row.group.key)
    })

    return result
  })

  return {
    activeMessageID,
    turnPhaseByID,
    assistantMessagesByParent,
    lastAssistantGroupKey,
    messageByID: sessionMessageByID,
    messageRowIndex,
    messageLastRowIndex,
    rowByKey,
    rows,
    sessionMessageByID,
    userContextByID,
    previousSelectionByID,
  }
}

export namespace Timeline {
  export function constructSessionMessageRows(
    messages: SessionMessageInfo[],
    showReasoning: boolean,
    status: SessionStatus,
    pendingInputIDs?: ReadonlySet<string>,
    shellToolDefaultOpen = false,
    editToolDefaultOpen = false,
    isRenderable = renderable,
    detail?: TimelineDetail,
    queuedCompactionIDs: readonly string[] = [],
    turnDiffs = false,
  ) {
    type Turn = {
      id: string
      time: { created: number }
      user?: SessionMessageUser
      shell?: SessionMessageShell
      entries: Entry[]
    }

    const turns: Turn[] = []
    const turnByUserID = new Map<string, Turn>()
    const leading: Notice[] = []
    let current: Turn | undefined

    // Everything since the last idle marker is one turn, including prompts steered in meanwhile.
    let execution:
      | { opener: string; turn: Turn; files: Set<string>; stats: Map<string, TimelineRow.TurnDiffStat> }
      | undefined

    messages.forEach((message) => {
      if (isNotice(message)) {
        if (current && backgroundWakeNotice(message, pendingInputIDs) && turnHasWork(current)) {
          const turn: Turn = { id: message.id, time: message.time, entries: [{ type: "notice", message }] }
          turns.push(turn)
          current = turn

          return
        }

        if (current) current.entries.push({ type: "notice", message })

        if (!current) leading.push(message)

        return
      }

      if (message.type === "shell") {
        const turn: Turn = { id: message.id, time: message.time, shell: message, entries: [] }
        turns.push(turn)
        current = turn

        return
      }

      if (message.type === "user") {
        if (turnByUserID.has(message.id)) return
        const turn: Turn = { id: message.id, time: message.time, user: message, entries: [] }
        turns.push(turn)
        turnByUserID.set(message.id, turn)
        current = turn

        // Undelivered input has not joined the turn yet.
        if (!pendingInputIDs?.has(message.id))
          execution = {
            opener: execution?.opener ?? message.id,
            turn,
            files: execution?.files ?? new Set(),
            stats: execution?.stats ?? new Map(),
          }

        return
      }

      if (message.type === "idle") {
        appendIdle(message)

        // The summary follows the turn's last prompt, after any failure the marker reports.
        // Sorted like the diff route's git order, so the list keeps its order when the diffs arrive.
        if (turnDiffs && execution?.files.size)
          execution.turn.entries.push({
            type: "diff",
            message,
            from: execution.opener,
            files: [...execution.files].sort(),
            stats: [...execution.stats.values()].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0)),
          })
        execution = undefined

        return
      }

      if (message.type !== "assistant") return
      message.snapshot?.files?.forEach((file) => execution?.files.add(file))
      // Change counts sum across steps; the last step's status and binary flag describe the settled file.
      message.snapshot?.stats?.forEach((stat) => {
        if (!execution) return
        execution.files.add(stat.file)
        const prior = execution.stats.get(stat.file)

        const merged: TimelineRow.TurnDiffStat = {
          file: stat.file,
          status: stat.status,
          additions: (prior?.additions ?? 0) + stat.additions,
          deletions: (prior?.deletions ?? 0) + stat.deletions,
        }

        if (stat.binary) merged.binary = true

        execution.stats.set(stat.file, merged)
      })
      const existing = current?.user ? current : undefined

      if (existing?.user) {
        existing.entries.push({ type: "assistant", message })
        current = existing

        return
      }

      if (current && !current.user && !current.shell) {
        current.entries.push({ type: "assistant", message })

        return
      }

      const turn: Turn = { id: message.id, time: message.time, entries: [{ type: "assistant", message }] }
      turns.push(turn)
      current = turn
    })

    function appendIdle(message: SessionMessageIdle) {
      if (!isFailedIdle(message)) return
      const last = current?.entries.at(-1)

      if (
        last?.type === "notice" &&
        last.message.type === "compaction" &&
        last.message.status === "failed" &&
        !isInterruptedError(last.message.error)
      )
        return

      const lastStep = current?.entries.findLast((entry) => entry.type === "assistant" || entry.type === "idle")

      if (lastStep?.type === "assistant" && lastStep.message.error && !isInterruptedError(lastStep.message.error))
        return

      if (current && !current.shell) {
        current.entries.push({ type: "idle", message })

        return
      }

      const turn: Turn = { id: message.id, time: message.time, entries: [{ type: "idle", message }] }
      turns.push(turn)
      current = turn
    }

    const activeMessageID =
      turns.findLast((turn) => !pendingInputIDs?.has(turn.id) || turn.entries.some((entry) => entry.type === "idle"))
        ?.id ?? turns.at(-1)?.id

    const placement = detail ? detail.thinking.placement : showReasoning ? "separate" : "hidden"

    const turnPhaseByID = new Map(
      turns.map((turn) => [turn.id, turnPhase(turn.entries, turn.id === activeMessageID, status, placement)] as const),
    )

    const phaseOf = (turn: Turn) => turnPhaseByID.get(turn.id) ?? IDLE_TURN_PHASE

    const commentary = new Set(
      detail && detail.commentary.placement !== "separate"
        ? turns.flatMap((turn) =>
            turnCommentary(turn.entries, viewTurnPhase(phaseOf(turn)).settled, (content) =>
              isRenderable(content, showReasoning, detail),
            ),
          )
        : [],
    )

    const visible = (content: Content, showReasoning: boolean, detail?: TimelineDetail) =>
      !(detail?.commentary.placement === "hidden" && commentary.has(content)) &&
      isRenderable(content, showReasoning, detail)

    const visibleNotice = (message: Notice) => !detail || timelineNoticePlacement(message, detail) !== "hidden"

    const visibleTurns = detail
      ? turns.filter((turn) => {
          if (turn.user) return true

          if (turn.shell && (detail.shell.placement !== "hidden" || shellFailed(turn.shell))) return true

          return turn.entries.some((entry) =>
            entry.type === "notice"
              ? visibleNotice(entry.message)
              : entry.type === "idle" ||
                entry.type === "diff" ||
                !!entry.message.error ||
                !!entry.message.retry ||
                entry.message.content.some((content) => visible(content, showReasoning, detail)),
          )
        })
      : turns

    const rows: TimelineRow.TimelineRow[] = [
      ...leading.flatMap((message) =>
        visibleNotice(message)
          ? [new TimelineRow.Notice({ userMessageID: turns[0]?.id ?? message.id, messageID: message.id })]
          : [],
      ),
      ...visibleTurns.flatMap((turn, index) => {
        if (turn.shell)
          return [
            ...(index > 0 ? [new TimelineRow.TurnGap({ userMessageID: turn.id })] : []),
            ...(!detail || detail.shell.placement !== "hidden" || shellFailed(turn.shell)
              ? [new TimelineRow.Shell({ userMessageID: turn.id, messageID: turn.shell.id })]
              : []),
            ...turn.entries.flatMap((entry) =>
              entry.type === "notice" && visibleNotice(entry.message)
                ? [new TimelineRow.Notice({ userMessageID: turn.id, messageID: entry.message.id })]
                : [],
            ),
          ]

        return constructMessageRows(
          turn.user,
          turn.id,
          turn.entries,
          index,
          showReasoning,
          phaseOf(turn),
          shellToolDefaultOpen,
          editToolDefaultOpen,
          visible,
          detail,
          commentary,
        )
      }),
    ]

    // Like the TUI, a queued compaction waits after the active turn and ahead of every undelivered input:
    // steers, which own turns, and notices, which ride at the end of the active one until a background
    // wake delivered after its work opens a turn of its own.
    const pendingAt = rows.findIndex(
      (row) =>
        pendingInputIDs?.has(row.userMessageID) ||
        (Predicate.isTagged(row, "Notice") && pendingInputIDs?.has(row.messageID)),
    )

    rows.splice(
      pendingAt < 0 ? rows.length : pendingAt,
      0,
      // Live status ends the work the model has seen, so it stays above everything still waiting for delivery.
      ...(status.type !== "idle" && activeMessageID && (pendingAt >= 0 || queuedCompactionIDs.length > 0)
        ? [new TimelineRow.Activity({ userMessageID: activeMessageID })]
        : []),
      ...queuedCompactionIDs.map(
        (inboxID) => new TimelineRow.CompactionQueued({ userMessageID: activeMessageID ?? inboxID, inboxID }),
      ),
    )

    return {
      activeMessageID,
      turnPhaseByID,
      rows: detail
        ? groupMessages(
            rows,
            detail,
            new Set(
              messages.flatMap((message) =>
                message.type === "compaction" ||
                message.type === "model-switched" ||
                message.type === "location-switched" ||
                (message.type === "synthetic" && timelineNoticePlacement(message, detail) === "separate")
                  ? [message.id]
                  : [],
              ),
            ),
          )
        : rows,
    }
  }

  export function constructMessageRows(
    userMessage: SessionMessageUser | undefined,
    turnID: string,
    entries: Entry[],
    index: number,
    showReasoning: boolean,
    phase: TurnPhase,
    shellToolDefaultOpen = false,
    editToolDefaultOpen = false,
    isRenderable = renderable,
    detail?: TimelineDetail,
    commentary: ReadonlySet<Content> = new Set(),
  ) {
    const rows: TimelineRow.TimelineRow[] = []
    const assistantMessages = entries.flatMap((entry) => (entry.type === "assistant" ? [entry.message] : []))
    const lastAssistant = assistantMessages.at(-1)
    const lastStep = entries.findLast((entry) => entry.type === "assistant" || entry.type === "idle")
    const previousUserMessage = index > 0
    const compaction = entries.some((entry) => entry.type === "notice" && entry.message.type === "compaction")
    const view = viewTurnPhase(phase)
    const thinking = view.separateThinkingRef

    if (previousUserMessage) rows.push(new TimelineRow.TurnGap({ userMessageID: turnID }))

    if (userMessage) rows.push(new TimelineRow.UserMessage({ userMessageID: turnID }))

    let assistantGroupIndex = 0
    let previousAssistantTool = false

    // An assistant message can produce several rows because its content parts are
    // rendered separately. Notices end a segment so none of those rows cross it.
    const appendAssistantSegment = (messages: SessionMessageAssistant[]) => {
      const refs = messages.flatMap((message, messageIndex) =>
        contentEntries(message)
          .filter(
            (entry) =>
              isRenderable(entry.content, showReasoning, detail) &&
              !(thinking?.messageID === message.id && thinking.partID === entry.id),
          )
          .map((entry) => ({ messageID: message.id, messageIndex, partID: entry.id, content: entry.content })),
      )

      const interruptedAt = messages.findIndex((message) => isInterruptedError(message.error))
      const before = interruptedAt < 0 ? refs : refs.filter((ref) => ref.messageIndex <= interruptedAt)
      const after = interruptedAt < 0 ? [] : refs.filter((ref) => ref.messageIndex > interruptedAt)

      const appendGroups = (items: typeof refs) => {
        let offset = 0
        groupContent(items, commentary, detail).forEach(
          (group) => {
            const tool = group.type !== "part" || items[offset]?.content.type !== "text"
          offset += group.type === "part" ? 1 : group.refs.length

          rows.push(
            new TimelineRow.AssistantPart({
              userMessageID: turnID,
              group,
              previousAssistantPart: assistantGroupIndex > 0,
              spacing: assistantGroupIndex > 0 ? (previousAssistantTool && tool ? "tool" : "content") : undefined,
            }),
          )
          assistantGroupIndex += 1
          previousAssistantTool = tool
        })
      }

      appendGroups(before)

      if (interruptedAt >= 0) {
        if (!compaction && detail?.notices.placement !== "hidden")
          rows.push(new TimelineRow.TurnDivider({ userMessageID: turnID }))
        appendGroups(after)
      }

      if (messages.at(-1) !== lastAssistant) return

      // The live reasoning row closes its own step, so notices that arrive meanwhile follow it.
      if (thinking) rows.push(new TimelineRow.Thinking({ userMessageID: turnID, ref: thinking }))

      if (lastStep?.type !== "assistant") return

      if (view.retry)
        rows.push(
          new TimelineRow.Retry({
            userMessageID: turnID,
            attempt: view.retry.attempt,
            message: view.retry.message,
            next: view.retry.next,
          }),
        )

      if (view.error) rows.push(new TimelineRow.Error({ userMessageID: turnID, ...view.error }))
    }

    let assistantSegment: SessionMessageAssistant[] = []
    entries.forEach((entry) => {
      switch (entry.type) {
        case "assistant":
          assistantSegment.push(entry.message)

          return
        case "idle":
          appendAssistantSegment(assistantSegment)
          assistantSegment = []

          if (entry === lastStep && view.error)
            rows.push(new TimelineRow.Error({ userMessageID: turnID, ...view.error }))

          return
        case "diff":
          appendAssistantSegment(assistantSegment)
          assistantSegment = []
          rows.push(
            new TimelineRow.TurnDiff({
              userMessageID: turnID,
              messageID: entry.message.id,
              from: entry.from,
              files: entry.files,
              stats: entry.stats,
            }),
          )

          return
        case "notice":
          if (detail && timelineNoticePlacement(entry.message, detail) === "hidden") return
          appendAssistantSegment(assistantSegment)
          assistantSegment = []
          rows.push(new TimelineRow.Notice({ userMessageID: turnID, messageID: entry.message.id }))
      }
    })
    appendAssistantSegment(assistantSegment)

    return rows
  }

  export function resolveContent(message: SessionMessageInfo | undefined, partID: string): Content | undefined {
    if (message?.type !== "assistant") return undefined
    const ordinals = { text: 0, reasoning: 0 }

    for (const content of message.content) {
      const id = content.type === "tool" ? content.id : `${message.id}:${content.type}:${ordinals[content.type]++}`

      if (id === partID) return content
    }
  }

  export function contentEntries(message: SessionMessageAssistant) {
    const ordinals = { text: 0, reasoning: 0 }

    return message.content.map((content) => ({
      id: content.type === "tool" ? content.id : `${message.id}:${content.type}:${ordinals[content.type]++}`,
      content,
    }))
  }
}

const MAX_RETRY_AFTER_MS = 45 * 86_400_000

function usageLimit(
  message: Pick<SessionMessageAssistant, "error"> & { time: { created: number; completed?: number } },
) {
  const type = message.error?.type

  if (type !== "provider.free-limit" && type !== "provider.go-limit") return {}

  const kind = type === "provider.go-limit" ? ("go-limit" as const) : ("free-limit" as const)
  const delay = message.error?.retryAfterMs
  const base = message.time.completed ?? message.time.created

  if (
    delay === undefined ||
    !Number.isFinite(delay) ||
    delay < 0 ||
    delay > MAX_RETRY_AFTER_MS ||
    !Number.isFinite(base) ||
    Number.isNaN(new Date(base + delay).getTime())
  )
    return { kind }

  return { kind, resetAt: base + delay }
}

// OpenCode Console says when the budget resets in its refusal's metadata, which every protocol's envelope names `resetsAt`.
function budgetLimit(message: Pick<SessionMessageAssistant, "error">) {
  const type = message.error?.type

  if (type !== "provider.budget-limit" && type !== "provider.model-budget-limit") return {}
  const kind = type === "provider.budget-limit" ? ("budget-limit" as const) : ("model-budget-limit" as const)
  const at = Date.parse(/"resetsAt"\s*:\s*"([^"]+)"/.exec(message.error?.response?.body ?? "")?.[1] ?? "")

  if (Number.isNaN(at)) return { kind }

  return { kind, resetAt: at }
}

// Each step replaces the phase the steps before it left, so the turn ends in the phase of its last step.
function turnPhase(entries: Entry[], active: boolean, status: SessionStatus, placement: TurnThinkingPlacement) {
  return entries.reduce(
    (phase, entry) => {
      if (entry.type === "idle")
        return transitionTurnPhase(phase, { type: "idle.failed", error: errorInfo(entry.message) })

      if (entry.type !== "assistant") return phase

      return transitionTurnPhase(phase, stepEvent(entry.message, active, status, placement))
    },
    transitionTurnPhase(IDLE_TURN_PHASE, { type: "started", live: active && status.type !== "idle" }),
  )
}

function stepEvent(
  message: SessionMessageAssistant,
  active: boolean,
  status: SessionStatus,
  placement: TurnThinkingPlacement,
): TurnPhaseEvent {
  const completed = message.time.completed !== undefined
  const last = !completed && active ? Timeline.contentEntries(message).at(-1) : undefined

  return {
    type: "step",
    active,
    session: status.type,
    completed,
    reasoning:
      last?.content.type === "reasoning" && last.content.time?.completed === undefined
        ? { ref: { messageID: message.id, partID: last.id }, placement }
        : undefined,
    retry: message.retry
      ? { attempt: message.retry.attempt, message: message.retry.error.message, next: message.retry.at }
      : undefined,
    error: !message.error
      ? undefined
      : isInterruptedError(message.error)
        ? { interrupted: true }
        : { interrupted: false, info: errorInfo(message) },
  }
}

function errorInfo(message: Parameters<typeof usageLimit>[0]): TurnErrorInfo {
  return {
    text: unwrapErrorMessage(message.error?.message ?? ""),
    ...usageLimit(message),
    ...budgetLimit(message),
  }
}

function isFailedIdle(message: SessionMessageInfo): message is FailedIdle {
  return message.type === "idle" && message.outcome === "failed" && !!message.error
}

function shellFailed(message: SessionMessageShell) {
  return (
    message.status === "timeout" || (message.status === "exited" && message.exit !== undefined && message.exit !== 0)
  )
}

// Text that a tool call follows in the same turn is commentary; text after the last tool call is the answer.
// OpenAI Responses models label each message with a phase, which wins over position. A settled turn
// without an answer keeps its last text, so an interrupted turn still ends with something to read.
function turnCommentary(entries: Entry[], settled: boolean, visible: (content: Content) => boolean) {
  const contents = entries.flatMap((entry) => (entry.type === "assistant" ? entry.message.content : []))
  const lastTool = contents.findLastIndex((content) => content.type === "tool")

  const commentary = contents.filter(
    (content, index) =>
      content.type === "text" &&
      (content.native?.phase === "commentary" || (content.native?.phase !== "final_answer" && index < lastTool)),
  )

  const texts = contents.filter((content) => content.type === "text" && visible(content))

  if (!settled || texts.some((content) => !commentary.includes(content))) return commentary

  return commentary.filter((content) => content !== texts.at(-1))
}

function groupMessages(rows: TimelineRow.TimelineRow[], detail: TimelineDetail, separate: ReadonlySet<string>) {
  return rows.reduce<TimelineRow.TimelineRow[]>((result, row) => {
    const previous = result.at(-1)
    // Live status renders nothing while other feedback shows, so a group below it spaces from the content above it.
    const above = Predicate.isTagged(previous, "Activity") ? result.at(-2) : previous

    const current =
      ((Predicate.isTagged(row, "Notice") && detail.notices.placement === "grouped") ||
        (Predicate.isTagged(row, "Shell") && detail.shell.placement === "grouped")) &&
      !separate.has(row.messageID)
        ? new TimelineRow.AssistantPart({
            userMessageID: row.userMessageID,
            previousAssistantPart: Predicate.isTagged(above, "AssistantPart"),
            spacing:
              Predicate.isTagged(above, "AssistantPart") || Predicate.isTagged(above, "Error") ? "tool" : undefined,
            group: {
              type: "context",
              key: `message:${row.messageID}`,
              refs: [{ messageID: row.messageID, partID: row.messageID }],
            },
          })
        : row

    if (
      Predicate.isTagged(previous, "AssistantPart") &&
      previous.group.type === "context" &&
      Predicate.isTagged(current, "AssistantPart") &&
      current.group.type === "context" &&
      previous.userMessageID === current.userMessageID
    ) {
      result[result.length - 1] = new TimelineRow.AssistantPart({
        ...previous,
        group: { ...previous.group, refs: [...previous.group.refs, ...current.group.refs] },
      })

      return result
    }

    result.push(current)

    return result
  }, [])
}

export function reuseTimelineRows(previous: TimelineRow.TimelineRow[] | undefined, rows: TimelineRow.TimelineRow[]) {
  if (!previous?.length) return rows
  const byKey = new Map(previous.map((row) => [TimelineRow.key(row), row] as const))
  const groupByPart = new Map<string, PriorGroup>()
  previous.forEach((row, index) => {
    if (!Predicate.isTagged(row, "AssistantPart") || row.group.type === "part") return
    row.group.refs.forEach((ref) => groupByPart.set(groupPartKey(ref), { index, row }))
  })
  const reserved = new Map<string, number>()
  rows.forEach((row, index) => {
    if (!Predicate.isTagged(row, "AssistantPart") || row.group.type === "part") return
    const key = TimelineRow.key(row)

    if (byKey.has(key) && !reserved.has(key)) reserved.set(key, index)
  })
  const claimed = new Set<string>()

  const next = rows.map((input, index) => {
    const row = stabilizeGroupKey(groupByPart, reserved, input, index, claimed)
    const existing = byKey.get(TimelineRow.key(row))

    if (!existing) return row

    return TimelineRow.equals(existing, row) ? existing : row
  })

  if (previous.length === next.length && previous.every((row, index) => row === next[index])) return previous

  return next
}

type UserSelection = { agent: string; model: ModelRef }

const selectionByMetadata = new WeakMap<object, Partial<UserSelection>>()

/** The agent and model a user message's metadata names, when it names them. */
function localSelection(message: SessionMessageUser): Partial<UserSelection> {
  const metadata = message.metadata

  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- session metadata is decoded from a message and may be absent
  if (!metadata || typeof metadata !== "object") return {}

  const cached = selectionByMetadata.get(metadata)

  if (cached) return cached

  const localModel = Option.getOrUndefined(decodeLocalModel(metadata))?.model
  const localModelID = localModel?.id ?? localModel?.modelID

  const selection: Partial<UserSelection> = {
    agent: Option.getOrUndefined(decodeLocalAgent(metadata))?.agent,
    model:
      localModel && localModelID
        ? { id: localModelID, providerID: localModel.providerID, variant: localModel.variant }
        : undefined,
  }

  selectionByMetadata.set(metadata, selection)

  return selection
}

function indexUserContext(messages: SessionMessageInfo[]) {
  const result = new Map<string, UserSelection>()
  let agent = ""
  let model: ModelRef = { id: "", providerID: "" }
  let userID: string | undefined

  messages.forEach((message) => {
    if (message.type === "agent-switched") agent = message.agent

    if (message.type === "model-switched") model = message.model

    if (message.type === "user") {
      userID = message.id
      const local = localSelection(message)
      result.set(message.id, { agent: local.agent ?? agent, model: local.model ?? model })
    }

    if (message.type === "shell") userID = undefined

    if (message.type !== "assistant") return
    agent = message.agent
    model = message.model

    if (userID) result.set(userID, { agent, model })
  })

  return result
}

/**
 * The agent and model the previous user message chose, for each user message after the first. A message whose
 * metadata names neither chose what its first reply ran with; later replies, which a steer's switch reconfigures,
 * do not count, so a waiting steer can tell whether it changes the agent or model of the turn it joins.
 */
function indexPreviousSelection(messages: SessionMessageInfo[]) {
  const result = new Map<string, UserSelection>()
  let agent = ""
  let model: ModelRef = { id: "", providerID: "" }
  let previous: { chosen: Partial<UserSelection>; current: UserSelection } | undefined

  messages.forEach((message) => {
    if (message.type === "agent-switched") agent = message.agent

    if (message.type === "model-switched") model = message.model

    if (message.type === "assistant") {
      agent = message.agent
      model = message.model

      if (previous) {
        previous.chosen.agent ??= message.agent
        previous.chosen.model ??= message.model
      }
    }

    if (message.type !== "user") return

    if (previous)
      result.set(message.id, {
        agent: previous.chosen.agent ?? previous.current.agent,
        model: previous.chosen.model ?? previous.current.model,
      })
    previous = { chosen: localSelection(message), current: { agent, model } }
  })

  return result
}

function indexAssistantMessages(messages: SessionMessageInfo[]) {
  const result = new Map<string, SessionMessageAssistant[]>()
  let userID: string | undefined

  messages.forEach((message) => {
    if (message.type === "user") userID = message.id

    if (message.type === "shell") userID = undefined

    if (message.type !== "assistant") return

    if (!userID) userID = message.id
    const existing = result.get(userID)

    if (existing) {
      existing.push(message)

      return
    }

    result.set(userID, [message])
  })

  return result
}

function stabilizeGroupKey(
  groupByPart: Map<string, PriorGroup>,
  reserved: Map<string, number>,
  row: TimelineRow.TimelineRow,
  rowIndex: number,
  claimed: Set<string>,
) {
  if (!Predicate.isTagged(row, "AssistantPart") || row.group.type === "part") return row

  const existing = row.group.refs.reduce<PriorGroup | undefined>((result, ref) => {
    const candidate = groupByPart.get(groupPartKey(ref))

    if (!candidate) return result
    const key = TimelineRow.key(candidate.row)

    if (claimed.has(key)) return result
    const owner = reserved.get(key)

    if (owner !== undefined && owner !== rowIndex) return result

    return !result || candidate.index < result.index ? candidate : result
  }, undefined)

  if (!existing) return row
  const key = TimelineRow.key(existing.row)
  claimed.add(key)

  if (row.group.key === existing.row.group.key) return row

  return new TimelineRow.AssistantPart({
    userMessageID: row.userMessageID,
    previousAssistantPart: row.previousAssistantPart,
    spacing: row.spacing,
    group: { ...row.group, key: existing.row.group.key },
  })
}

// Part refs are globally unique; keying by the turn would break reuse when a
// page-boundary turn regroups under its real user message after a history prepend.
function groupPartKey(ref: PartRef) {
  return `${ref.messageID}:${ref.partID}`
}

function renderable(content: Content, showReasoning: boolean, detail?: TimelineDetail) {
  if (content.type === "text") return !!content.text.trim()

  if (content.type === "reasoning")
    return (detail ? detail.thinking.placement !== "hidden" : showReasoning) && !!content.text.trim()

  // A hidden shell placement removes the command and its output from the transcript, failures included, and the row
  // renderer hides it unconditionally. Checking this before the failure rule keeps a failed hidden shell out of the
  // projection instead of projecting a row that draws nothing.
  if (detail && content.type === "tool" && timelineCategory(content) === "shell" && detail.shell.placement === "hidden")
    return false

  if (detail && currentToolFailed(content)) return true

  if (content.name === "todowrite") return false

  if (content.name === "question") return content.state.status !== "streaming" && content.state.status !== "running"

  if (detail && detail[timelineCategory(content)!].placement === "hidden") return false

  return true
}

function groupContent(
  items: { messageID: string; partID: string; content: Content }[],
  commentary: ReadonlySet<Content>,
  detail?: TimelineDetail,
): PartGroup[] {
  const groups: PartGroup[] = []
  let adjacent: { type: "commands" | "context"; refs: PartRef[]; tools: boolean } | undefined

  const flush = () => {
    const current = adjacent
    const first = current?.refs[0]

    if (!first) return

    if (!current.tools && !detail) {
      groups.push(
        ...current.refs.map((ref) => ({ type: "part" as const, key: `part:${ref.messageID}:${ref.partID}`, ref })),
      )
      adjacent = undefined

      return
    }

    groups.push({
      type: current.type,
      key:
        current.type === "commands"
          ? `commands:${first.messageID}:${first.partID}`
          : `context:${first.messageID}:${first.partID}`,
      refs: current.refs,
    })
    adjacent = undefined
  }

  items.forEach((item) => {
    const type = contentGroupType(
      item.content,
      adjacent?.type === "context" && adjacent.tools,
      commentary,
      detail,
    )

    if (type) {
      if (adjacent?.type !== type) flush()
      adjacent ??= { type, refs: [], tools: false }
      adjacent.tools ||= item.content.type === "tool"
      adjacent.refs.push({ messageID: item.messageID, partID: item.partID })

      return
    }

    flush()
    groups.push({
      type: "part",
      key: `part:${item.messageID}:${item.partID}`,
      ref: { messageID: item.messageID, partID: item.partID },
    })
  })
  flush()

  return groups
}

function contentGroupType(
  content: Content,
  hasContextGroup: boolean,
  commentary: ReadonlySet<Content>,
  detail?: TimelineDetail,
) {
  if (content.type === "tool") return toolGroupType(content, hasContextGroup, detail)

  if (content.type === "text") return commentary.has(content) ? "context" : undefined

  return detail && detail.thinking.placement !== "grouped" ? undefined : "context"
}

// Read, editing and search calls share the command entry with shell calls, so a reader has one place for everything
// that ran. Other tools keep their own grouping.
const commandFamily = new Set(["read", "list", "glob", "grep", "websearch", "webfetch"])

function toolGroupType(
  content: Extract<Content, { type: "tool" }>,
  hasContextGroup: boolean,
  detail?: TimelineDetail,
) {
  const category = timelineCategory(content)

  // Commands join the entry whenever they ran, live or settled, expanded or not. A failed read, edit or search keeps
  // its own row so its error stays visible; a failed command joins the entry like the rest of its family.
  if (category === "shell" || category === "edit" || commandFamily.has(content.name)) {
    // A hidden category keeps its calls out of the entry. renderable already excluded everything it would hide,
    // failures included.
    if (detail?.[category!].placement === "hidden") return undefined

    if (category === "shell" || !currentToolFailed(content)) return "commands"
  }

  if (detail) {
    if (content.name === "question" && !currentToolFailed(content)) return undefined

    return detail[category!].placement === "grouped" ? "context" : undefined
  }

  if (content.name === "question") return undefined

  if (content.state.status === "error") return "context"

  if (
    !hasContextGroup &&
    (content.state.status !== "completed" ||
      ("metadata" in content.state && content.state.metadata?.status === "running")) &&
    content.name === "subagent"
  )
    return undefined

  return "context"
}

export function reasoningHeading(text: string): string | undefined {
  const markdown = text.replace(/\r\n?/g, "\n")
  const html = lastHeading(markdown, /<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/gi, (value) => value.replace(/<[^>]+>/g, " "))
  const atx = lastHeading(markdown, /^\s{0,3}#{1,6}[ \t]+(.+?)(?:[ \t]+#+[ \t]*)?$/gm)
  const setext = lastHeading(markdown, /^([^\n]+)\n(?:=+|-+)\s*$/gm)
  const strong = lastHeading(markdown, /^\s*(?:\*\*((?:(?!\*\*).)+)\*\*|__((?:(?!__).)+)__)\s*$/gm)

  const latest = [html, atx, strong].reduce<HeadingMatch | undefined>(
    (best, current) => (!best || (current && current.index >= best.index) ? current : best),
    undefined,
  )

  return (latest ?? setext)?.value
}

type HeadingMatch = { index: number; value: string }

function lastHeading(
  markdown: string,
  pattern: RegExp,
  transform?: (value: string) => string,
): HeadingMatch | undefined {
  return Array.from(markdown.matchAll(pattern)).reduce<HeadingMatch | undefined>((best, match) => {
    const raw = match[1] ?? match[2] ?? ""
    const value = cleanHeading(transform ? transform(raw) : raw)

    return value ? { index: match.index, value } : best
  }, undefined)
}

function cleanHeading(value: string) {
  return value
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_~]+/g, "")
    .trim()
}

export function unwrapErrorMessage(message: string) {
  const text = message.replace(/^Error:\s*/, "").trim()
  const parse = (value: string) => Option.getOrUndefined(decodeJson(value))

  // A JSON string that itself holds JSON is unwrapped once.
  const read = (value: string) => {
    const first = parse(value)

    return Option.match(decodeString(first), { onNone: () => first, onSome: (inner) => parse(inner.trim()) })
  }

  const whole = read(text)
  const start = text.indexOf("{")
  const end = text.lastIndexOf("}")
  const json = whole === undefined && start !== -1 && end > start ? read(text.slice(start, end + 1)) : whole
  const envelope = Option.getOrUndefined(decodeErrorEnvelope(json))

  if (!envelope) return message
  const error = Option.getOrUndefined(decodeErrorDetails(envelope.error))

  if (error?.type && error.message) return `${error.type}: ${error.message}`

  if (error?.message) return error.message

  if (error?.type) return error.type

  if (error?.code) return error.code

  if (envelope.message) return envelope.message

  return Option.getOrUndefined(decodeString(envelope.error)) || message
}

function isNotice(message: SessionMessageInfo): message is Notice {
  if (message.type === "user" || message.type === "assistant" || message.type === "shell" || message.type === "idle")
    return false

  if (message.type !== "synthetic") return true

  return !!message.description?.trim() || timelineNoticeRequired(message)
}

// A completed background shell or subagent is the only notice that spawns follow-up work: its
// report opens a block of its own so the work it wakes cannot steal the answer slot of the turn
// above. Undelivered wakes are queued input and keep riding until delivery splits them off.
function backgroundWakeNotice(message: Notice, pendingInputIDs?: ReadonlySet<string>) {
  if (message.type !== "synthetic" || pendingInputIDs?.has(message.id)) return false
  const source = message.metadata?.source

  return source === "shell" || source === "subagent"
}

// A wake that arrives before the turn has done anything still belongs to that turn: only a notice
// interrupting finished work starts a block, so batched wakes delivered together share one.
function turnHasWork(turn: { entries: readonly { type: string }[] }) {
  return turn.entries.some((entry) => entry.type !== "notice")
}
