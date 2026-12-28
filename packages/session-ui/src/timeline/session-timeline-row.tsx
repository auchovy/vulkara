import type {
  SessionMessageAssistant,
  SessionMessageInfo,
  SessionMessageUser,
  SessionStatus,
} from "@vulkara/client/promise"
import { useI18n } from "@vulkara/ui/context/i18n"
import { SessionTurn } from "@vulkara/util/session-turn"
import { Predicate } from "effect"
import {
  For,
  Index,
  Match,
  Show,
  Switch,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  untrack,
  type Accessor,
  type JSX,
} from "solid-js"
import { DiffChanges } from "@vulkara/ui/diff-changes"
import { Icon } from "@vulkara/ui/icon"
import { TextShimmer } from "@vulkara/ui/text-shimmer"
import { enter, Spring, frameLoop, prefersReducedMotion } from "@vulkara/ui/motion"
import { springStyle } from "@vulkara/ui/motion/solid"
import { Dynamic } from "solid-js/web"
import type { SessionUserActions, SessionUserAttachmentReference, SessionUserComment } from "../actions"
import { memoryNoticeLabel } from "../answer/memory-items"
import { useData } from "../context"
import { useSources } from "../context/sources"
import { turnSources } from "../sources/sources"
import "./timeline-row.css"
import { TimelineSeparator } from "../components/timeline-separator"
import {
  SessionAssistantContent,
  SessionContextToolGroup,
  SessionShellMessage,
  SessionUserMessage,
  currentContentDefaultOpen,
} from "../message/current-message"
import {
  currentToolError,
  currentToolInput,
  currentToolMetadata,
  currentToolOutput,
} from "../message/current-tool-state"
import {
  AssistantReasoningContent,
  SessionCompactionMessage,
  SessionCompactionQueued,
} from "../message/message-content"
import { ConsoleOutput, taskAgentName, ToolDisplay, ToolRegistry, type ContextGroupPart } from "../tools/tool-renderer"
import { BasicTool, GenericTool } from "../components/basic-tool"
import { SessionRetry } from "../components/session-retry"
import { SessionError } from "../components/session-error"
import { timelineCategory, type TimelineDetail } from "./detail"
import { userMessageRuns, userRunSpring } from "./user-runs"
import { attached } from "../components/message-file"
import {
  createReactiveTimelineProjection,
  Timeline,
  TimelineRow,
  unwrapErrorMessage,
  type PartGroup,
  type PartRef,
  type ReasoningMode,
} from "./projection"
import { IDLE_TURN_PHASE, sameRef, viewTurnPhase } from "./turn-phase-machine"

const emptyAssistantMessages: SessionMessageAssistant[] = []

// Past this many files, the rest of a turn's changes wait behind "Show all".
const turnDiffFileLimit = 5

type Projection = ReturnType<typeof createReactiveTimelineProjection>

type FramedTimelineRow = Exclude<TimelineRow.TimelineRow, TimelineRow.TurnGap>

type Outcome = "completed" | "error" | "cancelled"

export type SessionUserPresentation = {
  displayText?: string
  comments?: SessionUserComment[]
  references?: SessionUserAttachmentReference[]
  /** A voice call's agent sent it on the user's behalf. */
  voice?: boolean
}

export function createSessionTimelineRowRenderer(input: {
  sessionID: Accessor<string>
  status: Accessor<SessionStatus>
  projection: Projection
  presentation: (message: SessionMessageUser) => SessionUserPresentation | undefined
  actions?: SessionUserActions
  reasoningMode: Accessor<ReasoningMode>
  shellToolDefaultOpen: Accessor<boolean>
  editToolDefaultOpen: Accessor<boolean>
  timelineDetail?: Accessor<TimelineDetail>
  disclosure: {
    value: (key: string) => boolean | undefined
    set: (key: string, open: boolean) => void
    patchGroupKeys?: Map<string, string>
  }
  centered?: Accessor<boolean>
  padding?: Accessor<string>
  anchor?: (messageID: string) => string | undefined
  /** Scrolls to and expands the tool call named by its ID or by the shell ID a backgrounded shell call reports. */
  revealPart?: (target: string) => boolean
}) {
  const i18n = useI18n()
  const data = useData()
  const sourcesHost = useSources()
  // Cached timelines retain file-change subgroup identities alongside their disclosure choices.
  const patchGroupKeys = input.disclosure.patchGroupKeys ?? new Map<string, string>()
  const patchPartKeys = new WeakMap<SessionMessageAssistant["content"][number], string>()

  const turns = createMemo(() => {
    const messages = [...input.projection.messageByID().values()]

    return {
      messages,
      legacy: SessionTurn.legacy(messages),
      indexes: new Map(messages.map((message, index) => [message.id, index])),
    }
  })

  const patchOwners = createMemo(() => {
    const owners = new Map<string, string>()
    const rows = input.projection.rows()
    // Track status changes before a group is first opened: a failed file change can
    // split an existing group without changing the projection's row identities.
    rows.forEach((row) => {
      if (!Predicate.isTagged(row, "AssistantPart") || row.group.type !== "context") return
      row.group.refs.forEach((ref) => {
        const content = Timeline.resolveContent(input.projection.messageByID().get(ref.messageID), ref.partID)

        if (
          content?.type !== "tool" ||
          !["edit", "write", "patch"].includes(content.name) ||
          content.state.status === "error"
        )
          return
        const part = `${ref.messageID}:${ref.partID}`
        const key = patchGroupKeys.get(part)

        if (key && !owners.has(key)) owners.set(key, part)
      })
    })

    return owners
  })

  const runs = createMemo(() => {
    const messages = input.projection.messageByID()
    const context = input.projection.userContextByID()

    return userMessageRuns(input.projection.rows(), [...messages.values()], (id) => {
      const message = messages.get(id)
      const user = context.get(id)

      if (message?.type !== "user" || !user) return undefined
      const status = input.actions?.pending?.status(id)
      const presentation = input.presentation(message)

      return {
        kind: status === "steering" || status === "stranded" ? "pending" : "sent",
        agent: user.agent,
        model: user.model,
        text: !!(presentation?.displayText ?? message.text),
        attachments: (message.files ?? []).some(attached) || !!presentation?.references?.length,
      }
    })
  })

  // A steer sent while the timeline is open grows in. Messages already there when a session loads, and rows the
  // virtualizer remounts, appear as they are.
  const seen = { sessionID: "", ids: new Set<string>(), count: 0 }

  const arrivals = createMemo(() => {
    const sessionID = input.sessionID()
    const rows = input.projection.rows()
    const loaded = seen.sessionID === sessionID && seen.ids.size > 0
    // A message the user just sent or the queue just delivered lands past the previous end. Paging older
    // history prepends rows instead, and those must not animate in.
    const appended = seen.sessionID === sessionID && rows.length > seen.count
    const arrived = new Set<string>()

    if (seen.sessionID !== sessionID) seen.ids.clear()
    seen.sessionID = sessionID
    seen.count = rows.length
    rows.forEach((row, index) => {
      if (!Predicate.isTagged(row, "UserMessage") || seen.ids.has(row.userMessageID)) return
      seen.ids.add(row.userMessageID)

      if (loaded && appended && index >= rows.length - 4) arrived.add(row.userMessageID)
    })

    return arrived
  })

  const arriving = (messageID: string) => untrack(() => arrivals().delete(messageID))

  const run = (messageID: string) =>
    createMemo(() => runs().get(messageID), undefined, {
      equals: (a, b) => a?.above === b?.above && a?.below === b?.below,
    })

  const phase = (messageID: string) => viewTurnPhase(input.projection.turnPhaseByID().get(messageID) ?? IDLE_TURN_PHASE)

  const duration = (messageID: string) => {
    const user = input.projection.messageByID().get(messageID)

    if (user?.type !== "user") return null

    const message = input.projection
      .assistantMessagesByParent()
      .get(messageID)
      ?.findLast((message) => message.time.completed !== undefined)

    if (message?.time.completed === undefined || message.time.completed < user.time.created) return undefined

    return SessionTurn.duration(turns().messages, message, {
      index: turns().indexes.get(message.id),
      legacy: turns().legacy,
    })
  }

  const copyContentID = (messageID: string) => {
    if (phase(messageID).hideCopy) return null

    const message = input.projection
      .assistantMessagesByParent()
      .get(messageID)
      ?.findLast((message) => message.content.some((content) => content.type === "text" && !!content.text.trim()))

    return message
      ? Timeline.contentEntries(message).findLast(
          (entry) => entry.content.type === "text" && !!entry.content.text.trim(),
        )?.id
      : undefined
  }

  const padding = () => input.padding?.() ?? "px-4 md:px-6"

  const indexGroupContents = (refs: PartRef[]) => {
    const result = new Map<string, Map<string, SessionMessageAssistant["content"][number]>>()
    refs.forEach((ref) => {
      if (result.has(ref.messageID)) return
      const contents = new Map<string, SessionMessageAssistant["content"][number]>()
      const message = input.projection.messageByID().get(ref.messageID)

      if (message?.type === "assistant") {
        Timeline.contentEntries(message).forEach((entry) => {
          // Match resolveContent's first entry when content IDs repeat.
          if (!contents.has(entry.id)) contents.set(entry.id, entry.content)
        })
      }

      result.set(ref.messageID, contents)
    })

    return result
  }

  const renderCommands = (group: Extract<PartGroup, { type: "commands" }>, onSizeChange?: () => void) => {
    const contents = createMemo(() => indexGroupContents(group.refs))

    // Every item is the tool's own renderer, so a command keeps its output, an edit its diff and a read its file.
    const items = createMemo(() =>
      group.refs.flatMap((ref) => {
        const content = contents().get(ref.messageID)?.get(ref.partID)

        return content?.type === "tool" ? [{ ref, content }] : []
      }),
    )

    // A background shell reports `completed` while its metadata still says it is running.
    const running = (tool: SessionMessageAssistant["content"][number]) => {
      if (tool.type !== "tool") return false

      return (
        tool.state.status === "streaming" ||
        tool.state.status === "running" ||
        ("metadata" in tool.state && tool.state.metadata?.status === "running")
      )
    }

    const live = createMemo(() => items().some((item) => running(item.content)))

    // The entry opens itself while something runs, and stays open once it settles so the output stays in place.
    const [openedLive, setOpenedLive] = createSignal(false)
    createEffect(() => {
      if (live()) setOpenedLive(true)
    })

    const disclosureKey = `commands:${group.key}`
    const open = () => input.disclosure.value(disclosureKey) ?? (live() || openedLive())

    return (
      <div
        data-component="commands-group"
        data-timeline-part-ids={group.refs.map((ref) => ref.partID).join(",")}
        class="w-full min-w-0"
      >
        <button
          type="button"
          data-slot="commands-group-trigger"
          class="group flex items-center gap-1.5 text-13-regular leading-text-compact text-v2-text-text-faint hover:text-v2-text-text-base"
          aria-expanded={open()}
          onClick={() => {
            input.disclosure.set(disclosureKey, !open())
            onSizeChange?.()
          }}
        >
          <Icon name="terminal" size="small" />
          <span>
            <TextShimmer text={i18n.t("ui.messagePart.commands.label")} active={live()} />
          </span>
          {/* The disclosure arrow keeps its slot so revealing it never shifts the label. */}
          <span
            data-slot="commands-group-disclosure"
            data-open={open() ? "" : undefined}
            class="flex w-3 shrink-0 items-center justify-center opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 data-[open]:opacity-100"
          >
            <Icon
              name="chevron-right"
              size="small"
              class={open() ? "rotate-90 transition-transform" : "transition-transform"}
            />
          </span>
        </button>
        <div
          data-slot="commands-group-content"
          data-open={open() ? "" : undefined}
          aria-hidden={!open()}
          class="grid transition-[grid-template-rows] duration-[160ms] ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none"
          classList={{ "[grid-template-rows:1fr]": open(), "[grid-template-rows:0fr]": !open() }}
        >
          <div class="min-h-0 overflow-hidden">
            <div data-slot="commands-group-list" class="mt-1 flex w-full min-w-0 flex-col gap-1 pl-5">
              {/* Positional identity keeps each tool's DOM while its output streams, and part IDs key the disclosure. */}
              <Index each={items()}>
                {(item) => {
                  const tool = () => item().content
                  const itemKey = () => `${disclosureKey}:tool:${item().ref.partID}`
                  const itemRunning = () => running(tool())
                  // A command opens itself while it runs and keeps its output in place once it settles.
                  const [ranLive, setRanLive] = createSignal(false)
                  createEffect(() => {
                    if (itemRunning()) setRanLive(true)
                  })

                  return (
                    <div data-slot="commands-group-item" data-timeline-part-id={item().ref.partID} class="min-w-0">
                      <ToolDisplay
                        id={item().ref.partID}
                        tool={tool().name}
                        input={currentToolInput(tool())}
                        metadata={currentToolMetadata(tool())}
                        output={currentToolOutput(tool())}
                        error={currentToolError(tool())}
                        status={tool().state.status}
                        defaultOpen={contentDefaultOpen(tool()) || ranLive()}
                        open={input.disclosure.value(itemKey())}
                        onOpenChange={(open) => input.disclosure.set(itemKey(), open)}
                        deferContent
                        virtualizeDiff={false}
                        onContentRendered={onSizeChange}
                      />
                    </div>
                  )
                }}
              </Index>
            </div>
          </div>
        </div>
      </div>
    )
  }

  const renderAssistant = (row: Accessor<TimelineRow.AssistantPart>, onSizeChange?: () => void) => {
    // A hidden shell placement removes the command and its output from the transcript, failures included.
    const hideShell = (item: SessionMessageAssistant["content"][number]) =>
      item.type === "tool" &&
      timelineCategory(item) === "shell" &&
      input.timelineDetail?.().shell.placement === "hidden"

    if (row().group.type === "context") {
      const parts = createMemo(() => {
        const group = row().group

        if (group.type !== "context") return []
        const contents = indexGroupContents(group.refs)
        const streaming = phase(row().userMessageID).streamingReasoningRef

        return group.refs.flatMap<ContextGroupPart>((ref) => {
          const content = contents.get(ref.messageID)?.get(ref.partID)

          if (content?.type === "tool") {
            if (hideShell(content)) return []
            patchPartKeys.set(content, `${ref.messageID}:${ref.partID}`)

            return [content]
          }

          if (content?.type === "reasoning")
            return [
              {
                ...content,
                id: ref.partID,
                streaming: sameRef(streaming, ref),
              },
            ]
          const message = input.projection.messageByID().get(ref.messageID)

          if (content?.type === "text" && message?.type === "assistant")
            return [
              {
                type: "text",
                id: ref.partID,
                render: () => <SessionAssistantContent message={message} content={content} contentID={ref.partID} />,
              },
            ]

          if (ref.messageID !== ref.partID || !message) return []

          if (message.type === "shell")
            return [
              {
                type: "shell",
                id: ref.partID,
                render: () => <Shell messageID={ref.messageID} grouped onSizeChange={onSizeChange} />,
              },
            ]

          if (message.type !== "assistant" && message.type !== "user")
            return [{ type: "notice", id: ref.partID, render: () => <Notice messageID={ref.messageID} grouped /> }]

          return []
        })
      })

      const key = () => `context:${row().group.key}`

      return (
        <div class="contents" data-notices-only={parts().every((part) => part.type === "notice") ? "" : undefined}>
          <SessionContextToolGroup
            parts={parts()}
            patchGroupKey={(tools) => {
              const parts = tools.map((tool) => patchPartKeys.get(tool)!)

              // After a split, only the subgroup with the earliest surviving member keeps the old anchor.
              const key =
                parts
                  .map((part) => patchGroupKeys.get(part))
                  .find((key) => key !== undefined && parts.includes(patchOwners().get(key)!)) ?? parts[0]!

              parts.forEach((part) => patchGroupKeys.set(part, key))

              return key
            }}
            reasoningDefaultOpen={
              input.timelineDetail
                ? input.timelineDetail().thinking.details === "expanded"
                : input.reasoningMode() === "full"
            }
            reasoningOpen={(id) => input.disclosure.value(id)}
            onReasoningOpenChange={(id, open) => input.disclosure.set(id, open)}
            toolDefaultOpen={(tool) =>
              input.timelineDetail || tool.name === "execute" ? contentDefaultOpen(tool) : false
            }
            toolOpen={(id) => input.disclosure.value(`${row().group.key}:tool:${id}`)}
            onToolOpenChange={(id, open) => input.disclosure.set(`${row().group.key}:tool:${id}`, open)}
            fileOpen={(path) =>
              input.disclosure.value(`patch:${path}`) ?? input.timelineDetail?.().edit.details === "expanded"
            }
            onFileOpenChange={(path, open) => input.disclosure.set(`patch:${path}`, open)}
            open={input.disclosure.value(key()) === true}
            busy={
              phase(row().userMessageID).live &&
              input.projection.lastAssistantGroupKey().get(row().userMessageID) === row().group.key
            }
            onOpenChange={(open) => input.disclosure.set(key(), open)}
            onSizeChange={onSizeChange}
          />
        </div>
      )
    }

    const group = row().group

    if (group.type === "commands") return renderCommands(group, onSizeChange)

    const ref = createMemo(() => {
      const group = row().group

      return group.type === "part" ? group.ref : undefined
    })

    const message = createMemo(() => {
      const current = ref()
      const message = current ? input.projection.messageByID().get(current.messageID) : undefined

      return message?.type === "assistant" ? message : undefined
    })

    const content = createMemo(() => {
      const current = ref()

      return current ? Timeline.resolveContent(message(), current.partID) : undefined
    })

    const defaultOpen = createMemo(() => {
      const item = content()

      return item ? contentDefaultOpen(item) : undefined
    })

    // Only the finished turn's footer part derives them, and only while the host shows sources.
    const turnSourcesValue = createMemo(() => {
      const current = ref()

      if (!sourcesHost?.enabled || !current || copyContentID(row().userMessageID) !== current.partID) return undefined

      const value = turnSources(
        input.projection.assistantMessagesByParent().get(row().userMessageID) ?? emptyAssistantMessages,
      )

      return value.steps.length > 0 ? value : undefined
    })

    const turnTokensPerSecond = createMemo(() => {
      const current = ref()

      if (!current || copyContentID(row().userMessageID) !== current.partID) return undefined

      const messages = input.projection.assistantMessagesByParent().get(row().userMessageID) ?? emptyAssistantMessages

      const last = messages.at(-1)

      if (!last) return undefined

      return SessionTurn.tokensPerSecond(turns().messages, last, {
        index: turns().indexes.get(last.id),
        legacy: turns().legacy,
      })
    })

    const disclosureKey = () => (content()?.type === "reasoning" ? ref()!.partID : row().group.key)

    return (
      <Show when={message()}>
        {(message) => (
          <Show when={content() && !hideShell(content()!) ? content() : undefined}>
            {(content) => (
              <SessionAssistantContent
                message={message()}
                content={content()}
                contentID={ref()!.partID}
                showAssistantCopyPartID={copyContentID(row().userMessageID)}
                onFork={
                  input.actions?.forkAfter
                    ? () =>
                        input.actions?.forkAfter?.({
                          sessionID: input.sessionID(),
                          messageID: message().id,
                        })
                    : undefined
                }
                turnDurationMs={duration(row().userMessageID)}
                turnTokensPerSecond={turnTokensPerSecond()}
                sources={turnSourcesValue()}
                onOpenSources={() => sourcesHost?.open(row().userMessageID)}
                defaultOpen={defaultOpen()}
                toolOpen={input.disclosure.value(disclosureKey()) ?? defaultOpen()}
                onToolOpenChange={(open) => input.disclosure.set(disclosureKey(), open)}
                onContentRendered={onSizeChange}
              />
            )}
          </Show>
        )}
      </Show>
    )
  }

  function contentDefaultOpen(item: SessionMessageAssistant["content"][number]) {
    if (item.type === "tool" && item.name === "execute") return true

    if (input.timelineDetail) {
      const category = timelineCategory(item)

      if (category === "shell" || category === "edit" || category === "thinking")
        return input.timelineDetail()[category].details === "expanded"
    }

    if (item.type === "reasoning") return input.reasoningMode() === "full"

    return currentContentDefaultOpen(item, input.shellToolDefaultOpen(), input.editToolDefaultOpen())
  }

  const notice = (message: SessionMessageInfo) => {
    // Instruction keys are stable identifiers; show the ones that name a known source instead of the raw key.
    const sourceLabel = (key: string) =>
      key === "core/project" ? i18n.t("ui.sessionTimeline.notice.instructionSource.project") : key

    // A reminder is wrapped in an English tag that must never reach the reader. The body is already localized.
    const reminderFirstLine = (value: string | undefined) => {
      const text = value?.trim()
      const body = text ? /^<system-reminder>([\s\S]*?)<\/system-reminder>$/.exec(text)?.[1]?.trim() : undefined

      return body?.split("\n").find((line) => line.trim())?.trim()
    }

    if (message.type === "agent-switched")
      return {
        label: i18n.t("ui.sessionTimeline.notice.agentChanged"),
        data: message.previous
          ? `${capitalizeAgent(message.previous)} → ${capitalizeAgent(message.agent)}`
          : capitalizeAgent(message.agent),
      }

    if (message.type === "model-switched") return undefined

    if (message.type === "skill") return { label: i18n.t("ui.tool.skill"), data: message.name }

    if (message.type === "system") {
      const sources = Array.isArray(message.metadata?.instructionSources)
        ? message.metadata.instructionSources.filter(Predicate.isString)
        : undefined

      if (message.metadata?.notice === "instructions" && sources?.length)
        return {
          label: i18n.t("ui.sessionTimeline.notice.instructionsUpdated"),
          items: sources.map(sourceLabel),
        }
      const prefix = "Instructions updated: "

      if (message.description?.startsWith(prefix)) {
        const keys = message.description
          .slice(prefix.length)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)

        return {
          label: i18n.t("ui.sessionTimeline.notice.instructionsUpdated"),
          items: keys.map(sourceLabel),
        }
      }

      const reminder = reminderFirstLine(message.description ?? message.text)

      if (reminder) return { label: i18n.t("ui.sessionTimeline.notice.systemReminder"), data: reminder }

      return { label: message.description ?? message.text }
    }

    if (message.type !== "synthetic") return undefined

    // The revert marker is bookkeeping for the model, never a row the reader sees.
    if (message.metadata?.revert !== undefined) return undefined

    if (message.metadata?.notice === "restart") return { label: i18n.t("ui.sessionTimeline.notice.restart") }

    if (message.metadata?.notice === "background")
      return { label: i18n.t("ui.sessionTimeline.notice.background") }

    if (message.metadata?.notice === "memory" || Array.isArray(message.metadata?.memories))
      return { label: memoryNoticeLabel(i18n, message.metadata?.memories) }

    if (message.metadata?.notice === "context") return { label: i18n.t("ui.answer.context.change") }

    // PMT ISSUE [261228]: give guard notices a dedicated title instead of the generic system reminder.
    if (message.metadata?.notice === "exploration-guard")
      return { label: i18n.t("ui.sessionTimeline.notice.explorationGuard") }

    if (message.description === "Continuing after restart")
      return { label: i18n.t("ui.sessionTimeline.notice.restart") }
    const source = message.metadata?.source

    if (source === "subagent" || source === "shell") {
      const agent = message.metadata?.agent

      const actor =
        source === "shell"
          ? i18n.t("ui.tool.shell")
          : ((Predicate.isString(agent) ? taskAgentName(agent, data.store.agent) : undefined) ??
            i18n.t("ui.tool.agent.default"))

      const state = message.metadata?.state
      const outcome: Outcome = state === "error" || state === "cancelled" ? state : "completed"

      return {
        label: i18n.t(outcomeNoticeKey(outcome), { actor }),
        data: message.description,
        outcome,
        icon: outcomeNoticeIcon(outcome),
      }
    }

    const reminder = reminderFirstLine(message.description ?? message.text)

    if (reminder) return { label: i18n.t("ui.sessionTimeline.notice.systemReminder"), data: reminder }

    return { label: message.description ?? message.text }
  }

  const Frame = (props: { row: FramedTimelineRow; grow?: boolean; children: JSX.Element }) => (
    <div
      ref={(el) => {
        if (props.grow) growIn(el)
      }}
      id={Predicate.isTagged(props.row, "UserMessage") ? input.anchor?.(props.row.userMessageID) : undefined}
      data-message-id={props.row.userMessageID}
      data-timeline-row={props.row._tag}
      data-timeline-spacing={Predicate.isTagged(props.row, "AssistantPart") ? props.row.spacing : undefined}
      classList={{
        "min-w-0 w-full max-w-full": true,
        "md:max-w-session md:mx-auto": input.centered?.(),
        "pt-2": Predicate.isTagged(props.row, "AssistantPart") && props.row.spacing === "tool",
        "pt-4": Predicate.isTagged(props.row, "AssistantPart") && props.row.spacing === "content",
        "pt-6": Predicate.isTagged(props.row, "Error"),
      }}
    >
      <div data-component="session-turn" class="min-w-0 w-full relative" style={{ height: "auto" }}>
        {props.children}
      </div>
    </div>
  )

  function Notice(props: { messageID: string; grouped?: boolean; wake?: boolean }) {
    const inset = () => (props.grouped ? "" : padding())
    const message = createMemo(() => input.projection.messageByID().get(props.messageID))

    const compaction = createMemo(() => {
      const value = message()

      return value?.type === "compaction" ? value : undefined
    })

    const compactionError = createMemo(() => {
      const value = compaction()

      if (value?.status !== "failed") return ""

      return unwrapErrorMessage(value.error.message)
    })

    const moved = createMemo(() => {
      const value = message()

      return value?.type === "location-switched" ? value : undefined
    })

    const model = createMemo(() => {
      const value = message()

      if (value?.type !== "model-switched") return undefined
      const match = data.store.provider?.all?.get(value.model.providerID)
      const variantOnly = value.previous?.providerID === value.model.providerID && value.previous.id === value.model.id
      const variant = value.model.variant ?? "default"

      return {
        providerID: value.model.providerID,
        variant: variantOnly ? undefined : value.model.variant,
        label: variantOnly
          ? variant === "default"
            ? i18n.t("ui.sessionTimeline.notice.variantDefault")
            : i18n.t("ui.sessionTimeline.notice.variantSwitched", { variant })
          : i18n.t("ui.sessionTimeline.notice.modelSwitched", {
              model: match?.models?.[value.model.id]?.name ?? value.model.id,
            }),
      }
    })

    // A background wake that opened its own turn carries its report: the call it interrupts sits far
    // above (often folded), so the notice reads as an expandable completion block with the command
    // and the captured output, matching the tool row that started the job.
    const report = createMemo(() => {
      if (!props.wake) return
      const value = message()

      if (value?.type !== "synthetic") return
      const source = value.metadata?.source

      if (source !== "shell" && source !== "subagent") return
      const summary = notice(value)
      const state = value.metadata?.state
      const outcome: Outcome = state === "error" || state === "cancelled" ? state : "completed"

      return {
        title: summary?.label ?? "",
        subtitle: summary?.data,
        command: source === "shell" ? value.description : undefined,
        output: noticeBody(value),
        icon: source === "shell" ? ("console" as const) : ("task" as const),
        outcome,
      }
    })

    const content = createMemo(() => {
      const value = message()

      if (!value || report()) return undefined

      return notice(value)
    })

    const childID = createMemo(() => {
      const value = message()

      if (value?.type !== "synthetic" || value.metadata?.source !== "subagent") return
      const id = value.metadata.childID

      if (Predicate.isString(id) && id) return id
    })

    const href = createMemo(() => {
      const id = childID()

      if (id) return data.sessionHref?.(id)
    })

    // A finished background shell jumps to its call, as its activity pill does.
    const shellID = createMemo(() => {
      const value = message()

      if (!input.revealPart || value?.type !== "synthetic" || value.metadata?.source !== "shell") return
      const id = value.metadata.shellID

      if (Predicate.isString(id) && id) return id
    })

    const clickable = createMemo(() => !!shellID() || !!(childID() && (data.navigateToSession || href())))

    const open = () => {
      const shell = shellID()

      if (shell) return void input.revealPart?.(shell)
      const id = childID()

      if (id) data.navigateToSession?.(id)
    }

    const navigate = (event: MouseEvent) => {
      if (!shellID() && (!childID() || !data.navigateToSession)) return

      if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      event.preventDefault()
      open()
    }

    const navigateKey = (event: KeyboardEvent) => {
      if (!clickable() || href()) return

      if (event.key !== "Enter" && event.key !== " ") return
      event.preventDefault()
      open()
    }

    return (
      <>
        <Show when={report()}>
          {(report) => (
            <div
              data-slot="session-timeline-notice"
              data-wake="true"
              data-outcome={report().outcome}
              class={`w-full ${props.grouped ? "" : padding()}`}
            >
              <BasicTool
                icon={report().icon}
                hasContent
                compact
                rail={false}
                defaultOpen={false}
                open={input.disclosure.value(props.messageID)}
                onOpenChange={(open) => input.disclosure.set(props.messageID, open)}
                trigger={{
                  title: report().title,
                  titleClass: outcomeNoticeColor(report().outcome),
                  subtitle: report().subtitle,
                }}
                onSubtitleClick={clickable() ? open : undefined}
              >
                <ConsoleOutput command={report().command} output={report().output} />
              </BasicTool>
            </div>
          )}
        </Show>
        <Show when={compaction()}>
          {(message) => (
            <div data-slot="session-turn-message-container" class={`w-full ${inset()}`}>
              <div data-slot="session-turn-compaction">
                <SessionCompactionMessage message={message()} error={compactionError()} />
              </div>
            </div>
          )}
        </Show>
        <Show
          when={moved()}
          fallback={
            <Show
              when={model()}
              fallback={
                <Show when={content()}>
                  {(content) => (
                    <Show
                      when={content().items?.length}
                      fallback={
                        <Dynamic
                          component={href() ? "a" : "div"}
                          data-slot="session-timeline-notice"
                          data-outcome={content().outcome}
                          class={`block w-full truncate ${props.grouped ? "py-1" : "pt-3 pb-1"} text-13-regular leading-text-compact text-v2-text-text-faint ${inset()}`}
                          classList={{ "cursor-pointer hover:text-v2-text-text-base": clickable() }}
                          href={href()}
                          role={clickable() && !href() ? (shellID() ? "button" : "link") : undefined}
                          tabIndex={clickable() && !href() ? 0 : undefined}
                          onClick={navigate}
                          onKeyDown={navigateKey}
                        >
                          <Show when={content().icon}>
                            {(icon) => (
                              <Icon
                                name={icon()}
                                size="normal"
                                class={`inline-block align-top me-1.5 ${outcomeNoticeColor(content().outcome)}`}
                              />
                            )}
                          </Show>
                          <bdi
                            dir="auto"
                            class={`font-medium ${outcomeNoticeColor(content().outcome)}`}
                            classList={{ "text-v2-text-text-faint": message()?.type === "agent-switched" }}
                          >
                            {content().label}
                          </bdi>
                          <Show when={content().data}>
                            {(data) => (
                              <span classList={{ "ms-2": message()?.type === "agent-switched" }}>
                                <Show when={message()?.type !== "agent-switched"}>{" · "}</Show>
                                <bdi dir="auto">{data()}</bdi>
                              </span>
                            )}
                          </Show>
                        </Dynamic>
                      }
                    >
                      <div data-slot="session-timeline-notice" class={`w-full py-1 ${inset()}`}>
                        <div class="flex min-h-5 min-w-0 items-center gap-2 overflow-hidden">
                          <bdi
                            dir="auto"
                            class="shrink-0 text-[15px] font-medium leading-text-compact tracking-[-0.04px] text-v2-text-text-faint"
                          >
                            {content().label}
                          </bdi>
                          <For each={content().items}>
                            {(item) => (
                              <bdi
                                dir="auto"
                                class="min-w-0 truncate text-[15px] font-regular leading-text-compact tracking-[-0.04px] text-v2-text-text-faint"
                              >
                                {item}
                              </bdi>
                            )}
                          </For>
                        </div>
                      </div>
                    </Show>
                  )}
                </Show>
              }
            >
              {(model) => (
                <div data-slot="session-timeline-notice" data-type="model-switched" class={`w-full py-2 ${inset()}`}>
                  <TimelineSeparator label={model().label} providerID={model().providerID} variant={model().variant} />
                </div>
              )}
            </Show>
          }
        >
          {(message) => (
            <div data-slot="session-timeline-notice" data-type="location-switched" class={`w-full py-2 ${inset()}`}>
              <TimelineSeparator
                label={i18n.t("ui.sessionTimeline.notice.movedTo")}
                value={message().location.directory}
                tooltip={i18n.t("ui.sessionTimeline.notice.movedTooltip")}
              />
            </div>
          )}
        </Show>
      </>
    )
  }

  function Shell(props: { messageID: string; grouped?: boolean; onSizeChange?: () => void }) {
    const message = createMemo(() => {
      const value = input.projection.messageByID().get(props.messageID)

      return value?.type === "shell" ? value : undefined
    })

    const defaultOpen = createMemo(() => {
      if (!input.timelineDetail) return input.shellToolDefaultOpen()

      return input.timelineDetail().shell.details === "expanded"
    })

    // A hidden shell placement removes the row outright; a failed command must not resurface its own text.
    const hidden = createMemo(() => input.timelineDetail?.().shell.placement === "hidden")

    return (
      <Show when={hidden() ? undefined : message()}>
        {(message) => (
          <div data-slot="session-turn-message-container" class={`w-full ${props.grouped ? "" : padding()}`}>
            <SessionShellMessage
              message={message()}
              defaultOpen={defaultOpen()}
              open={input.disclosure.value(message().id) ?? (input.timelineDetail ? defaultOpen() : undefined)}
              onOpenChange={(open) => input.disclosure.set(message().id, open)}
              onContentRendered={props.onSizeChange}
            />
          </div>
        )}
      </Show>
    )
  }

  function TurnDiff(props: { row: TimelineRow.TurnDiff; onSizeChange?: () => void }) {
    const render = ToolRegistry.render("patch") ?? GenericTool
    // Until the diff loads, list the paths the turn's steps recorded, without change counts.
    const turn = () => ({ sessionID: input.sessionID(), from: props.row.from })
    const diffs = () => data.turnDiff?.get(turn())
    const paths = () => diffs()?.map((diff) => diff.file) ?? props.row.files
    const showAllKey = () => `turn-diff:${props.row.messageID}`
    const showAll = () => input.disclosure.value(showAllKey()) === true
    const limit = <T,>(items: readonly T[]) => (showAll() ? items : items.slice(0, turnDiffFileLimit))
    const overflow = () => paths().length > turnDiffFileLimit
    const fileKey = (path: string) => `turn-diff:${props.row.messageID}:file:${path}`

    createEffect(() => data.turnDiff?.load(turn()))

    return (
      <Show when={data.turnDiff && paths().length > 0}>
        <div data-slot="session-turn-diffs" class="flex flex-col gap-2 pt-4">
          <div class="flex h-6 min-w-0 items-center gap-2">
            <span class="text-14-medium text-v2-text-text-base tabular-nums">
              {i18n.plural("ui.sessionTurn.diffs.changed", paths().length)}
            </span>
            <DiffChanges changes={[...(diffs() ?? props.row.stats)]} />
            <Show when={overflow()}>
              <button
                type="button"
                class="ml-auto text-14-regular text-v2-text-text-accent"
                onClick={() => input.disclosure.set(showAllKey(), !showAll())}
              >
                {showAll() ? i18n.t("ui.sessionTurn.diffs.showLess") : i18n.t("ui.sessionTurn.diffs.showAll")}
              </button>
            </Show>
          </div>
          <Dynamic
            component={render}
            tool="patch"
            input={{}}
            metadata={{ files: limit(diffs() ?? []) }}
            pendingFiles={diffs() ? undefined : limit(props.row.files)}
            status="completed"
            fileOpen={(path: string) => input.disclosure.value(fileKey(path))}
            onFileOpenChange={(path: string, open: boolean) => input.disclosure.set(fileKey(path), open)}
            deferContent
            virtualizeDiff={false}
            onContentRendered={props.onSizeChange}
          />
        </div>
      </Show>
    )
  }

  // A run's messages sit as close as the iOS app's (4 px); the gap springs open as a message leaves.
  function TurnGap(props: { messageID: string }) {
    let element: HTMLDivElement | undefined
    const joined = run(props.messageID)
    springStyle(
      () => element,
      () => ({ height: joined()?.above ? 4 : 16 }),
      (el, value) => {
        el.style.height = `${value.height}px`
      },
      // Closing up as a message joins is instant; the joining message grows in instead.
      { ...userRunSpring, snap: () => !!joined()?.above },
    )

    return (
      <div
        ref={element}
        data-timeline-row="TurnGap"
        aria-hidden="true"
        style={{ height: untrack(joined)?.above ? "4px" : "16px" }}
      />
    )
  }

  const render = (row: Accessor<TimelineRow.TimelineRow>, onSizeChange?: () => void) => {
    if (Predicate.isTagged(row(), "TurnGap")) return <TurnGap messageID={row().userMessageID} />

    // The host owns live status and renders this slot itself.
    if (Predicate.isTagged(row(), "Activity")) return null

    if (Predicate.isTagged(row(), "UserMessage")) {
      const current = () => {
        const value = row()

        if (!Predicate.isTagged(value, "UserMessage")) throw new Error("Expected a user-message timeline row")

        return value
      }

      const message = createMemo(() => {
        const value = input.projection.messageByID().get(current().userMessageID)

        return value?.type === "user" ? value : undefined
      })

      const context = createMemo(() => input.projection.userContextByID().get(current().userMessageID))
      const previous = createMemo(() => input.projection.previousSelectionByID().get(current().userMessageID))
      const joined = run(current().userMessageID)
      const grow = arriving(current().userMessageID)

      return (
        <Frame row={current()} grow={grow}>
          <Show when={message()}>
            {(message) => {
              const presentation = () => input.presentation(message())

              return (
                <div data-slot="session-turn-message-container" class={`w-full ${padding()}`}>
                  <div data-slot="session-turn-message-content" aria-live="off">
                    <SessionUserMessage
                      sessionID={input.sessionID()}
                      message={message()}
                      displayText={presentation()?.displayText}
                      comments={presentation()?.comments}
                      references={presentation()?.references}
                      voice={presentation()?.voice}
                      historicalAgent={context()?.agent ?? ""}
                      historicalModel={context()?.model ?? { id: "", providerID: "" }}
                      previousSelection={previous()}
                      actions={input.actions}
                      run={joined()}
                      expanded={input.disclosure.value(`user-expanded:${message().id}`)}
                      onExpandedChange={(open) => input.disclosure.set(`user-expanded:${message().id}`, open)}
                    />
                  </div>
                </div>
              )
            }}
          </Show>
        </Frame>
      )
    }

    if (Predicate.isTagged(row(), "Shell")) {
      const current = () => {
        const value = row()

        if (!Predicate.isTagged(value, "Shell")) throw new Error("Expected a shell timeline row")

        return value
      }

      return (
        <Frame row={current()}>
          <Shell messageID={current().messageID} />
        </Frame>
      )
    }

    if (Predicate.isTagged(row(), "Notice")) {
      const current = () => {
        const value = row()

        if (!Predicate.isTagged(value, "Notice")) throw new Error("Expected a notice timeline row")

        return value
      }

      return (
        <Frame row={current()}>
          <Notice messageID={current().messageID} wake={current().userMessageID === current().messageID} />
        </Frame>
      )
    }

    if (Predicate.isTagged(row(), "TurnDivider")) {
      const current = () => {
        const value = row()

        if (!Predicate.isTagged(value, "TurnDivider")) throw new Error("Expected a turn-divider timeline row")

        return value
      }

      return (
        <Frame row={current()}>
          <div data-slot="session-turn-message-container" class={`w-full ${padding()}`}>
            <div data-slot="session-turn-compaction">
              <div class="py-2">
                <TimelineSeparator label={i18n.t("ui.message.interrupted")} />
              </div>
            </div>
          </div>
        </Frame>
      )
    }

    if (Predicate.isTagged(row(), "CompactionQueued")) {
      const current = () => {
        const value = row()

        if (!Predicate.isTagged(value, "CompactionQueued")) throw new Error("Expected a queued-compaction timeline row")

        return value
      }

      return (
        <Frame row={current()}>
          <div data-slot="session-turn-message-container" class={`w-full ${padding()}`}>
            <div data-slot="session-turn-compaction">
              <SessionCompactionQueued />
            </div>
          </div>
        </Frame>
      )
    }

    if (Predicate.isTagged(row(), "AssistantPart")) {
      const current = () => {
        const value = row()

        if (!Predicate.isTagged(value, "AssistantPart")) throw new Error("Expected an assistant-part timeline row")

        return value
      }

      // Construct once per row key, not inside JSX that reruns when group refs change.
      const content = renderAssistant(current, onSizeChange)

      return (
        <Frame row={current()}>
          <div data-slot="session-turn-message-container" class={`w-full ${padding()}`}>
            <div data-slot="session-turn-assistant-content" aria-hidden={phase(current().userMessageID).live}>
              {content}
            </div>
          </div>
        </Frame>
      )
    }

    if (Predicate.isTagged(row(), "Thinking")) {
      const current = () => {
        const value = row()

        if (!Predicate.isTagged(value, "Thinking")) throw new Error("Expected a thinking timeline row")

        return value
      }

      const content = createMemo(() => {
        const ref = current().ref
        const content = Timeline.resolveContent(input.projection.messageByID().get(ref.messageID), ref.partID)

        return content?.type === "reasoning" ? content : undefined
      })

      return (
        <Frame row={current()}>
          <div data-slot="session-turn-message-container" class={`w-full ${padding()}`}>
            <div data-slot="session-turn-thinking-row">
              <Show when={content()}>
                {(content) => (
                  <AssistantReasoningContent
                    id={current().ref.partID}
                    content={content()}
                    streaming
                    defaultOpen={
                      input.timelineDetail
                        ? input.timelineDetail().thinking.details === "expanded"
                        : input.reasoningMode() === "full"
                    }
                    open={
                      input.disclosure.value(current().ref.partID) ??
                      (input.timelineDetail ? input.timelineDetail().thinking.details === "expanded" : undefined)
                    }
                    onOpenChange={(open) => input.disclosure.set(current().ref.partID, open)}
                    onContentRendered={onSizeChange}
                  />
                )}
              </Show>
            </div>
          </div>
        </Frame>
      )
    }

    if (Predicate.isTagged(row(), "TurnDiff")) {
      const current = () => {
        const value = row()

        if (!Predicate.isTagged(value, "TurnDiff")) throw new Error("Expected a turn-diff timeline row")

        return value
      }

      return (
        <Frame row={current()}>
          <div data-slot="session-turn-message-container" class={`w-full ${padding()}`}>
            <TurnDiff row={current()} onSizeChange={onSizeChange} />
          </div>
        </Frame>
      )
    }

    if (Predicate.isTagged(row(), "Retry")) {
      const current = () => {
        const value = row()

        if (!Predicate.isTagged(value, "Retry")) throw new Error("Expected a retry timeline row")

        return value
      }

      return (
        <Frame row={current()}>
          <div data-slot="session-turn-message-container" class={`w-full ${padding()}`}>
            <SessionRetry
              status={{ type: "retry", attempt: current().attempt, message: current().message, next: current().next }}
              show={input.projection.activeMessageID() === current().userMessageID}
            />
          </div>
        </Frame>
      )
    }

    const current = () => {
      const value = row()

      if (!Predicate.isTagged(value, "Error")) throw new Error("Expected an error timeline row")

      return value
    }

    const usageLimit = createMemo(() => {
      const kind = current().kind

      if (kind !== "free-limit" && kind !== "go-limit") return

      const keys =
        kind === "go-limit"
          ? ({ title: "ui.sessionTurn.goLimit.title", lineReset: "ui.sessionTurn.goLimit.lineReset" } as const)
          : ({ title: "ui.sessionTurn.freeLimit.title", lineReset: "ui.sessionTurn.freeLimit.lineReset" } as const)

      const at = current().resetAt

      if (at === undefined || !Number.isFinite(at) || Number.isNaN(new Date(at).getTime())) return i18n.t(keys.title)

      const now = Date.now()
      const sameDay = new Date(at).toDateString() === new Date(now).toDateString() && at - now < 86_400_000

      const time = new Intl.DateTimeFormat(
        i18n.locale(),
        sameDay ? { timeStyle: "short" } : { dateStyle: "medium", timeStyle: "short" },
      ).format(at)

      return i18n.t(keys.lineReset, { time })
    })

    // A budget pauses paid models, or only the ones it covers, until it resets at the start of a month.
    const budgetLimit = createMemo(() => {
      const kind = current().kind

      if (kind !== "budget-limit" && kind !== "model-budget-limit") return
      const at = current().resetAt

      const time =
        at === undefined
          ? undefined
          : new Intl.DateTimeFormat(i18n.locale(), {
              month: "short",
              day: "numeric",
              hour: "numeric",
              minute: "2-digit",
              timeZoneName: "shortOffset",
            }).format(at)

      if (kind === "budget-limit")
        return {
          text: time
            ? i18n.t("ui.sessionTurn.budgetLimit.all", { time })
            : i18n.t("ui.sessionTurn.budgetLimit.allUntilReset"),
          action: i18n.t("ui.sessionTurn.budgetLimit.useFreeModel"),
        }

      return {
        text: time
          ? i18n.t("ui.sessionTurn.budgetLimit.models", { time })
          : i18n.t("ui.sessionTurn.budgetLimit.modelsUntilReset"),
        action: i18n.t("ui.sessionTurn.budgetLimit.switchModel"),
      }
    })

    return (
      <Frame row={current()}>
        <div data-slot="session-turn-message-container" class={`w-full ${padding()}`}>
          <Switch fallback={<SessionError message={current().text} />}>
            <Match when={budgetLimit()}>
              {(notice) => (
                <div
                  role="status"
                  class="text-[15px] font-regular leading-text-compact tracking-[-0.04px] text-v2-text-text-muted"
                >
                  {notice().text}
                  <Show when={input.actions?.chooseModel}>
                    {(choose) => (
                      <>
                        <span aria-hidden="true">{" · "}</span>
                        <button
                          type="button"
                          class="font-medium text-v2-text-text-base hover:underline focus-visible:underline focus-visible:outline-none"
                          onClick={() => choose()()}
                        >
                          {notice().action}
                        </button>
                      </>
                    )}
                  </Show>
                </div>
              )}
            </Match>
            <Match when={usageLimit()}>
              {(text) => (
                <div
                  role="status"
                  class="text-[15px] font-regular leading-text-compact tracking-[-0.04px] text-v2-text-text-muted"
                >
                  {text()}
                </div>
              )}
            </Match>
          </Switch>
        </div>
      </Frame>
    )
  }

  function Row(props: { row: Accessor<TimelineRow.TimelineRow>; onSizeChange?: () => void }) {
    return (
      <Show when={TimelineRow.key(props.row())} keyed>
        {(_key) => render(props.row, props.onSizeChange)}
      </Show>
    )
  }

  return { Row }
}

function capitalizeAgent(agent: string) {
  return agent.slice(0, 1).toUpperCase() + agent.slice(1)
}

function outcomeNoticeIcon(outcome: Outcome) {
  if (outcome === "error") return "warning"

  if (outcome === "cancelled") return "circle-ban-sign"
}

function outcomeNoticeColor(outcome: Outcome | undefined) {
  if (!outcome) return ""

  if (outcome === "error") return "text-v2-state-fg-danger"

  if (outcome === "cancelled")
    return "text-[var(--v2-yellow-900)] [[data-color-scheme=dark]_&]:text-v2-state-fg-warning"

  return "text-v2-text-text-code-accent"
}

function outcomeNoticeKey(state: string | undefined) {
  if (state === "error") return "ui.sessionTimeline.notice.failed"

  if (state === "cancelled") return "ui.sessionTimeline.notice.cancelled"

  return "ui.sessionTimeline.notice.finished"
}

// Wake reports arrive wrapped in the tag the core notification builds (see shell/result.ts). The
// command attribute can embed `>` (as in `2>&1`), so the body is cut between the opening tag and
// its closing pair rather than re-parsing attributes; the command text comes from the description.
function noticeBody(message: { text?: string }) {
  const raw = message.text?.trim() ?? ""
  const match = /^<(shell|subagent)\b(?:\s+[\w-]+="[^"]*")*\s*>([\s\S]*)<\/\1>$/.exec(raw)

  return (match?.[2] ?? raw).trim()
}

/** Brings a freshly sent or auto-delivered prompt in: the row grows from nothing while its content eases up into
    place and fades in, so a message joins the timeline instead of appearing. */
function growIn(el: HTMLElement) {
  if (prefersReducedMotion()) return
  const spring = Spring.fromDuration(0, { duration: 0.24, bounce: 0 })
  const content = el.firstElementChild
  let natural = 0
  el.style.height = "0px"
  el.style.overflow = "clip"
  el.toggleAttribute("data-timeline-grow", true)

  // The slide eases in with the height rather than racing it, so the text lands as the row finishes opening
  // instead of fading up inside a clipped edge.
  if (content instanceof HTMLElement) enter(content, { y: 6, duration: 260, easing: "cubic-bezier(0.4, 0, 0.2, 1)" })

  const remove = frameLoop.addMeasured(
    () => {
      natural = content instanceof HTMLElement ? content.offsetHeight : 0
    },
    (dt) => {
      if (!el.isConnected) return true
      spring.set(natural)
      const height = spring.step(dt)

      if (!spring.resting) {
        el.style.height = `${height}px`

        return true
      }

      el.style.height = ""
      el.style.overflow = ""
      el.toggleAttribute("data-timeline-grow", false)

      return false
    },
  )

  onCleanup(remove)
}
