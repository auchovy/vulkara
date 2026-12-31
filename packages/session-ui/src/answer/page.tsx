import {
  For,
  Index,
  Show,
  createContext,
  createEffect,
  createMemo,
  createRenderEffect,
  createSignal,
  createUniqueId,
  on,
  onCleanup,
  onMount,
  untrack,
  useContext,
  type Accessor,
  type JSX,
} from "solid-js"
import { createStore } from "solid-js/store"
import { Option, Predicate, Schema } from "effect"
import { HoverCard } from "@kobalte/core/hover-card"
import {
  mediaHashFromUri,
  type PromptAgentAttachment,
  type PromptAttachment,
  type PromptSkillAttachment,
  type SessionMessageAssistant,
  type SessionMessageInfo,
} from "@vulkara/client/promise"
import { DiffChanges } from "@vulkara/ui/diff-changes"
import { FileIcon } from "@vulkara/ui/file-icon"
import { getDirectory, getFilename } from "@vulkara/util/path"
import { Icon } from "@vulkara/ui/icon"
import { isIconName, type IconName } from "@vulkara/ui/icons/catalog"
import { IconButton } from "@vulkara/ui/icon-button"
import { Tooltip } from "@vulkara/ui/tooltip"
import { TextShimmer } from "@vulkara/ui/text-shimmer"
import { Spinner, type SpinnerState } from "@vulkara/ui/spinner"
import { useI18n, type UiI18nOrdinaryKey, type UiI18nPluralKey } from "@vulkara/ui/context/i18n"
import { hasMarkdownSyntax, Markdown } from "../components/markdown"
import { HighlightedText } from "../components/highlighted-text"
import { writeClipboard } from "../components/markdown-clipboard"
import { UserMessageActions } from "../message/user-message-actions"
import { agentLabel } from "../message/agent-label"
import { formatBytes, typeLabel } from "../components/message-file"
import type { SessionUserActions, SessionUserAttachmentReference } from "../actions"
import { File } from "../components/file"
import { changedFileDiff } from "../components/apply-patch-file"
import { resolveFileDiff } from "../components/session-diff"
import { createImagePreview } from "../components/image-preview"
import { localImagePath } from "../components/markdown-image"
import { DataContext } from "../context/data"
import { useMarkdown } from "../context/markdown"
import type { AnswerNavItem, AnswerNavigator } from "./answer-nav"
import { flowGapPx, MEMORY_SAVE_ERROR_KEY, projectTimeline, promptLabel } from "./project"
import {
  toolActivity,
  toolCommandDescription,
  toolDescription,
  toolError,
  // PMT ISSUE [261225]: 命令步骤行读取 metadata.exit 以在标题右侧显示退出码状态点。
  toolExitCode,
  toolImagePath,
  toolImages,
  toolInput,
  toolLabel,
  toolMark,
  toolOutput,
} from "./tool"
import { MemoryCard } from "./memory-card"
import { memoryItem, memoryItems, memoryNoticeLabel } from "./memory-items"
import { createRestoreState, transitionRestore, type RestoreEvent, type RestoreState } from "./restore-machine"
import { referenceCounts } from "../references/references"
import type {
  // PMT ISSUE [261228]: the opening timeline origin summarizes the turn's per-activity counts.
  ActivityCount,
  ChangedFile,
  ContextSource,
  GroupItem,
  NodePayload,
  ProcessActivity,
  Snapshot,
  TimelineChild,
  TimelineEntry,
  TimelineGroup,
  TimelineNode,
  TimelineTurn,
} from "./types"
import "./answer.css"

export type TranscriptView = "compact" | "standard" | "detailed" | "verbose"

export type CollapseTiming = "completion" | "next-input"

type RowDisclosure = {
  open: (key: string) => boolean | undefined
  toggle: (key: string, next: boolean) => void
}

const RowDisclosureContext = createContext<RowDisclosure>()

/** The session and its message actions, so an input row can offer revert, fork and its sent time. */
type MessageActionsValue = { sessionID?: string; actions?: SessionUserActions }

const MessageActionsContext = createContext<MessageActionsValue>({})

/** Where each capped group's reader stopped. The page owns it because virtualization unmounts remote rows. */
type GroupScrollTops = {
  readonly get: (key: string) => number | undefined
  readonly set: (key: string, top: number) => void
}

const GroupScrollTopsContext = createContext<GroupScrollTops>({
  get: () => undefined,
  set: () => {},
})

type ReplyTokens = NonNullable<SessionMessageAssistant["tokens"]>

/**
 * What the reply footer needs from the page's projection: the durable assistant message that carries the model and
 * agent, and the reply that closes each settled turn. The token totals come from the Session record and the loaded
 * transcript, so the footer reports whole-session usage without folding paged history itself.
 */
type ReplyMeta = {
  assistant: (messageID: string) => SessionMessageAssistant | undefined
  closingReply: (turn: number) => string | undefined
  sessionTokens: () => ReplyTokens | undefined
  epochUsage: () => { tokens: ReplyTokens; partial: boolean } | undefined
  /** Tokens summed over the turn's Step messages; the closing reply alone omits the tool steps before it. */
  turnTokens: (turn: number) => ReplyTokens | undefined
  /** How many references the answer's turn used, so the book mark only appears when there is something to list. */
  referenceCount: (messageID: string) => number
  openReferences?: (messageID: string) => void
}

const ReplyMetaContext = createContext<ReplyMeta>({
  assistant: () => undefined,
  closingReply: () => undefined,
  turnTokens: () => undefined,
  sessionTokens: () => undefined,
  epochUsage: () => undefined,
  referenceCount: () => 0,
})

export interface AnswerPageProps {
  readonly messages: () => readonly SessionMessageInfo[]
  /** Running token totals from the Session record, so a reply footer can report usage across paged history. */
  readonly sessionTokens?: () => ReplyTokens | undefined
  /** Older messages exist beyond the loaded window, so a folded range that reaches its start is incomplete. */
  readonly hasMoreHistory?: () => boolean
  /**
   * One Step's full injected sources, read on demand. Supply it when the messages in `messages` carry digests instead
   * of bodies; without it a source row lists its name and size but cannot be opened.
   */
  /**
   * Inputs still waiting behind the active turn. A background wake that has not been delivered yet
   * keeps riding the turn above instead of opening its block, as the row path does.
   */
  readonly pendingInputIDs?: () => ReadonlySet<string> | undefined
  readonly view?: TranscriptView
  readonly collapseTiming?: CollapseTiming
  /** The session these messages belong to, so a row's actions address the right session. */
  readonly sessionID?: string
  readonly actions?: SessionUserActions
  readonly class?: string
  /** The scroll container this page renders into. Placement is skipped until it exists. */
  readonly viewport?: () => HTMLDivElement | undefined
  /** The reader still follows the newest content, so layout changes must not restore an anchor. */
  readonly following?: () => boolean
  /**
   * The view is the routed session. A cached view outlives its DOM node: on a session switch the element leaves the
   * document, which zeroes its scroll offset, and it comes back on the next activation. Every activation therefore
   * starts a fresh restore attempt instead of trusting anything read at first mount.
   */
  readonly active?: () => boolean
  /** The row and offset the reader last stopped at. Re-read on each activation, so a cached view remembers its place. */
  readonly restore?: () => { readonly key: string; readonly offset: number } | undefined
  /**
   * The remembered row is not loaded, so restoring it is impossible. The host must settle the view at the newest
   * content: leaving it alone would park the reader at the windowed list's start offset, which reads as a jump to the
   * top of the transcript.
   */
  readonly onRestoreMiss?: () => void
  /**
   * The host's restore gate is up and owns the visible offset. While a gate may still be opening, a page-in must
   * not place the remembered row: that write would paint before the activation hides it and read as a jump.
   */
  readonly restorePending?: () => boolean
  /**
   * The host is fetching the page that holds the remembered row: the miss watchdog waits for that result instead of
   * judging the row lost while an anchor request is still in flight.
   */
  readonly restoreSeeking?: () => boolean
  /**
   * Bumped by the host on every content-height change while this activation still owes its placement: the offset
   * the transcript cannot reach is a not-yet, and the attempt re-measures with the growth under the host's gate.
   */
  readonly restoreTick?: () => number
  /**
   * The host has already decided this activation's landing (miss settled, first row, or a placement that revealed).
   * The page must not place the remembered row anymore, so a late-arriving row cannot move a revealed view.
   */
  readonly restoreSettled?: () => boolean
  /** The remembered row was placed and measured; the host lifts the restore gate once heights stop moving. */
  readonly onRestorePlaced?: (target: { readonly key: string; readonly offset: number }) => void
  /** Reports the row under the top edge, so the host can remember where the reader stopped. */
  readonly onPositionChange?: (position: { readonly key: string; readonly offset: number }) => void
  /** Registers the prompt outline, so the host can float it beside the scrollport and detach follow on a jump. */
  readonly setNavigator?: (navigator: AnswerNavigator | undefined) => void
  /**
   * Registers this page's own reveal. A row's content may sit outside the mounted window, where the host's DOM search
   * finds only a reserved box; this reveal expands what hides the row, mounts it, and scrolls it into view.
   */
  readonly setReveal?: (reveal: ((id: string, partID?: string) => boolean) | undefined) => void
  /** Opens a file the turn changed, so the change list under an answer leads to what it names. */
  readonly onOpenFile?: (path: string, from?: string) => void
  /** Opens the answer's reference list, keyed by the assistant message that closed the turn. */
  readonly onOpenReferences?: (messageID: string) => void
  /** Fetches full bodies for summary messages when a step is opened. */
  readonly hydrateStep?: (messageIDs: readonly string[]) => void
}

/** Space between the sticky header and the prompt a jump places at the top edge. */
const NAV_ANCHOR_INSET = 12

/** Rows mounted per frame when an opened step is very long; small steps mount at once. */
const GROUP_MOUNT_CHUNK = 32

const STEP_LIVE = {
  thinking: "ui.answer.step.thinking",
  read: "ui.answer.step.read",
  readImage: "ui.answer.step.readImage",
  search: "ui.answer.step.search",
  edit: "ui.answer.step.edit",
  commands: "ui.answer.step.commands",
  code: "ui.answer.step.code",
  webSearch: "ui.answer.step.webSearch",
  webFetch: "ui.answer.step.webFetch",
  subagents: "ui.answer.step.subagents",
  plan: "ui.answer.step.plan",
  questions: "ui.answer.step.questions",
  context: "ui.answer.step.done.context",
  memory: "ui.answer.step.memory",
  tools: "ui.answer.step.tools",
} as const

const STEP_DONE = {
  thinking: "ui.answer.step.done.thinking",
  read: "ui.answer.step.done.read",
  readImage: "ui.answer.step.done.readImage",
  search: "ui.answer.step.done.search",
  edit: "ui.answer.step.done.edit",
  commands: "ui.answer.step.done.commands",
  code: "ui.answer.step.done.code",
  webSearch: "ui.answer.step.done.webSearch",
  webFetch: "ui.answer.step.done.webFetch",
  subagents: "ui.answer.step.done.subagents",
  plan: "ui.answer.step.done.plan",
  questions: "ui.answer.step.done.questions",
  context: "ui.answer.step.done.context",
  memory: "ui.answer.step.done.memory",
  tools: "ui.answer.step.done.tools",
} as const

// PMT [261231]: 步骤完成标题按阶段内计数渲染，例如已执行3个命令、已搜索2个网页。
const STEP_DONE_COUNTED: Partial<Record<ProcessActivity, UiI18nPluralKey>> = {
  read: "ui.answer.step.done.read",
  readImage: "ui.answer.step.done.readImage",
  search: "ui.answer.step.done.search",
  edit: "ui.answer.step.done.edit",
  commands: "ui.answer.step.done.commands",
  code: "ui.answer.step.done.code",
  webSearch: "ui.answer.step.done.webSearch",
  webFetch: "ui.answer.step.done.webFetch",
  subagents: "ui.answer.step.done.subagents",
  plan: "ui.answer.step.done.plan",
  questions: "ui.answer.step.done.questions",
  memory: "ui.answer.step.done.memory",
  tools: "ui.answer.step.done.tools",
}

// PMT ISSUE [261225]: label keys for every activity category shown in the timeline origin hover statistics.
const STEP_STATS = {
  thinking: "ui.answer.step.stats.thinking",
  read: "ui.answer.step.stats.read",
  readImage: "ui.answer.step.stats.readImage",
  search: "ui.answer.step.stats.search",
  edit: "ui.answer.step.stats.edit",
  commands: "ui.answer.step.stats.commands",
  code: "ui.answer.step.stats.code",
  webSearch: "ui.answer.step.stats.webSearch",
  webFetch: "ui.answer.step.stats.webFetch",
  subagents: "ui.answer.step.stats.subagents",
  plan: "ui.answer.step.stats.plan",
  questions: "ui.answer.step.stats.questions",
  context: "ui.answer.step.stats.context",
  memory: "ui.answer.step.stats.memory",
  tools: "ui.answer.step.stats.tools",
} as const satisfies Record<ProcessActivity, UiI18nOrdinaryKey>

const ACTIVITY_ICONS: Record<ProcessActivity, IconName> = {
  thinking: "answer-thinking",
  read: "answer-read",
  readImage: "answer-read",
  search: "answer-search",
  edit: "answer-edit",
  commands: "answer-console",
  code: "answer-console",
  webSearch: "answer-web-search",
  webFetch: "answer-browse",
  subagents: "answer-subagent",
  plan: "answer-list",
  questions: "answer-context",
  context: "answer-context",
  memory: "tool-memory_save",
  tools: "answer-tool",
}

const TOOL_ACTIONS = {
  runCommand: "ui.answer.tool.runCommand",
  read: "ui.answer.tool.read",
  search: "ui.answer.tool.search",
  list: "ui.answer.tool.list",
  edit: "ui.answer.tool.edit",
  browse: "ui.answer.tool.browse",
  webSearch: "ui.answer.tool.webSearch",
  subagent: "ui.answer.tool.subagent",
  skill: "ui.answer.tool.skill",
  call: "ui.answer.tool.call",
} as const

function foldState(status: TimelineTurn["status"]): "working" | "worked" | "stopped" | "failed" {
  if (status === "stopped") return "stopped"

  if (status === "failed") return "failed"

  if (status === "open") return "working"

  return "worked"
}

function actionKey(name: string): keyof typeof TOOL_ACTIONS {
  if (["shell", "bash", "execute"].includes(name)) return "runCommand"

  if (name === "read") return "read"

  if (["grep", "glob"].includes(name)) return "search"

  if (["list", "ls"].includes(name)) return "list"

  if (["edit", "write", "patch", "apply_patch"].includes(name)) return "edit"

  if (name === "webfetch") return "browse"

  if (name === "websearch") return "webSearch"

  if (["subagent", "task"].includes(name)) return "subagent"

  if (name === "skill") return "skill"

  return "call"
}

type ToolTitle = { readonly live: UiI18nOrdinaryKey; readonly done: UiI18nOrdinaryKey }

/**
 * Every built-in tool phrases its own call, in the tense the call's state asks for.
 * A tool absent here falls back to its category phrase, or to naming itself when it has no category.
 */
const TOOL_TITLES = {
  create: { live: "ui.answer.call.create", done: "ui.answer.call.create.done" },
  send: { live: "ui.answer.call.send", done: "ui.answer.call.send.done" },
  sendinbox: { live: "ui.answer.call.sendinbox", done: "ui.answer.call.sendinbox.done" },
  fork: { live: "ui.answer.call.fork", done: "ui.answer.call.fork.done" },
  recall: { live: "ui.answer.call.recall", done: "ui.answer.call.recall.done" },
  sessions: { live: "ui.answer.call.sessions", done: "ui.answer.call.sessions.done" },
  transcript: { live: "ui.answer.call.transcript", done: "ui.answer.call.transcript.done" },
  schedule_create: { live: "ui.answer.call.schedule_create", done: "ui.answer.call.schedule_create.done" },
  schedule_list: { live: "ui.answer.call.schedule_list", done: "ui.answer.call.schedule_list.done" },
  schedule_pause: { live: "ui.answer.call.schedule_pause", done: "ui.answer.call.schedule_pause.done" },
  schedule_resume: { live: "ui.answer.call.schedule_resume", done: "ui.answer.call.schedule_resume.done" },
  schedule_delete: { live: "ui.answer.call.schedule_delete", done: "ui.answer.call.schedule_delete.done" },
  worktree_create: { live: "ui.answer.call.worktree_create", done: "ui.answer.call.worktree_create.done" },
  worktree_list: { live: "ui.answer.call.worktree_list", done: "ui.answer.call.worktree_list.done" },
  worktree_remove: { live: "ui.answer.call.worktree_remove", done: "ui.answer.call.worktree_remove.done" },
  session_move: { live: "ui.answer.call.session_move", done: "ui.answer.call.session_move.done" },
  session_rename: { live: "ui.answer.call.session_rename", done: "ui.answer.call.session_rename.done" },
  models: { live: "ui.answer.call.models", done: "ui.answer.call.models.done" },
  knowledge_search: { live: "ui.answer.call.knowledge_search", done: "ui.answer.call.knowledge_search.done" },
  memory_save: { live: "ui.answer.call.memory_save", done: "ui.answer.call.memory_save.done" },
  memory_list: { live: "ui.answer.call.memory_list", done: "ui.answer.call.memory_list.done" },
  memory_search: { live: "ui.answer.call.memory_search", done: "ui.answer.call.memory_search.done" },
  memory_update: { live: "ui.answer.call.memory_update", done: "ui.answer.call.memory_update.done" },
  memory_forget: { live: "ui.answer.call.memory_forget", done: "ui.answer.call.memory_forget.done" },
  list_mcp_resources: { live: "ui.answer.call.list_mcp_resources", done: "ui.answer.call.list_mcp_resources.done" },
  read_mcp_resource: { live: "ui.answer.call.read_mcp_resource", done: "ui.answer.call.read_mcp_resource.done" },
  experimental_image_generate: {
    live: "ui.answer.call.experimental_image_generate",
    done: "ui.answer.call.experimental_image_generate.done",
  },
  subagent: { live: "ui.answer.call.subagent", done: "ui.answer.call.subagent.done" },
  skill: { live: "ui.answer.call.skill", done: "ui.answer.call.skill.done" },
  question: { live: "ui.answer.call.question", done: "ui.answer.call.question.done" },
  todowrite: { live: "ui.answer.call.todowrite", done: "ui.answer.call.todowrite.done" },
} satisfies Record<string, ToolTitle>

/** One tool's own phrase, in the tense its state asks for. */
function toolTitle(
  i18n: ReturnType<typeof useI18n>,
  tool: Extract<NodePayload, { kind: "tool" }>["tool"],
  done: boolean,
) {
  if (toolActivity(tool) === "readImage") return i18n.t("ui.answer.tool.identifyImage")

  const label = toolLabel(tool.name)

  // SAFETY: `Object.hasOwn` established that the label is one of the table's own keys.
  const entry = Object.hasOwn(TOOL_TITLES, label) ? TOOL_TITLES[label as keyof typeof TOOL_TITLES] : undefined

  if (!entry) return undefined

  return i18n.t(done ? entry.done : entry.live)
}

/** The short noun a summary calls a tool by: English keeps the advertised name, Chinese names the action. */
const TOOL_NAMES = {
  create: "ui.answer.tool.name.create",
  send: "ui.answer.tool.name.send",
  sendinbox: "ui.answer.tool.name.sendinbox",
  fork: "ui.answer.tool.name.fork",
  recall: "ui.answer.tool.name.recall",
  sessions: "ui.answer.tool.name.sessions",
  transcript: "ui.answer.tool.name.transcript",
  schedule_create: "ui.answer.tool.name.schedule_create",
  schedule_list: "ui.answer.tool.name.schedule_list",
  schedule_pause: "ui.answer.tool.name.schedule_pause",
  schedule_resume: "ui.answer.tool.name.schedule_resume",
  schedule_delete: "ui.answer.tool.name.schedule_delete",
  worktree_create: "ui.answer.tool.name.worktree_create",
  worktree_list: "ui.answer.tool.name.worktree_list",
  worktree_remove: "ui.answer.tool.name.worktree_remove",
  session_move: "ui.answer.tool.name.session_move",
  session_rename: "ui.answer.tool.name.session_rename",
  models: "ui.answer.tool.name.models",
  knowledge_search: "ui.answer.tool.name.knowledge_search",
  list_mcp_resources: "ui.answer.tool.name.list_mcp_resources",
  read_mcp_resource: "ui.answer.tool.name.read_mcp_resource",
  experimental_image_generate: "ui.answer.tool.name.experimental_image_generate",
  todowrite: "ui.answer.tool.name.todowrite",
  question: "ui.answer.tool.name.question",
  skill: "ui.answer.tool.name.skill",
  subagent: "ui.answer.tool.name.subagent",
} satisfies Record<string, UiI18nOrdinaryKey>

/** One category's phrase. Tools with no category of their own are named rather than called "tools". */
function stepLabel(
  i18n: ReturnType<typeof useI18n>,
  kind: ProcessActivity,
  group: TimelineGroup,
  done: boolean,
  // PMT [261231]: 完成标题读取该阶段类别的计数，用于"已执行3个命令"这类带数量标题。
  count?: number,
) {
  if (kind === "tools" && group.uncategorized.length > 0 && group.uncategorized.length <= 2)
    return i18n.t(done ? "ui.answer.step.done.named" : "ui.answer.step.named", {
      tool: i18n.list(
        group.uncategorized.map((name) => {
          // SAFETY: `Object.hasOwn` established that the name is one of the table's own keys.
          const key = Object.hasOwn(TOOL_NAMES, name) ? TOOL_NAMES[name as keyof typeof TOOL_NAMES] : undefined

          return key ? i18n.t(key) : name
        }),
      ),
    })

  // PMT [261231]: 完成步骤带数量时用复数文案，例如"已执行3个命令"、"已搜索2个网页"。
  if (done && count !== undefined) {
    const counted = STEP_DONE_COUNTED[kind]

    if (counted) return i18n.plural(counted, count)
  }

  return i18n.t(done ? STEP_DONE[kind] : STEP_LIVE[kind])
}

/** DSH's closed-group title: the top categories as one past-tense phrase. */
function processTitle(i18n: ReturnType<typeof useI18n>, group: TimelineGroup) {
  // PMT [261231]: 步骤标题传入该类别在本阶段内的调用次数。
  const labels = group.counts.slice(0, 3).map((item) => stepLabel(i18n, item.kind, group, true, item.count))
  const first = labels[0]

  if (first === undefined) return i18n.t(STEP_DONE.thinking)

  const rest = labels.slice(1)
  const continuation = (label: string) => label.charAt(0).toLowerCase() + label.slice(1)
  const second = rest[0]

  if (second === undefined) return first

  if (rest.length === 1) {
    const prefix = i18n.t("ui.answer.step.sharedPrefix")
    const shared = prefix !== "" && first.startsWith(prefix) && second.startsWith(prefix)

    return i18n.t("ui.answer.step.joinTwo", {
      first,
      second: continuation(shared ? second.slice(prefix.length) : second),
    })
  }

  const title = [first, ...rest.map(continuation)].join(i18n.t("ui.answer.step.comma"))

  return group.counts.length > 3 ? i18n.t("ui.answer.step.more", { title }) : title
}

function liveTitle(i18n: ReturnType<typeof useI18n>, group: TimelineGroup) {
  return stepLabel(i18n, group.running ?? group.counts[0]?.kind ?? "thinking", group, false)
}

/** The answer column: one column of turns, each with its process run and answer. */
/** The row covering the top edge, read from the DOM: `offset` is how far its top sits above the viewport. */
function measureTopRow(root: HTMLDivElement): { key: string; offset: number; row: HTMLElement } | undefined {
  const frame = root.getBoundingClientRect()

  if (frame.height <= 0) return undefined

  // Ask the hit test what is under the top edge instead of measuring every loaded row: the transcript is fully
  // rendered, so a per-frame scan over thousands of boxes is the scroll cost the reader would feel.
  let row: HTMLElement | undefined

  if ("elementsFromPoint" in document) {
    const x = frame.left + frame.width / 2
    const y = frame.top + 1

    for (const element of document.elementsFromPoint(x, y)) {
      if (!(element instanceof HTMLElement) || !root.contains(element)) continue

      const candidate = element.closest<HTMLElement>("[data-answer-key]")

      if (candidate && root.contains(candidate) && candidate.getBoundingClientRect().bottom > frame.top + 1) {
        row = candidate
        break
      }
    }
  }

  if (!row) {
    // A sticky header or an overlay can cover the edge; fall back to the first row that spans it.
    row = [...root.querySelectorAll<HTMLElement>("[data-answer-key]")].find((node) => {
      const rect = node.getBoundingClientRect()

      return rect.bottom > frame.top + 1 && rect.top <= frame.top + 1
    })
  }

  const key = row?.dataset.answerKey

  if (!row || !key) return undefined

  return { key, offset: frame.top - row.getBoundingClientRect().top, row }
}

function sameMessageRefs(a: readonly SessionMessageInfo[], b: readonly SessionMessageInfo[]) {
  return a.length === b.length && a.every((message, index) => message === b[index])
}

export function AnswerPage(props: AnswerPageProps) {
  // A streamed delta arrives many times a second, and every one of them would reproject the whole transcript. The
  // projection is linear in the transcript, so a long session would spend the frame budget on snapshots nobody sees.
  // Fold the deltas into one projection per animation frame; the reader still gets every new state, just once per paint.
  const [messages, setMessages] = createSignal<readonly SessionMessageInfo[]>(props.messages())
  let latestMessages = props.messages()
  let messagesQueued = false
  // A projection that overruns the frame budget cannot keep up with one flush per frame: the queue only grows and
  // the main thread never idles. Once a projection is that expensive, flush on a cadence longer than its own cost,
  // so the reader still sees progress while input and scrolling get the gap between projections.
  let projectionCost = 0
  let flushTimer: ReturnType<typeof setTimeout> | undefined
  let flushFrame: number | undefined
  let flushed: readonly SessionMessageInfo[] | undefined

  createEffect(() => {
    const next = props.messages()

    // An inactive view keeps its messages current but does not project them: a hidden timeline that
    // reprojects the whole transcript on every server update is what makes an unrelated page stutter.
    if (props.active?.() === false) {
      if (flushTimer !== undefined) clearTimeout(flushTimer)

      if (flushFrame !== undefined) cancelAnimationFrame(flushFrame)
      flushTimer = undefined
      flushFrame = undefined
      messagesQueued = false
      latestMessages = next

      return
    }

    // The store reconciles by value, so an update that changes nothing hands back the same message objects.
    // Reprojecting them would cost the whole transcript for a frame that renders identically.
    const unchanged = flushed !== undefined && sameMessageRefs(next, flushed)
    latestMessages = next

    if (unchanged || messagesQueued) return
    messagesQueued = true

    const flush = () => {
      messagesQueued = false
      flushTimer = undefined
      flushFrame = undefined
      flushed = latestMessages
      setMessages(latestMessages)
    }

    if (projectionCost <= 16) {
      flushFrame = requestAnimationFrame(flush)

      return
    }

    flushTimer = setTimeout(flush, Math.min(1000, projectionCost))
  })

  onCleanup(() => {
    if (flushTimer !== undefined) clearTimeout(flushTimer)

    if (flushFrame !== undefined) cancelAnimationFrame(flushFrame)
    flushTimer = undefined
    flushFrame = undefined
  })

  // The previous projection is passed back in so unchanged rows keep their payload object: a streamed
  // delta then only invalidates the row it touched instead of every memo in the transcript.
  const snapshot = createMemo<Snapshot>((previous) => {
    const started = performance.now()
    const result = projectTimeline(messages(), previous, props.pendingInputIDs?.())
    projectionCost = performance.now() - started

    return result
  })

  // The user message that opens each turn, once per projection instead of scanning every node from every answer row.
  const turnFrom = createMemo(() => {
    const map = new Map<number, string>()

    for (const node of snapshot().nodes.values())
      if (node.payload.kind === "input" && node.messageID && !map.has(node.turn)) map.set(node.turn, node.messageID)

    return map
  })

  // The prompt outline: one entry per input row in transcript order. Items are reused while their prompt is unchanged,
  // so a streamed projection updates the list without rebuilding the outline's rows.
  const navCache = new Map<string, AnswerNavItem>()

  const navItems = createMemo<readonly AnswerNavItem[]>(() => {
    const items: AnswerNavItem[] = []
    const nodes = snapshot().nodes

    for (const entry of snapshot().entries) {
      if (entry.kind !== "node") continue
      const node = nodes.get(entry.key)

      if (!node || node.payload.kind !== "input" || node.messageID === undefined) continue
      const label = promptLabel(node.payload.text)
      // The row carries its entry key (`node:input:…`), so the outline keys straight off the DOM row it jumps to.
      const rowKey = `node:${node.key}`
      const cached = navCache.get(rowKey)

      if (cached && cached.messageID === node.messageID && cached.label === label) {
        items.push(cached)

        continue
      }

      const item = { key: rowKey, messageID: node.messageID, label }
      navCache.set(rowKey, item)
      items.push(item)
    }

    // PMT [261231]: 无论长度是否相等都按 key 差集清理，覆盖等长替换后残留的旧条目。
    const live = new Set(items.map((item) => item.key))

    for (const key of navCache.keys()) if (!live.has(key)) navCache.delete(key)

    return items
  })

  const navKeys = createMemo(() => navItems().map((item) => item.key).join("\n"))

  const [navActive, setNavActive] = createSignal<string>()
  const [navRoom, setNavRoom] = createSignal(0)
  const [columnElement, setColumnElement] = createSignal<HTMLDivElement>()

  // A click writes the offset once; that scroll event must not immediately replace the prompt the reader chose.
  let navJump = false
  // PMT [261231]: 导航跳转的 grace 计时器，需要随重入/卸载清理。
  let navJumpTimer: ReturnType<typeof setTimeout> | undefined

  // The outline sits in the gutter right of the content column. Measuring against the scrollport makes an opened side
  // panel or a narrower window shrink the outline away instead of letting it overlap the answer.
  createEffect(() => {
    const root = props.viewport?.()
    const column = columnElement()

    if (!root || !column) return

    const measure = () =>
      setNavRoom(Math.max(0, Math.floor(root.getBoundingClientRect().right - column.getBoundingClientRect().right)))

    measure()

    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(measure)

    observer.observe(root)
    observer.observe(column)
    onCleanup(() => observer.disconnect())
  })

  // The footer reports facts the projection leaves out: the model and agent that produced a reply, and when it
  // finished. Keep them keyed by message so each row reads only its own.
  const assistantByID = createMemo(() => {
    const index = new Map<string, SessionMessageAssistant>()

    for (const message of messages()) if (message.type === "assistant") index.set(message.id, message)

    return index
  })

  // Only a settled turn's closing reply carries the footer: while the model still works, its text is progress, not an
  // answer with a model to name.
  const closingReplyKey = createMemo(() => {
    const index = new Map<number, string>()

    for (const turn of snapshot().turns.values())
      if (turn.status !== "open" && turn.answer) index.set(turn.turn, turn.answer)

    return index
  })

  // Every Step of a turn is its own assistant message, so a reply's usage sums the messages the projection placed in
  // that turn. The closing message alone is only the final request; tool outputs and their cache misses belong to the
  // steps before it.
  const turnUsage = createMemo(() => {
    const seen = new Map<number, Set<string>>()
    const usage = new Map<number, ReplyTokens>()

    for (const node of snapshot().nodes.values()) {
      if (node.messageID === undefined) continue
      const message = assistantByID().get(node.messageID)

      if (message?.tokens === undefined) continue
      const ids = seen.get(node.turn) ?? new Set<string>()

      if (ids.has(node.messageID)) continue
      ids.add(node.messageID)
      seen.set(node.turn, ids)
      const tokens = usage.get(node.turn) ?? emptyTokens()
      addTokens(tokens, message.tokens)
      usage.set(node.turn, tokens)
    }

    return usage
  })

  // Tokens spent since the newest completed compaction. A compaction advances the context epoch, so the stretch after
  // it is the current one. When the boundary predates the loaded window the sum only covers what is loaded, and the
  // footer says so instead of passing off a partial figure as the epoch total.
  const epochUsage = createMemo(() => {
    const list = messages()
    const boundary = list.findLastIndex((message) => message.type === "compaction" && message.status === "completed")
    const tokens = emptyTokens()
    let counted = false

    for (const message of boundary === -1 ? list : list.slice(boundary + 1)) {
      if (message.type !== "assistant" || !message.tokens) continue
      counted = true
      addTokens(tokens, message.tokens)
    }

    if (!counted) return

    return { tokens, partial: boundary === -1 && (props.hasMoreHistory?.() ?? false) }
  })

  // The book mark appears only for turns that leaned on something, so count per closing message instead of
  // recomputing a whole turn's references inside every footer.
  const referenceTotals = createMemo(() => referenceCounts(messages()))

  const replyMeta = createMemo<ReplyMeta>(() => {
    const meta: ReplyMeta = {
      assistant: (messageID) => assistantByID().get(messageID),
      closingReply: (turn) => closingReplyKey().get(turn),
      turnTokens: (turn) => turnUsage().get(turn),
      sessionTokens: () => props.sessionTokens?.(),
      epochUsage: () => epochUsage(),
      referenceCount: (messageID) => referenceTotals().get(messageID) ?? 0,
    }

    return props.onOpenReferences === undefined ? meta : { ...meta, openReferences: props.onOpenReferences }
  })

  const [folded, setFolded] = createStore<Record<string, boolean | undefined>>({})
  const [openGroups, setOpenGroups] = createStore<Record<string, boolean | undefined>>({})
  // Row disclosures live here rather than in the row components: streamed projection rebuilds those
  // components, and local state would come back closed.
  const [openRows, setOpenRows] = createStore<Record<string, boolean | undefined>>({})
  const [now, setNow] = createSignal(Date.now())

  const view = () => props.view ?? "standard"

  // A mode change resets the transcript layout, including the groups the reader opened.
  createEffect(
    on(
      () => props.view,
      () => setOpenGroups({}),
    ),
  )

  const entryKey = (entry: TimelineEntry) => (entry.kind === "fold" ? entry.key : `node:${entry.key}`)

  const entries = createMemo(() => snapshot().entries)
  const keys = createMemo(() => entries().map(entryKey))
  const index = createMemo(() => new Map(entries().map((entry) => [entryKey(entry), entry] as const)))
  const running = createMemo(() => [...snapshot().turns.values()].findLast((turn) => turn.status === "open"))

  const rowIndex = createMemo(() => new Map(keys().map((key, position) => [key, position] as const)))

  // Gaps depend on the entry kinds, not on their text, so a streamed delta keeps the previous array and every
  // row keeps its `padding-top` without re-running.
  const rowGaps = createMemo<readonly number[]>((previous) => {
    const next = entries().map((_, position) => flowGapPx(snapshot(), entries(), position))

    return previous && previous.length === next.length && previous.every((gap, index) => gap === next[index])
      ? previous
      : next
  })

  // Every loaded row renders its content. A row that scrolled in therefore never swapped a guessed height for its real
  // one, so the transcript holds its final height from the first frame and switching sessions cannot shift it.

  // PMT [261231]: 用 reduce 求最大 turn，避免 turns 为空时 -Infinity 和大数组 spread 风险。
  const lastTurn = () => {
    let last = 0

    for (const turn of snapshot().turns.keys()) if (turn > last) last = turn

    return last
  }

  // Turns are numbered by their position in the loaded window, so paging an older page in shifts every existing
  // number. The disclosure state has to be keyed by the row's own key, which survives that shift.
  // The stretch a run is still working in is its turn's last fold: only that one carries the live status and the
  // elapsed time. Earlier stretches were cut off by a steered prompt, so their work is already done.
  const foldKeys = createMemo(() => {
    const map = new Map<number, string>()

    for (const entry of entries()) if (entry.kind === "fold") map.set(entry.turn, entry.key)

    return map
  })

  // A steered turn holds one fold per stretch of work, so which stretch a row belongs to, and what has to open to
  // reveal it, comes from the stretches themselves rather than from the turn.
  const foldOfChild = createMemo(() => {
    const map = new Map<string, string>()

    for (const entry of entries())
      if (entry.kind === "fold") for (const child of entry.children) map.set(child.key, entry.key)

    return map
  })

  const isFolded = (key: string | undefined) => {
    const entry = key ? index().get(key) : undefined

    if (!entry || entry.kind !== "fold" || !key) return false
    const value = snapshot().turns.get(entry.turn)

    if (!value || value.status !== "closed") return false
    const explicit = folded[key]

    if (explicit !== undefined) return explicit

    if ((props.collapseTiming ?? "completion") === "next-input" && entry.turn === lastTurn()) return false

    // Every mode folds a finished turn's work until the reader asks; the answer is all that stays in view.
    return true
  }

  // This page never holds a scroll position. `AnswerTimeline` owns that: its follow state decides when the newest
  // content is kept in view, and the browser's own anchoring keeps a reader's row while content above it changes
  // height. What this page contributes is the reader's place, so the next activation can put them back there.
  const reportPosition = () => {
    const root = props.viewport?.()
    const measured = root ? measureTopRow(root) : undefined

    if (measured) props.onPositionChange?.({ key: measured.key, offset: measured.offset })
  }

  const findRow = (root: HTMLElement, key: string) =>
    [...root.querySelectorAll<HTMLElement>("[data-answer-key]")].find((node) => node.dataset.answerKey === key)

  // The outline marks the prompt at the viewport's top edge. The line sits below the sticky header, so a prompt the
  // outline jumped to reads as the current one instead of the answer it displaced. At the reachable end the last
  // prompt owns the mark: a short closing answer cannot raise its row to the line.
  const measureActiveInput = (root: HTMLDivElement) => {
    if (navJump) {
      navJump = false

      return
    }

    const items = navItems()

    if (items.length === 0) {
      // PMT [261231]: 没有 outline 项时清掉旧高亮，避免选中项残留。
      if (navActive() !== undefined) setNavActive(undefined)

      return
    }
    const frame = root.getBoundingClientRect()
    const header = root.querySelector<HTMLElement>("[data-session-title]")
    const line = frame.top + (header?.getBoundingClientRect().height ?? 0) + NAV_ANCHOR_INSET + 2
    const rows = root.querySelectorAll<HTMLElement>('[data-answer-key^="node:input:"]')
    let key = rows[0]?.dataset.answerKey

    if (root.scrollTop + root.clientHeight < root.scrollHeight - 1) {
      for (const row of rows) {
        if (row.getBoundingClientRect().top > line) break
        key = row.dataset.answerKey ?? key
      }
    } else {
      key = rows[rows.length - 1]?.dataset.answerKey ?? key
    }

    if (key !== undefined && key !== navActive()) setNavActive(key)
  }

  // Jump to the prompt's row under the sticky header and keep its mark until the reader moves themselves.
  const navigate = (key: string) => {
    const root = props.viewport?.()

    if (!root) return
    const row = findRow(root, key)

    if (!row) return
    const header = root.querySelector<HTMLElement>("[data-session-title]")
    const line = (header?.getBoundingClientRect().height ?? 0) + NAV_ANCHOR_INSET
    const top = root.scrollTop + row.getBoundingClientRect().top - root.getBoundingClientRect().top - line

    navJump = true
    root.scrollTop = Math.max(0, top)
    setNavActive(key)
    // A jump that writes no offset (the row is already under the line) fires no scroll event to consume the flag.
    // PMT [261231]: 记录计时器，重入或卸载时清理，避免旧计时器提前清掉新跳转的标志位。
    if (navJumpTimer !== undefined) clearTimeout(navJumpTimer)
    navJumpTimer = setTimeout(() => {
      navJumpTimer = undefined
      navJump = false
    }, 200)
  }

  // PMT [261231]: 用 createEffect 跟随 props.setNavigator 变化重新注册，而不是只在挂载时注册一次。
  createEffect(() => {
    const register = props.setNavigator

    if (!register) return
    register({
      items: navItems,
      active: navActive,
      room: navRoom,
      navigate,
    })
    onCleanup(() => register(undefined))
  })

  // PMT [261231]: 卸载时清掉导航 grace 计时器和 miss 计时器，避免回调写到已销毁的 signal。
  onCleanup(() => {
    if (navJumpTimer !== undefined) clearTimeout(navJumpTimer)
    navJumpTimer = undefined
    cancelMiss()
  })

  // A settle folds everything the turn did: no row in view and no step the reader opened keeps it open past the answer
  // they were waiting for. The next input still opens the newest turn when the reader chose "on next message".

  // A restore attempt belongs to one activation: it waits for the DOM insert, then places the remembered row once.
  let pendingRestore: { key: string; offset: number } | undefined
  const [restoreState, setRestoreState] = createSignal<RestoreState>(createRestoreState())
  // How long a restore waits for the remembered row to appear before it gives up and lands at the end. A row already
  // in the DOM never comes here: it lands at once, clamped or not, and the host holds its screen position through
  // every later height change. The watchdog only bounds a hung anchor fetch or a row that never arrived.
  const RESTORE_LOAD_MS = 1500
  // The poll the miss check uses while the host's anchor request is still in flight.
  const RESTORE_SEEK_POLL_MS = 250
  let missTimer: ReturnType<typeof setTimeout> | undefined

  const cancelMiss = () => {
    if (missTimer !== undefined) clearTimeout(missTimer)
    missTimer = undefined
  }

  const dispatchRestore = (event: RestoreEvent) => {
    const current = restoreState()
    const next = transitionRestore(current, event)

    if (next !== current) setRestoreState(next)

    // A miss is final for this activation: the host lands on the newest content and holds the remembered row.
    if (next === "missed") props.onRestoreMiss?.()
  }

  // Where the remembered row's box puts the top edge, clamped into the range the loaded height can scroll. A clamp
  // is accepted only when it is final: a box that cannot scroll at all (an attaching view, a spacer still to come)
  // has not been measured yet, and placing from it would park the reader above content that is about to arrive.
  // Once the box scrolls, the closest position is the real landing and the host's anchor correction holds it.
  const placement = (root: HTMLDivElement, target: { key: string; offset: number }) => {
    const row = findRow(root, target.key)

    if (!row) return undefined

    const wanted = root.scrollTop + row.getBoundingClientRect().top - root.getBoundingClientRect().top + target.offset
    const max = Math.max(0, root.scrollHeight - root.clientHeight)

    if (wanted > max && max === 0) return undefined

    return Math.min(Math.max(wanted, 0), max)
  }

  // One write per activation, the moment the remembered row is in the DOM. Whether the loaded height can reach the
  // remembered offset is not the page's question: the row is placed at its closest position and the host's anchor
  // correction holds that screen position while anything above it keeps settling. Waiting for quiet height is what
  // made a short transcript idle on the watchdog and a folding one on the settle window.
  const attemptRestore = () => {
    // PMT [261231]: 隐藏/非激活视图不执行恢复写入，避免抢走下一次激活的恢复或产生跳转。
    if (props.active?.() === false) return
    const root = props.viewport?.()

    // A cached view reinserted for activation is not attached while the first attempt runs, and detached rows
    // measure zero: any placement decided from that geometry is a lie. The observer frame that attaches the view
    // bumps the tick and retries; the host deadline bounds the wait and still reveals.
    if (!root || !root.isConnected) return

    if (keys().length === 0) return

    if (restoreState() !== "idle") return

    // The host settled this activation's landing without a row placement; writing now would jump a revealed view.
    if (props.restoreSettled?.()) return

    const target = pendingRestore

    if (!target) {
      // No remembered row: the view opens at the newest content, and the timeline's own landing keeps the end in view.
      // This page writes no position, so it need not measure the transcript to decide the activation.
      dispatchRestore({ type: "activate" })

      return
    }

    // Gate ownership: until the host raises its gate this activation's landing has no cover, so writing the row's
    // offset here would be a visible jump the placement then moves again. The pending effect retries on gate-up.
    if (props.restorePending && !props.restorePending()) return

    // Every guard above only reads signals. Measuring the box forces a layout of the whole transcript, so it waits
    // until the retries that decide nothing have already returned: the tick effect used to pay for it on every frame.
    if (root.scrollHeight === 0) return

    const placed = placement(root, target)

    // The row is on an older page the host is fetching (or will page in by hand), or the box has not been laid out
    // yet and any placement would be a guess: only here does the miss get a chance to decide, bounded by the watchdog
    // and closed by `decideMiss` when the row is in view but nothing can scroll.
    if (placed === undefined) {
      // A row that is not in the document can only still arrive from a page the host is fetching; every loaded row
      // renders its content, so with no fetch in flight the remembered anchor is gone for good (a re-fold rewrote
      // its key, or the message was replaced). Deciding now skips the watchdog the landing would only repeat.
      if (!findRow(root, target.key) && !props.restoreSeeking?.()) {
        decideMiss(target)

        return
      }

      missTimer ??= setTimeout(() => {
        missTimer = undefined
        decideMiss(target)
      }, RESTORE_LOAD_MS)

      return
    }

    dispatchRestore({ type: "activate" })

    if (Math.abs(placed - root.scrollTop) > 1) root.scrollTop = placed

    // Record the row the reader was put back on, so the next activation restores the same place.
    props.onPositionChange?.(target)
    props.onRestorePlaced?.(target)
  }

  // The deadline only judges while nobody is fetching: the host's anchor request can still land the row, so the
  // check defers by one poll until it clears. Reaching the end of a fetch without a row is the real miss.
  function decideMiss(target: { key: string; offset: number }) {
    if (restoreState() !== "idle" || props.restoreSettled?.()) return

    if (props.restoreSeeking?.()) {
      missTimer = setTimeout(() => {
        missTimer = undefined
        decideMiss(target)
      }, RESTORE_SEEK_POLL_MS)

      return
    }

    const current = props.viewport?.()

    if (current && findRow(current, target.key)) {
      // The row is here but its box still cannot scroll: a transcript that fits its window holds every row in view,
      // so the closest position to the reader's memory is what the screen already shows. Land on it without a write
      // (the re-check through `attemptRestore` still prefers a real placement if one became possible).
      if (placement(current, target) !== undefined) return attemptRestore()

      dispatchRestore({ type: "activate" })
      props.onPositionChange?.(target)
      props.onRestorePlaced?.(target)

      return
    }

    dispatchRestore({ type: "miss" })
  }

  // The host bumps the tick on every content resize while its gate hides the transcript: a remembered row that only
  // just made it into the DOM lands on this activation instead of idling on the watchdog. A placed row needs no
  // re-judgement; the host corrects its screen position, and the attempt is over.
  createEffect(
    on(
      () => props.restoreTick?.() ?? 0,
      (tick) => {
        if (tick === 0) return

        if (restoreState() !== "idle" || !pendingRestore || props.restoreSettled?.()) return
        untrack(attemptRestore)
      },
    ),
  )

  createRenderEffect(
    on(
      () => props.active?.() !== false,
      (isActive) => {
        if (!isActive) return

        // A new activation invalidates the previous attempt: its decision and its remembered row.
        cancelMiss()
        dispatchRestore({ type: "reset" })
        pendingRestore = props.restore?.()
        // Run after the DOM insert this activation triggers but before the browser paints and dispatches the scroll
        // event the reinsertion causes. That event reports the clamped offset as "arrived at the end", which would
        // otherwise pull a restored middle row back to the bottom.
        queueMicrotask(attemptRestore)
      },
      { defer: false },
    ),
  )

  // Only the reader's own movement is recorded here. Every write belongs to the timeline, so nothing in this page can
  // fight its landing or drag a reader who did not move.
  createEffect(() => {
    const root = props.viewport?.()

    if (!root) return

    let frame: number | undefined

    // Detaching zeroes scrollTop, which is not the reader scrolling to the top.
    const onScroll = () => {
      if (frame !== undefined) return
      frame = requestAnimationFrame(() => {
        frame = undefined

        if (!root.isConnected) return

        measureActiveInput(root)

        // A following view sits at the end, and that place is already remembered as the end. Measuring its top row on
        // every streamed frame would force a layout per frame for a position nothing reads.
        if (props.following?.() === true) return

        // An activation that still waits for its remembered row has not decided where the reader belongs. The
        // reinsertion clamps the view to the top, and saving that would replace the position the restore needs.
        if (pendingRestore && restoreState() === "idle") return
        reportPosition()
      })
    }

    root.addEventListener("scroll", onScroll, { passive: true })

    onCleanup(() => {
      root.removeEventListener("scroll", onScroll)

      if (frame !== undefined) cancelAnimationFrame(frame)
    })
  })

  // Prompts can arrive or page in without a scroll (first render, history page); mark the right one once rows exist.
  createEffect(
    on(
      () => [props.viewport?.(), navKeys()] as const,
      ([root]) => {
        if (!root) return
        requestAnimationFrame(() => {
          if (root.isConnected) untrack(() => measureActiveInput(root))
        })
      },
    ),
  )

  // A page-in adds keys; the remembered row may be among them, so give the restore another chance once rows exist.
  createEffect(() => {
    keys()
    untrack(attemptRestore)
  })

  // The host raising its gate is another reason to retry: the activation pass may have run before the gate existed
  // and been skipped by the ownership guard in `attemptRestore`.
  createEffect(() => {
    if (props.restorePending?.()) untrack(attemptRestore)
  })

  createEffect(() => {
    if (!running()) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)

    onCleanup(() => window.clearInterval(timer))
  })

  const renderEntry = (key: string) => {
    const position = () => rowIndex().get(key) ?? 0
    const entry = createMemo(() => index().get(key))

    const node = createMemo(() => {
      const value = entry()

      return value?.kind === "node" ? snapshot().nodes.get(value.key) : undefined
    })

    // The answer row closes the turn, so the files this turn changed belong under it: one entry per file,
    // summed across every step that touched it. A running turn still shows its steps, so the list waits for
    // the answer that closes them.
    const answerTurn = createMemo(() => {
      const value = node()

      if (!value || value.payload.kind !== "assistant") return undefined
      const owner = snapshot().turns.get(value.turn)

      if (!owner || owner.status !== "closed") return undefined

      return owner.answer === value.key ? owner : undefined
    })

    const visibleNode = createMemo(() => {
      const value = node()

      if (!value) return undefined

      if (value.payload.kind !== "assistant") return value

      const owner = snapshot().turns.get(value.turn)
      const folded = owner !== undefined && isFolded(foldOfChild().get(value.key))

      // The stretch lays its rows out in message order, so this standalone entry is needed only while a folded
      // stretch hides them; otherwise the stretch renders the reply at its own position.
      if (!folded || !owner) return undefined

      return value.key === owner.answer ? value : undefined
    })

    const turn = createMemo(() => {
      const value = entry()

      return value?.kind === "fold" ? snapshot().turns.get(value.turn) : undefined
    })

    // The stretch this fold lays out, and whether it is the one the run is still working in: a steered turn splits
    // into several, and only the last still carries the turn's status and elapsed time.
    const stretch = createMemo(() => {
      const value = entry()

      return value?.kind === "fold" ? value.children : []
    })

    const closing = createMemo(() => {
      const value = entry()

      return value?.kind === "fold" && foldKeys().get(value.turn) === value.key
    })

    // The gap is the row's own memos so a streamed row that grows re-runs only the row it belongs to. There is no
    // placeholder height: the row's box is its content, so nothing on this page is an estimate.
    const gap = createMemo(() => `${rowGaps()[position()] ?? 0}px`)

    const rowStyle = createMemo<JSX.CSSProperties>(() => ({ "padding-top": gap() }))

    return (
      <div data-answer-key={key} class="select-text" style={rowStyle()}>
        <Show when={visibleNode()}>
          {(value) => (
            <NodeRow node={value()} view={view()} live={snapshot().turns.get(value().turn)?.status === "open"} />
          )}
        </Show>
        <Show when={answerTurn()}>
          {(value) => (
            <TurnChanges
              snapshot={snapshot()}
              turn={value()}
              from={turnFrom().get(value().turn)}
              onOpenFile={props.onOpenFile}
            />
          )}
        </Show>
        <Show when={turn()}>
          {(value) => (
            <FoldRow
              turn={value()}
              stretch={stretch()}
              closing={closing()}
              open={!isFolded(key)}
              snapshot={snapshot()}
              view={view()}
              now={now()}
              groupOpen={(key) => openGroups[key]}
              toggleGroup={(key, next) => setOpenGroups(key, next)}
              onToggle={() => setFolded(key, !isFolded(key))}
              hydrateStep={props.hydrateStep}
            />
          )}
        </Show>
      </div>
    )
  }

  // A search hit or a jump to a prompt names a message. The row is already in the document, so expand whatever hides it
  // and scroll to it once the opening frame has laid out.
  const reveal = (id: string, partID?: string) => {
    const root = props.viewport?.()

    if (!root) return false

    // PMT [261231]: partID 为空时优先命中 input/assistant 目标行，避免先命中该消息的 tool/reasoning 行。
    const nodeValues = [...snapshot().nodes.values()]
    const node = partID
      ? nodeValues.find((value) => value.partID === partID)
      : (nodeValues.find(
          (value) =>
            value.messageID === id && (value.payload.kind === "input" || value.payload.kind === "assistant"),
        ) ?? nodeValues.find((value) => value.messageID === id))

    if (!node) return false

    const group = [...snapshot().groups].find(([, value]) => value.members.includes(node.key))

    // A top-level row is its own entry; a step lives in the fold that lays its stretch of the turn out, which a
    // steered turn splits into several.
    const entry =
      keys().find((key) => key === `node:${node.key}`) ??
      foldOfChild().get(group?.[0] ?? node.key) ??
      foldKeys().get(node.turn)

    if (!entry) return false
    setFolded(entry, false)

    if (group) setOpenGroups(group[0], true)
    setOpenRows(node.key, true)

    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        // PMT [261231]: 用属性选择器直查目标行，避免扫描整棵时间线 DOM。
        const selector = partID
          ? `[data-timeline-part-id="${CSS.escape(partID)}"]`
          : `[data-message-id="${CSS.escape(id)}"]`
        const row = root.querySelector<HTMLElement>(selector)

        row?.scrollIntoView?.({ block: "center" })
      }),
    )

    return true
  }

  // PMT [261231]: 跟随 props.setReveal 变化重新注册。
  createEffect(() => {
    const register = props.setReveal

    if (!register) return
    register(reveal)
    onCleanup(() => register(undefined))
  })

  const groupScrollTops = new Map<string, number>()

  // PMT [261231]: 投影里已不存在的行/组/折叠键从展开状态和滚动记忆里剪掉，避免长会话只增不减。
  createEffect(() => {
    const liveNodes = new Set(snapshot().nodes.keys())
    const liveGroups = new Set<string>()

    for (const group of snapshot().groups.values()) {
      liveGroups.add(group.key)

      for (const item of group.items) if (item.kind === "repeat") liveNodes.add(item.key)
    }

    for (const key in openRows) if (!liveNodes.has(key)) setOpenRows(key, undefined)

    const liveEntries = new Set(keys())

    for (const key in folded) if (!liveEntries.has(key)) setFolded(key, undefined)
    for (const key in openGroups) if (!liveGroups.has(key)) setOpenGroups(key, undefined)
    for (const key of groupScrollTops.keys()) if (!liveGroups.has(key)) groupScrollTops.delete(key)
  })

  const scrollTops: GroupScrollTops = {
    get: (key) => groupScrollTops.get(key),
    set: (key, top) => groupScrollTops.set(key, top),
  }

  return (
    <ReplyMetaContext.Provider value={replyMeta()}>
      <MessageActionsContext.Provider value={{ sessionID: props.sessionID, actions: props.actions }}>
        <GroupScrollTopsContext.Provider value={scrollTops}>
          <RowDisclosureContext.Provider
            value={{
              open: (key) => openRows[key],
              toggle: (key, next) => setOpenRows(key, next),
            }}
          >
            <div
              class={`answer-scope flex w-full min-w-0 max-w-full flex-col overflow-x-clip ${props.class ?? ""}`}
              data-component="answer-page"
            >
              <div
                ref={setColumnElement}
                class="mx-auto flex w-full min-w-0 max-w-[min(var(--container-session,840px),calc(100%_-_2_*_max(14px,10%)))] flex-col px-4 pt-4 pb-10"
              >
                <For each={keys()}>{(key) => renderEntry(key)}</For>
              </div>
            </div>
          </RowDisclosureContext.Provider>
        </GroupScrollTopsContext.Provider>
      </MessageActionsContext.Provider>
    </ReplyMetaContext.Provider>
  )
}

function RunningStatus(props: { elapsedMs?: number; state: SpinnerState }) {
  const i18n = useI18n()

  const label = () => i18n.t("ui.answer.workingPrefix")

  return (
    <div
      role="status"
      data-slot="answer-running"
      class="relative flex min-h-[33px] min-w-0 w-full flex-col items-start justify-center border-b-[0.5px] border-v2-border-border-muted pb-2 text-[length:var(--content-font-size,14px)] leading-[24px]"
    >
      <div class="flex h-[24px] min-w-0 items-center gap-[6px]" style={{ color: "var(--answer-ink-secondary)" }}>
        <span class="grid size-[18px] shrink-0 place-items-center overflow-hidden [&_svg]:size-[18px]">
          <Spinner width={18} height={18} class="size-[18px]" state={props.state} />
        </span>
        <span class="min-w-0 shrink-0 overflow-hidden leading-[24px]">
          <TextShimmer text={label()} active />
        </span>
        <Show when={props.elapsedMs !== undefined && props.elapsedMs >= 1000 ? props.elapsedMs : undefined}>
          {(ms) => <span class="shrink-0 leading-[24px] tabular-nums">{durationText(i18n, ms())}</span>}
        </Show>
        <span class="shrink-0 leading-[24px]">{i18n.t("ui.answer.deepDivingEllipsis")}</span>
      </div>
    </div>
  )
}

function runningElapsed(turn: TimelineTurn | undefined, now: number) {
  return turn?.startedAt === undefined ? undefined : Math.max(0, now - turn.startedAt)
}

/** Turn spacing: process rows 4px, a user message 24px, an assistant response 16px, a process head 12px. */
/**
 * The leading gap of one row in pixels. It is padding inside the row box rather than a margin, so the
 * measured border box already covers it and the window offsets stay exact.
 */
/** The row a repeat run folds from: its first member names the run and carries its icon. */
function repeatLabel(i18n: ReturnType<typeof useI18n>, node: TimelineNode | undefined) {
  // PMT ISSUE [261225]: a described command run folds under its generated label, like a single command row.
  if (node?.payload.kind === "tool")
    return toolCommandDescription(node.payload.tool) ?? i18n.t(TOOL_ACTIONS[actionKey(node.payload.tool.name)])

  if (node?.payload.kind === "reasoning") return i18n.t("ui.answer.thinking")

  if (node?.payload.kind === "notice")
    return node.payload.notice === "context" ? i18n.t("ui.answer.context.change") : node.payload.text

  return i18n.t("ui.answer.step.tools")
}

function repeatSummary(node: TimelineNode | undefined) {
  // PMT ISSUE [261225]: a described command run shows only its count, never the raw command.
  if (node?.payload.kind === "tool")
    return toolCommandDescription(node.payload.tool) ? undefined : toolDescription(node.payload.tool)

  return undefined
}

function durationText(i18n: ReturnType<typeof useI18n>, ms: number) {
  const total = Math.round(ms / 1000)

  if (total < 60) return i18n.t("ui.message.duration.seconds", { count: String(total) })

  if (total < 3600)
    return i18n.t("ui.message.duration.minutesSeconds", {
      minutes: String(Math.floor(total / 60)),
      seconds: String(total % 60),
    })

  return i18n.t("ui.message.duration.hoursMinutes", {
    hours: String(Math.floor(total / 3600)),
    minutes: String(Math.floor(total / 60) % 60),
  })
}

function FoldRow(props: {
  turn: TimelineTurn
  /** The rows of this stretch of the turn's process. A steered prompt splits a turn into several stretches. */
  stretch: readonly TimelineChild[]
  /** Whether this is the stretch the run works in: only it shows the turn's live status and its elapsed time. */
  closing: boolean
  open: boolean
  snapshot: Snapshot
  view: TranscriptView
  now: number
  groupOpen: (key: string) => boolean | undefined
  toggleGroup: (key: string, next: boolean) => void
  onToggle: () => void
  hydrateStep?: (messageIDs: readonly string[]) => void
}) {
  const expandable = () => props.turn.status === "closed"
  const open = () => (expandable() ? props.open : true)

  // A stretch a steered prompt interrupted already did its work; what the run is doing now lives in the stretch below
  // the bubble, so only that one speaks for the turn.
  const state = (): "working" | "worked" | "stopped" | "failed" =>
    props.closing ? foldState(props.turn.status) : "worked"

  const elapsedMs = () =>
    props.closing && props.turn.status === "open" ? runningElapsed(props.turn, props.now) : props.turn.elapsedMs

  // The turn is still waiting for its first model output while this stretch holds only injected context or notices.
  const isOutput = (key: string) => {
    const kind = props.snapshot.nodes.get(key)?.payload.kind

    return kind === "reasoning" || kind === "tool" || kind === "assistant"
  }

  const hasOutput = () =>
    props.stretch.some((child) =>
      child.kind === "node"
        ? isOutput(child.key)
        : (props.snapshot.groups.get(child.key)?.members.some(isOutput) ?? false),
    )

  // 放在 getter 外计算，避免 JSX 编译器把 `&&` 左侧编译成 getter 内的 memo()
  const defaultOpen = () => props.view === "verbose" && props.turn.status === "open"

  // A step runs from its group heading through the rows under it until the next group starts. Blocks keep the
  // rail between two origins one line even when replies stand between the groups.
  const blocks = createMemo(() => {
    const result: { key: string; group?: string; next?: string; children: string[] }[] = []

    for (const child of props.stretch) {
      if (child.kind === "group" || result.length === 0) {
        result.push({
          key: child.key,
          group: child.kind === "group" ? child.key : undefined,
          children: [child.key],
        })
        continue
      }

      result.at(-1)!.children.push(child.key)
    }

    for (let index = 0; index < result.length - 1; index++) result[index].next = result[index + 1].group

    return result
  })

  const blockKeys = createMemo(() => blocks().map((block) => block.key))

  const blockIndex = createMemo(() => new Map(blocks().map((block) => [block.key, block] as const)))

  // Child lookup reads by id so streamed updates reuse the row components instead of rebuilding them under the
  // pointer: the projection hands out a fresh array on every run.
  const childIndex = createMemo(() => new Map(props.stretch.map((child) => [child.key, child] as const)))

  // Only a group that arrives while this fold is watching grows the rail into its step; a transcript opened from
  // history seeds its groups so the rail lands already drawn. Older pages prepend rows and never animate.
  const openingGroups = blocks().flatMap((block) => (block.group ? [block.group] : []))
  // PMT ISSUE [261228]: a turn sent live mounts its fold already holding its first step, so hold the steps back to let
  // the working row paint first and release them with the opening line and origin growing in.
  const deferReveal = openingGroups.length > 0 && props.closing && props.turn.status === "open"
  // PMT ISSUE [261228]: reveal the steps at once unless this is a just-sent run waiting for its opening beat.
  const [revealed, setRevealed] = createSignal(!deferReveal)
  // PMT ISSUE [261228]: seed the groups already on screen as seen, whether held back for the opening beat or a static
  // transcript, so only groups arriving later animate.
  let seenGroups: readonly string[] | undefined = openingGroups.length > 0 ? openingGroups : undefined
  let freshTimer: number | undefined
  // PMT ISSUE [261228]: tracks the opening beat's timer so an unmounting fold cancels it.
  // PMT [261231]: rAF id 与 setTimeout id 分开保存，避免混用两个 id 空间导致误取消。
  let revealFrame: number | undefined
  let revealTimer: number | undefined
  const [freshGroups, setFreshGroups] = createSignal<ReadonlySet<string>>(new Set())

  // PMT ISSUE [261228]: when the first step arrives, its fresh flag also drives the opening origin's line growth.
  const originEntering = createMemo(() => {
    const first = blocks().find((block) => block.group !== undefined)?.group

    return first !== undefined && freshGroups().has(first)
  })

  // PMT ISSUE [261228]: mark a group fresh so its step origin pops in and the segment above it grows.
  const markFresh = (keys: readonly string[]) => {
    setFreshGroups(new Set(keys))

    if (freshTimer !== undefined) window.clearTimeout(freshTimer)
    freshTimer = window.setTimeout(() => {
      freshTimer = undefined
      setFreshGroups(new Set<string>())
    }, 800)
  }

  onMount(() => {
    if (!deferReveal) return

    // PMT ISSUE [261228]: let the working row paint one frame, then release the held steps already carrying their
    // fresh flags so the opening origin's line and dot enter with animation instead of landing drawn.
    revealFrame = window.requestAnimationFrame(() => {
      revealFrame = undefined
      revealTimer = window.setTimeout(() => {
        revealTimer = undefined
        markFresh(blocks().flatMap((block) => (block.group ? [block.group] : [])))
        setRevealed(true)
      }, 120)
    })
  })

  createEffect(() => {
    const groups = blocks().flatMap((block) => (block.group ? [block.group] : []))

    if (seenGroups === undefined) {
      seenGroups = groups.length > 0 ? groups : []

      return
    }

    const previous = seenGroups
    seenGroups = groups

    // PMT [261231]: 按 key 集合识别新出现的 step 组，而不是只比较长度与前缀；首组变化视为历史前置，不做动画。
    if (previous.length > 0 && groups[0] !== previous[0]) return
    const known = new Set(previous)
    const fresh = groups.filter((key) => !known.has(key))

    if (fresh.length > 0) markFresh(fresh)
  })

  onCleanup(() => {
    if (freshTimer !== undefined) window.clearTimeout(freshTimer)
    // PMT ISSUE [261228]: drop the opening beat's pending release when the fold unmounts first.

    // PMT [261231]: 分别用各自正确的取消 API 清理。
    if (revealFrame !== undefined) window.cancelAnimationFrame(revealFrame)
    if (revealTimer !== undefined) window.clearTimeout(revealTimer)
  })

  return (
    <section data-slot="answer-fold" data-turn={props.turn.turn} data-state={state()} class="flex flex-col">
      <div data-slot="answer-fold-head" class="relative">
        <Show when={props.closing && props.turn.status === "open"}>
          <RunningStatus elapsedMs={elapsedMs()} state={hasOutput() ? "working" : "loading"} />
        </Show>
        <Show when={!props.closing || props.turn.status !== "open"}>
          <RunHeader
            state={state()}
            elapsedMs={props.closing ? elapsedMs() : undefined}
            expandable={expandable()}
            open={open()}
            onToggle={props.onToggle}
          />
        </Show>
        {/* PMT ISSUE [261228]: the timeline opens with a turn-wide origin on the head row, summarizing every step
            of the current turn. */}
        {/* PMT ISSUE [261228]: the opening origin waits for the revealed steps so its segment grows with them. */}
        <Show when={revealed() && open() && blocks().some((block) => block.group !== undefined)}>
          <span data-slot="answer-step-rail" aria-hidden="true">
            <StepOrigin live={props.turn.status === "open"}>
              <TurnStats snapshot={props.snapshot} turn={props.turn.turn} />
            </StepOrigin>
            {/* PMT ISSUE [261228]: the opening segment grows down to the first step origin when that step arrives. */}
            <span data-slot="answer-step-line" data-enter={originEntering() ? "" : undefined} />
          </span>
        </Show>
      </div>
      {/* PMT ISSUE [261228]: hold the steps for the opening beat so the working row shows before them. */}
      <Show when={open() && revealed()}>
        <div class="flex flex-col gap-3 pt-2">
          <For each={blockKeys()}>
            {(blockKey) => {
              const block = createMemo(() => blockIndex().get(blockKey))
              const group = createMemo(() => block()?.group)
              const children = createMemo(() => block()?.children ?? NO_CHILDREN)

              const live = createMemo(() => {
                const key = group()

                return key !== undefined && props.snapshot.groups.get(key)?.closed === false
              })

              const entering = createMemo(() => {
                const key = group()

                return key !== undefined && freshGroups().has(key)
              })

              const lineEntering = createMemo(() => {
                const next = block()?.next

                return next !== undefined && freshGroups().has(next)
              })

              return (
                <Show when={block()}>
                  <div
                    data-slot="answer-step"
                    data-group={group() === undefined ? undefined : ""}
                    class="answer-step flex flex-col gap-3"
                  >
                    {/* PMT ISSUE [261228]: a leading node block owns no origin, so its rail carries just the segment
                        that runs down to the first step origin. */}
                    <Show when={!group() && block()?.next}>
                      <span data-slot="answer-step-rail" aria-hidden="true">
                        <span
                          data-slot="answer-step-line"
                          data-lead=""
                          data-enter={lineEntering() ? "" : undefined}
                        />
                      </span>
                    </Show>
                    {/* PMT ISSUE [261225]: hovering a timeline origin opens its step statistics card centered above
                        the dot with an arrow pointing at it. */}
                    <Show when={group()}>
                      {(groupKey) => (
                        <span data-slot="answer-step-rail" aria-hidden="true">
                          <StepOrigin live={live()} enter={entering()}>
                            <Show when={props.snapshot.groups.get(groupKey())}>
                              {(value) => <StepStats group={value()} />}
                            </Show>
                          </StepOrigin>
                          <Show when={block()?.next}>
                            <span data-slot="answer-step-line" data-enter={lineEntering() ? "" : undefined} />
                          </Show>
                        </span>
                      )}
                    </Show>
                    <For each={children()}>
                      {(childKey) => (
                        <FoldChild
                          childKey={childKey}
                          childIndex={childIndex}
                          snapshot={props.snapshot}
                          view={props.view}
                          live={props.turn.status === "open"}
                          defaultOpen={defaultOpen()}
                          groupOpen={props.groupOpen}
                          toggleGroup={props.toggleGroup}
                          hydrateStep={props.hydrateStep}
                        />
                      )}
                    </For>
                  </div>
                </Show>
              )
            }}
          </For>
        </div>
      </Show>
      {/* A folded stretch keeps its own last reply readable; the stretch holding the closing answer leaves it to
          the standalone answer row rendered under the fold. */}
      <Show when={stretchReply(props.snapshot, props.stretch, props.turn.answer, open())}>
        {(node) => (
          <div class="flex flex-col gap-1 pt-2">
            <NodeRow node={node()} view={props.view} live={false} />
          </div>
        )}
      </Show>
    </section>
  )
}

const NO_CHILDREN: readonly string[] = []

// PMT ISSUE [261228]: one origin dot with its hover card, shared by the turn's opening origin and every step origin.
function StepOrigin(props: { live: boolean; enter?: boolean; children: JSX.Element }) {
  return (
    <HoverCard openDelay={160} closeDelay={120} placement="top" gutter={-8}>
      <HoverCard.Trigger as="span" data-slot="answer-step-trigger">
        <span
          data-slot="answer-step-dot"
          data-live={props.live ? "" : undefined}
          data-enter={props.enter ? "" : undefined}
        />
      </HoverCard.Trigger>
      <HoverCard.Portal>
        <HoverCard.Content data-component="hover-card-content" class="answer-step-card">
          {props.children}
          <HoverCard.Arrow data-slot="answer-step-arrow" size={32} />
        </HoverCard.Content>
      </HoverCard.Portal>
    </HoverCard>
  )
}

/** One step's activity totals, shown when the reader points at its timeline origin. */
// PMT ISSUE [261225]: summarize a step as thinking, total tool calls, and per-category counts on origin hover.
function StepStats(props: { group: TimelineGroup }) {
  const i18n = useI18n()

  return (
    <StepStatsPanel
      title={props.group.title ?? processTitle(i18n, props.group)}
      thinking={props.group.thinking}
      counts={props.group.counts}
    />
  )
}

// PMT ISSUE [261228]: the opening timeline origin totals every step of the current turn on hover.
function TurnStats(props: { snapshot: Snapshot; turn: number }) {
  const i18n = useI18n()
  const summary = createMemo(() => summarizeTurn(props.snapshot, props.turn))

  return (
    <StepStatsPanel
      title={i18n.t("ui.answer.step.stats.turn")}
      thinking={summary().thinking}
      counts={summary().counts}
    />
  )
}

// PMT ISSUE [261228]: the statistics panel body now feeds both a single step and the whole turn.
function StepStatsPanel(props: { title: string; thinking: number; counts: readonly ActivityCount[] }) {
  const i18n = useI18n()

  const toolTotal = () =>
    props.counts.reduce((total, item) => (item.kind === "context" ? total : total + item.count), 0)

  const hasSummary = () => props.thinking > 0 || toolTotal() > 0

  return (
    <div data-slot="answer-step-stats">
      <div data-slot="answer-step-stats-head">{props.title}</div>
      <Show when={props.thinking > 0}>
        <StepStatsRow icon={ACTIVITY_ICONS.thinking} label={i18n.t(STEP_STATS.thinking)} value={props.thinking} />
      </Show>
      <Show when={toolTotal() > 0}>
        <StepStatsRow
          icon={ACTIVITY_ICONS.tools}
          label={i18n.t("ui.answer.step.stats.toolCalls")}
          value={toolTotal()}
        />
      </Show>
      <Show when={props.counts.length > 0}>
        <Show when={hasSummary()}>
          <div data-slot="answer-step-stats-separator" />
        </Show>
        <For each={props.counts}>
          {(item) => (
            <StepStatsRow
              sub
              icon={ACTIVITY_ICONS[item.kind]}
              label={i18n.t(STEP_STATS[item.kind])}
              value={item.count}
            />
          )}
        </For>
      </Show>
    </div>
  )
}

// PMT ISSUE [261228]: sum every step of one turn into the opening timeline origin's totals, ranked like one step.
function summarizeTurn(snapshot: Snapshot, turn: number) {
  const counts = new Map<ProcessActivity, number>()
  const order: ProcessActivity[] = []
  let thinking = 0

  for (const group of snapshot.groups.values()) {
    if (group.turn !== turn) continue

    thinking += group.thinking

    for (const item of group.counts) {
      if (!counts.has(item.kind)) order.push(item.kind)
      counts.set(item.kind, (counts.get(item.kind) ?? 0) + item.count)
    }
  }

  const ranked: ActivityCount[] = [...counts]
    .map(([kind, count]) => ({ kind, count }))
    .sort((left, right) => right.count - left.count || order.indexOf(left.kind) - order.indexOf(right.kind))

  return { thinking, counts: ranked }
}

// PMT ISSUE [261225]: one labeled count row inside the step statistics card.
function StepStatsRow(props: { icon: IconName; label: string; value: number; sub?: boolean }) {
  return (
    <div data-slot="answer-step-stats-row" data-sub={props.sub ? "" : undefined}>
      <span data-slot="answer-step-stats-label">
        <Icon name={props.icon} size="small" />
        {props.label}
      </span>
      <span data-slot="answer-step-stats-value">{props.value}</span>
    </div>
  )
}

/** A group that holds only thought and the injections preceding it is the opening thought of its stretch; it reads
 * as the request being analyzed instead of as a context or tool summary. */
function openingThought(snapshot: Snapshot, group: TimelineGroup) {
  let thought = false

  for (const key of group.members) {
    const kind = snapshot.nodes.get(key)?.payload.kind

    if (kind === "reasoning") thought = true
    else if (kind !== "notice" && kind !== "context") return false
  }

  return thought
}

/** One row of a step block: a reply row, or a process group with its own disclosure. */
function FoldChild(props: {
  childKey: string
  childIndex: Accessor<ReadonlyMap<string, TimelineChild>>
  snapshot: Snapshot
  view: TranscriptView
  live: boolean
  defaultOpen: boolean
  groupOpen: (key: string) => boolean | undefined
  toggleGroup: (key: string, next: boolean) => void
  hydrateStep?: (messageIDs: readonly string[]) => void
}) {
  const child = createMemo(() => props.childIndex().get(props.childKey))

  return (
    <Show when={child()}>
      {(value) => {
        if (value().kind === "node") {
          const node = createMemo(() => props.snapshot.nodes.get(props.childKey))

          return (
            <Show when={node()}>
              {(nodeValue) => (
                <NodeRow node={nodeValue()} view={props.view} live={props.live} defaultOpen={props.defaultOpen} />
              )}
            </Show>
          )
        }

        const group = createMemo(() => props.snapshot.groups.get(props.childKey))

        // A group with one row has nothing to summarize: a heading around it would restate that row
        // and opening it would show the same line twice. Lay the row itself down instead.
        const solo = createMemo(() => {
          const value = group()
          const items = value?.items

          // A titled step keeps its heading so the model-written name stays visible.
          return items?.length === 1 && items[0].kind === "row" && value?.title === undefined ? items[0] : undefined
        })

        return (
          <Show when={group()}>
            {(groupValue) => (
              <Show
                when={solo()}
                fallback={
                  <GroupSeat
                    group={groupValue()}
                    snapshot={props.snapshot}
                    view={props.view}
                    leadingThought={openingThought(props.snapshot, groupValue())}
                    open={props.groupOpen(props.childKey)}
                    onToggle={(next) => props.toggleGroup(props.childKey, next)}
                    hydrateStep={props.hydrateStep}
                  />
                }
              >
                {(item) => (
                  <GroupItemRow
                    item={item()}
                    snapshot={props.snapshot}
                    view={props.view}
                    live={!groupValue().closed}
                    leadingThought={openingThought(props.snapshot, groupValue())}
                    hydrate={() => {
                      if (props.hydrateStep === undefined) return

                      const ids = new Set<string>()

                      for (const key of groupValue().members) {
                        const messageID = props.snapshot.nodes.get(key)?.messageID

                        if (messageID !== undefined) ids.add(messageID)
                      }

                      if (ids.size > 0) props.hydrateStep([...ids])
                    }}
                  />
                )}
              </Show>
            )}
          </Show>
        )
      }}
    </Show>
  )
}

/** Under an answer: the files its turn produced, from the turn diff once loaded, else its steps' recorded files. */
const NO_FILES: readonly ChangedFile[] = []

function TurnChanges(props: {
  snapshot: Snapshot
  turn: TimelineTurn
  from?: string
  onOpenFile?: (path: string, from?: string) => void
}) {
  const i18n = useI18n()
  // PMT ISSUE [261225]: 每个回答只显示自己记录的产出，不再读取全局 turn diff 覆盖或补充。
  const files = () => props.snapshot.changes.get(props.turn.turn) ?? NO_FILES

  return (
    <Show when={files().length > 0}>
      <div data-slot="answer-changes">
        {/* PMT ISSUE [261225]: the block under the answer is the turn's output list, covering every produced or changed file. */}
        <div data-slot="answer-changes-heading">{i18n.plural("ui.sessionTurn.outputs.count", files().length)}</div>
        <div data-slot="answer-changes-list">
          <For each={files()}>
            {(file) => (
              <button
                type="button"
                data-slot="answer-change"
                title={file.path}
                aria-label={file.path}
                onClick={() => props.onOpenFile?.(file.path, props.from)}
              >
                <FileIcon node={{ path: file.path, type: "file" }} />
                <span data-slot="answer-change-name">
                  <Show when={getDirectory(file.path)}>
                    {(directory) => (
                      <span data-slot="answer-change-directory">
                        <span data-slot="answer-change-directory-inner">{directory()}</span>
                      </span>
                    )}
                  </Show>
                  <span data-slot="answer-change-filename">{getFilename(file.path)}</span>
                </span>
                {/* PMT ISSUE [261225]: mark whether this turn created the file or changed an existing one. */}
                <span data-slot="answer-change-status" data-status={file.status}>
                  {i18n.t(file.status === "added" ? "ui.sessionTurn.outputs.added" : "ui.sessionTurn.outputs.modified")}
                </span>
                <span data-slot="answer-change-stats">
                  <DiffChanges changes={{ additions: file.additions, deletions: file.deletions }} />
                </span>
              </button>
            )}
          </For>
        </div>
      </div>
    </Show>
  )
}

/** The last reply of one folded stretch, unless the stretch holds the turn's closing answer shown beneath it. */
function stretchReply(
  snapshot: Snapshot,
  stretch: readonly TimelineChild[],
  answer: string | null,
  open: boolean,
) {
  if (open || (answer && stretch.some((child) => child.kind === "node" && child.key === answer))) return undefined

  let reply: TimelineNode | undefined

  for (const child of stretch) {
    if (child.kind !== "node") continue
    const node = snapshot.nodes.get(child.key)

    if (node?.payload.kind === "assistant" && !node.hidden) reply = node
  }

  return reply
}

/** L1: one contiguous work run, its own disclosure and verb-phrase title. */
function GroupSeat(props: {
  group: TimelineGroup
  snapshot: Snapshot
  view: TranscriptView
  leadingThought?: boolean
  open?: boolean
  onToggle: (next: boolean) => void
  hydrateStep?: (messageIDs: readonly string[]) => void
}) {
  const i18n = useI18n()
  const rows = useContext(RowDisclosureContext)
  const scrollTops = useContext(GroupScrollTopsContext)
  const live = () => !props.group.closed

  // A step opens itself while it runs and closes when it settles, unless the reader set it themselves. A row the
  // reader opened inside it counts too: settling the step must not fold away what they are reading.
  const readerOpened = () =>
    props.group.members.some((key) => rows?.open(key) === true) ||
    props.group.items.some((item) => item.kind === "repeat" && rows?.open(item.key) === true)

  // Standard keeps the process on its headings: a live step names what it is doing on the line and opens only when the
  // reader asks. The reading modes open a running step themselves. Opening a row inside it keeps it open regardless.
  const open = () => props.open ?? ((props.view !== "standard" && live()) || readerOpened())

  // Opening a long step mounts its rows in frame-sized chunks, so a click never blocks the paint with hundreds of
  // rows and their tool cards. The small steps most readers open settle in the first render.
  const [mountedItems, setMountedItems] = createSignal(GROUP_MOUNT_CHUNK)
  let mountFrame: number | undefined
  const itemIndex = createMemo(() => new Map(props.group.items.map((item) => [item.key, item] as const)))

  const visibleItems = createMemo(() => {
    const items = props.group.items
    const count = Math.min(mountedItems(), items.length)

    return (count >= items.length ? items : items.slice(0, count)).map((item) => item.key)
  })

  createEffect(() => {
    const total = props.group.items.length

    if (!open()) {
      if (mountFrame !== undefined) {
        cancelAnimationFrame(mountFrame)
        mountFrame = undefined
      }

      if (mountedItems() > GROUP_MOUNT_CHUNK) setMountedItems(GROUP_MOUNT_CHUNK)

      return
    }

    if (mountFrame !== undefined || mountedItems() >= total) return
    mountFrame = requestAnimationFrame(() => {
      mountFrame = undefined
      setMountedItems((current) => Math.min(props.group.items.length, current + GROUP_MOUNT_CHUNK))
    })
  })

  onCleanup(() => {
    if (mountFrame !== undefined) cancelAnimationFrame(mountFrame)
  })

  // Hydrate only the rows currently mounted in this open step, and only the IDs not requested yet. Reading
  // `snapshot` here is unavoidable, but returning a stable string keeps the effect from running on every streamed
  // frame; the actual hydration call is untracked so its store reads do not become dependencies.
  const requestedHydration = new Set<string>()

  const hydrationIDs = createMemo(() => {
    if (!open()) return ""

    const items = props.group.items
    const count = Math.min(mountedItems(), items.length)
    const keys = new Set<string>()

    for (const item of count >= items.length ? items : items.slice(0, count)) {
      if (item.kind === "row") keys.add(item.key)
      else for (const key of item.members) keys.add(key)
    }

    const ids = new Set<string>()

    for (const key of keys) {
      const messageID = props.snapshot.nodes.get(key)?.messageID

      if (messageID !== undefined) ids.add(messageID)
    }

    return [...ids].sort().join("\u0000")
  })

  createEffect(() => {
    if (!open()) {
      requestedHydration.clear()

      return
    }

    const hydrateStep = props.hydrateStep
    const key = hydrationIDs()

    if (!key || hydrateStep === undefined) return
    const pending = key.split("\u0000").filter((id) => id && !requestedHydration.has(id))

    if (pending.length === 0) return

    for (const id of pending) requestedHydration.add(id)
    untrack(() => hydrateStep([...pending]))
  })

  const activity = () => props.group.running ?? props.group.counts[0]?.kind ?? "thinking"

  const openingLabel = (): UiI18nOrdinaryKey | undefined =>
    props.leadingThought ? (live() ? "ui.answer.step.firstRequest" : "ui.answer.step.done.firstRequest") : undefined

  // While the heading reads as a pending analysis it carries the thinking mark, even when the
  // group mixes in a tool. Settled groups keep marking their tools.
  const icon = (): IconName => {
    if (props.leadingThought) return ACTIVITY_ICONS.thinking

    if (live() && activity() === "thinking") return ACTIVITY_ICONS.thinking

    const declared = props.group.icon

    return declared && isIconName(declared) ? declared : ACTIVITY_ICONS[activity()]
  }

  const title = () => {
    if (props.group.title) return props.group.title

    const opening = openingLabel()

    if (opening) return i18n.t(opening)

    // A run of one tool phrases that tool itself; a mixed run still reads as a summary of categories.
    const own = props.group.single && props.group.lead ? toolTitle(i18n, props.group.lead, !live()) : undefined

    if (own) return own

    return live() ? liveTitle(i18n, props.group) : processTitle(i18n, props.group)
  }

  const bodyID = createUniqueId()
  let body: HTMLDivElement | undefined
  let scrolled: HTMLDivElement | undefined
  let observer: ResizeObserver | undefined
  let observerFrame: number | undefined
  let restoreFrame: number | undefined
  const [edges, setEdges] = createSignal({ up: false, down: false })
  const [overflowing, setOverflowing] = createSignal(false)

  // Every open group's body is the scrollport, running or settled. No size threshold: a short group simply does not
  // overflow its cap, so it looks exactly as it did before.
  const capped = () => open()

  // Only a body that actually overflows becomes a keyboard-reachable region and reserves a scrollbar gutter.
  const panel = () => capped() && overflowing()

  // Follow intent, not an animation: a running group stays at its newest row while content grows, and the reader
  // takes it over simply by scrolling away from the bottom. A settled group never moves on its own.
  const [following, setFollowing] = createSignal(!props.group.closed)
  // PMT [261231]: group 的 closed 状态变化时同步跟随意图，避免挂载后状态不更新。
  createEffect(() => {
    setFollowing(!props.group.closed)
  })

  const stick = () => {
    const element = body

    if (!element || !following()) return
    element.scrollTop = element.scrollHeight
  }

  const reportEdges = () => {
    const element = body

    if (!element) return
    const floor = Math.max(0, element.scrollHeight - element.clientHeight)
    const next = { up: element.scrollTop > 1, down: element.scrollTop < floor - 1 }

    setOverflowing(floor > 0)

    setEdges((previous) => (previous.up === next.up && previous.down === next.down ? previous : next))

    if (props.group.closed && capped()) scrollTops.set(props.group.key, element.scrollTop)
  }

  // Intent follows the position: the same rule reads a programmatic stick and the reader's own scrolling, so no
  // source flag can be left stale by a wheel event that moved nothing.
  const onScroll = () => {
    const element = body

    if (!element) return
    const floor = Math.max(0, element.scrollHeight - element.clientHeight)

    setFollowing(element.scrollTop >= floor - 1)
    reportEdges()
  }

  const bind = (element: HTMLDivElement) => {
    if (scrolled === element && observer) return
    observer?.disconnect()

    if (observerFrame !== undefined) cancelAnimationFrame(observerFrame)
    observerFrame = undefined
    scrolled = element

    if (typeof ResizeObserver === "undefined") return
    observer = new ResizeObserver(() => {
      // Writing the scroll position and the edge state straight from the callback re-lays-out the box that was
      // just measured and re-arms the observer (`ResizeObserver loop completed`). Defer a frame so the callback
      // only reads, and skip it if the body was rebound meanwhile.
      if (observerFrame !== undefined) return
      observerFrame = requestAnimationFrame(() => {
        observerFrame = undefined

        if (body !== element) return
        // Settle at the bottom before reporting, so the edge fades describe the position the reader ends up at.
        stick()
        reportEdges()
      })
    })
    observer.observe(element)
    // The body is the scrollport; growth happens in the uncapped content box inside it.

    if (element.firstElementChild) observer.observe(element.firstElementChild)
    reportEdges()
  }

  const attach = (element: HTMLDivElement) => {
    body = element

    if (restoreFrame !== undefined) cancelAnimationFrame(restoreFrame)
    restoreFrame = undefined
    // Read the stored offset before binding: the first measurement would otherwise report 0 and overwrite it.
    const saved = scrollTops.get(props.group.key)
    bind(element)

    // A running group opens at its newest row (the observer sticks it once laid out); a settled one resumes where
    // the reader left it, since its content no longer changes.
    if (!props.group.closed || saved === undefined) return
    restoreFrame = requestAnimationFrame(() => {
      restoreFrame = undefined

      if (body !== element || !capped()) return
      element.scrollTop = Math.min(saved, Math.max(0, element.scrollHeight - element.clientHeight))
      reportEdges()
    })
  }

  // `<Show>` disposes only the body DOM, not this component, so a collapse has to release the observer and frames
  // itself; `onCleanup` alone would leave them watching a detached element.
  const detach = () => {
    if (observerFrame !== undefined) cancelAnimationFrame(observerFrame)

    if (restoreFrame !== undefined) cancelAnimationFrame(restoreFrame)
    observerFrame = undefined
    restoreFrame = undefined
    observer?.disconnect()
    observer = undefined
    body = undefined
    scrolled = undefined
  }

  createEffect(() => {
    // The body is already mounted when the cap first applies; rebind so the observer follows the current element.
    open()
    capped()

    if (!open()) return detach()

    if (body?.isConnected) bind(body)
  })

  onCleanup(detach)

  return (
    <section
      data-slot="answer-group"
      data-state={open() ? "open" : "closed"}
      data-process-activity={activity()}
      class="flex flex-col"
    >
      <button
        type="button"
        data-process-activity={activity()}
        aria-expanded={open()}
        aria-controls={bodyID}
        class="group/heading flex min-w-0 w-full items-center gap-[6px] text-start text-[length:var(--content-font-size,14px)] leading-[24px] hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-v2-border-border-focus"
        style={{ color: "var(--answer-ink-tertiary)" }}
        onClick={(event) => {
          event.currentTarget.focus()
          props.onToggle(!open())
        }}
      >
        <span class="flex min-w-0 items-center" data-slot="answer-group-leading">
          <LeadingSlot icon={<FlowIcon name={icon()} />} open={open()} scope="heading" />
        </span>
        <span
          data-live={live() ? "" : undefined}
          class="flex h-[24px] min-w-0 flex-1 items-center overflow-hidden"
          data-slot="answer-group-content"
        >
          <span class="shrink-0">
            <TextShimmer text={title()} active={live()} />
          </span>
        </span>
      </button>
      <Show when={open()}>
        <div
          id={bodyID}
          data-slot="answer-group-body"
          data-capped={capped() ? "" : undefined}
          data-overflowing={panel() ? "" : undefined}
          data-can-scroll-up={edges().up ? "" : undefined}
          data-can-scroll-down={edges().down ? "" : undefined}
          tabIndex={panel() ? 0 : undefined}
          role={panel() ? "region" : undefined}
          aria-label={panel() ? i18n.t("ui.scrollView.ariaLabel") : undefined}
          ref={attach}
          onScroll={onScroll}
          class="answer-group-body"
        >
          <div class="answer-tree flex flex-col gap-1 pt-1">
            <For each={visibleItems()}>
              {(key) => {
                const item = createMemo(() => itemIndex().get(key))

                return (
                  <Show when={item()}>
                    {(value) => (
                      <GroupItemRow
                        item={value()}
                        snapshot={props.snapshot}
                        view={props.view}
                        live={!props.group.closed}
                      />
                    )}
                  </Show>
                )
              }}
            </For>
          </div>
        </div>
      </Show>
    </section>
  )
}

/** One entry of a group body: a plain row, or a folded run of identical consecutive steps. */
function GroupItemRow(props: {
  item: GroupItem
  snapshot: Snapshot
  view: TranscriptView
  live: boolean
  leadingThought?: boolean
  hydrate?: () => void
}) {
  // 同 FoldRow：避免编译器把 `&&` 左侧放进 getter 内的 memo()
  const defaultOpen = () => props.view === "verbose" && props.live

  // PMT [261231]: repeat item 的 members 增长时重新补拉，而不是只在挂载时调用一次。
  createEffect(() => {
    if (props.item.kind === "repeat") props.item.members.join("\u0000")
    untrack(() => props.hydrate?.())
  })

  return props.item.kind === "row" ? (
    <Show when={props.snapshot.nodes.get(props.item.key)}>
      {(node) => (
        <NodeRow
          node={node()}
          view={props.view}
          live={props.live}
          defaultOpen={defaultOpen()}
          leadingThought={props.leadingThought}
        />
      )}
    </Show>
  ) : (
    <RepeatRow
      item={props.item}
      snapshot={props.snapshot}
      view={props.view}
      live={props.live}
      defaultOpen={defaultOpen()}
    />
  )
}

/** L2: identical consecutive steps folded into one row; open it to read each step, and each step again. */
function RepeatRow(props: {
  item: Extract<GroupItem, { kind: "repeat" }>
  snapshot: Snapshot
  view: TranscriptView
  live: boolean
  defaultOpen?: boolean
}) {
  const i18n = useI18n()
  const rows = useContext(RowDisclosureContext)
  // The run's disclosure outlives a streamed projection for the same reason the rows' does.
  const expanded = () => rows?.open(props.item.key) ?? props.defaultOpen ?? false
  const first = createMemo(() => props.snapshot.nodes.get(props.item.members[0]))

  // A folded run keeps the tool mark its members carry, so it reads at the same weight as the heading and single rows.
  const icon = (): IconName => {
    const payload = first()?.payload
    const declared = payload?.kind === "tool" ? toolMark(payload.tool) : undefined

    return declared && isIconName(declared) ? declared : ACTIVITY_ICONS[props.item.activity]
  }

  const count = () => i18n.t("ui.answer.repeat.count", { count: String(props.item.members.length) })

  const summary = () => {
    const detail = repeatSummary(first())

    return detail ? `${detail} ${count()}` : count()
  }

  const state = () => {
    const members = props.item.members.map((key) => props.snapshot.nodes.get(key)?.payload)

    if (members.some((payload) => payload?.kind === "tool" && payload.tool.state.status === "error")) return "error"

    if (
      members.some(
        (payload) =>
          payload?.kind === "tool" &&
          (payload.tool.state.status === "running" || payload.tool.state.status === "streaming"),
      )
    )
      return "running"

    return "ok"
  }

  return (
    <DisclosureRow
      title={repeatLabel(i18n, first())}
      summary={summary()}
      summaryDanger={state() === "error"}
      state={state()}
      expanded={expanded()}
      leading={<FlowIcon name={icon()} />}
      onToggle={() => rows?.toggle(props.item.key, !expanded())}
    >
      <div class="answer-tree answer-tree-nested flex flex-col gap-1">
        <For each={props.item.members}>
          {(key) => (
            <Show when={props.snapshot.nodes.get(key)}>
              {(node) => <NodeRow node={node()} view={props.view} live={props.live} defaultOpen={props.defaultOpen} />}
            </Show>
          )}
        </For>
      </div>
    </DisclosureRow>
  )
}

/** The settled turn header: label, duration, chevron, and a hairline under it. */
function RunHeader(props: {
  state: "working" | "worked" | "stopped" | "failed"
  elapsedMs?: number
  expandable?: boolean
  open?: boolean
  onToggle?: () => void
}) {
  const i18n = useI18n()
  const showDuration = () => props.state === "working" || props.state === "worked"

  const label = () => {
    if (props.state === "stopped") return i18n.t("ui.answer.stopped")

    if (props.state === "failed") return i18n.t("ui.answer.failed")
    const timed = props.elapsedMs !== undefined && props.elapsedMs >= 1000

    if (props.state === "working") return timed ? i18n.t("ui.answer.workingPrefix") : i18n.t("ui.answer.working")

    return timed ? i18n.t("ui.answer.workedPrefix") : i18n.t("ui.answer.worked")
  }

  return (
    <div role="status" class="min-w-0 w-full" data-slot="answer-run-header" data-state={props.state}>
      <button
        type="button"
        aria-expanded={props.open}
        disabled={!props.expandable}
        aria-label={
          props.expandable ? i18n.t(props.open ? "ui.sessionTurn.steps.hide" : "ui.sessionTurn.steps.show") : undefined
        }
        class="flex min-h-[33px] min-w-0 w-full items-center gap-1.5 border-b-[0.5px] border-v2-border-border-strong pb-2 text-start text-[length:var(--content-font-size,14px)] leading-[normal] disabled:cursor-default enabled:hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-v2-border-border-focus"
        style={{ color: "var(--answer-ink-tertiary)" }}
        onClick={(event) => {
          event.currentTarget.focus()
          props.onToggle?.()
        }}
      >
        <Show
          when={props.state === "working"}
          fallback={
            <bdi dir="auto" class="min-w-0 truncate">
              {label()}
            </bdi>
          }
        >
          <TextShimmer text={label()} active />
        </Show>
        <Show when={showDuration() ? props.elapsedMs : undefined}>
          {(ms) => (
            <Show when={ms() >= 1000}>
              <span class="shrink-0 font-mono tabular-nums">{durationText(i18n, ms())}</span>
            </Show>
          )}
        </Show>
        <Show when={props.expandable}>
          <Icon
            aria-hidden="true"
            name="chevron-down"
            size="small"
            class={`shrink-0 transition-transform motion-reduce:transition-none ${props.open ? "" : "-rotate-90"}`}
          />
        </Show>
      </button>
    </div>
  )
}

function NodeRow(props: {
  node: TimelineNode
  view: TranscriptView
  live: boolean
  defaultOpen?: boolean
  leadingThought?: boolean
}): JSX.Element | null {
  const rows = useContext(RowDisclosureContext)

  // PMT [261231]: 改为 <Show> 响应式读取 hidden/key，避免组件体一次性读取 props 锁死后续状态变化。
  return (
    <Show when={!props.node.hidden}>
      <div
        data-slot="answer-row"
        data-kind={props.node.payload.kind}
        data-message-id={props.node.messageID}
        data-timeline-part-id={props.node.partID}
      >
        <Payload
          node={props.node}
          payload={props.node.payload}
          messageID={props.node.messageID ?? ""}
          cacheKey={props.node.key}
          view={props.view}
          live={props.live}
          leadingThought={props.leadingThought}
          rowOpen={rows?.open(props.node.key) ?? props.defaultOpen}
          onToggleRow={rows ? (next) => rows.toggle(props.node.key, next) : undefined}
        />
      </div>
    </Show>
  )
}

/**
 * The closing reply's own facts: copy, the agent and model that produced it, and when it finished. They sit under
 * the answer and stay visible.
 */
function ReplyFooter(props: { node: TimelineNode; text: string }) {
  const i18n = useI18n()
  const data = useContext(DataContext)
  const meta = useContext(ReplyMetaContext)
  const actions = useContext(MessageActionsContext)
  const message = createMemo(() => (props.node.messageID ? meta.assistant(props.node.messageID) : undefined))
  const closing = () => meta.closingReply(props.node.turn) === props.node.key
  const [copied, setCopied] = createSignal(false)
  let copiedTimer: ReturnType<typeof setTimeout> | undefined
  let disposed = false

  const copy = async () => {
    if (!(await writeClipboard(props.text)) || disposed) return

    if (copiedTimer !== undefined) clearTimeout(copiedTimer)
    setCopied(true)
    copiedTimer = setTimeout(() => {
      copiedTimer = undefined
      setCopied(false)
    }, 2000)
  }

  onCleanup(() => {
    disposed = true

    if (copiedTimer !== undefined) clearTimeout(copiedTimer)
    copiedTimer = undefined
  })

  const fork = () => {
    const value = message()

    if (!value || !actions.sessionID) return

    actions.actions?.forkAfter?.({ sessionID: actions.sessionID, messageID: value.id })
  }

  const referenceCount = () => {
    const value = message()

    return value ? meta.referenceCount(value.id) : 0
  }

  const openReferences = () => {
    const value = message()

    if (value) meta.openReferences?.(value.id)
  }

  const labels = createMemo(() => {
    const value = message()

    if (!value) return []

    const agent = agentLabel(value.agent, true)

    const name =
      data?.store.provider?.all?.get(value.model.providerID)?.models?.[value.model.id]?.name ?? value.model.id

    const variant =
      value.model.variant && value.model.variant !== "default"
        ? value.model.variant[0]?.toUpperCase() + value.model.variant.slice(1)
        : ""

    return [agent, name, variant].filter((label) => label)
  })

  return (
    <Show when={closing() && props.text.trim().length > 0 && message()}>
      <div data-slot="answer-reply-footer">
        <Tooltip
          appearance="compact"
          value={copied() ? i18n.t("ui.message.copied") : i18n.t("ui.message.copyResponse")}
          placement="top"
          gutter={4}
        >
          <IconButton
            icon={<Icon name={copied() ? "check" : "outline-copy"} size="normal" />}
            size="normal"
            variant="ghost-muted"
            onMouseDown={(event) => event.preventDefault()}
            onClick={copy}
            aria-label={copied() ? i18n.t("ui.message.copied") : i18n.t("ui.message.copyResponse")}
          />
        </Tooltip>
        <Show when={actions.actions?.forkAfter && actions.sessionID}>
          <Tooltip appearance="compact" value={i18n.t("ui.message.forkResponse")} placement="top" gutter={4}>
            <IconButton
              icon={<Icon name="fork" size="normal" />}
              size="normal"
              variant="ghost-muted"
              disabled={message()?.time.completed === undefined}
              onMouseDown={(event) => event.preventDefault()}
              onClick={fork}
              aria-label={i18n.t("ui.message.forkResponse")}
            />
          </Tooltip>
        </Show>
        <Show when={meta.openReferences !== undefined && referenceCount() > 0}>
          <Tooltip appearance="compact" value={i18n.t("ui.references.open")} placement="top" gutter={4}>
            <IconButton
              icon={<Icon name="library" size="normal" />}
              size="normal"
              variant="ghost-muted"
              onMouseDown={(event) => event.preventDefault()}
              onClick={openReferences}
              aria-label={i18n.t("ui.references.open")}
            />
          </Tooltip>
        </Show>
        <ReplyUsageButton
          tokens={() => meta.turnTokens(props.node.turn) ?? message()?.tokens}
          epoch={() => meta.epochUsage()}
          session={() => meta.sessionTokens()}
        />
        <Show when={labels().length > 0}>
          <span data-slot="answer-reply-meta">
            <For each={labels()}>
              {(label, index) => (
                <>
                  <Show when={index() > 0}>
                    <span data-slot="answer-reply-meta-separator" aria-hidden="true">
                      {"\u00B7"}
                    </span>
                  </Show>
                  <span data-slot="answer-reply-meta-item" dir="auto">
                    {label}
                  </span>
                </>
              )}
            </For>
          </span>
        </Show>
      </div>
    </Show>
  )
}

/**
 * The reply's token bill: its turn's Steps, the current context epoch (everything after the newest completed
 * compaction), and the whole Session. The first two come from the loaded transcript; the Session total comes from its
 * durable record, so a paged history still reports the full figure.
 */
function ReplyUsageButton(props: {
  tokens: () => ReplyTokens | undefined
  epoch: () => { tokens: ReplyTokens; partial: boolean } | undefined
  session: () => ReplyTokens | undefined
}) {
  const i18n = useI18n()

  const triggerLabel = () => {
    const tokens = props.tokens()

    return tokens
      ? `${i18n.t("ui.message.usage.label")} ${compactTokens(usageTotal(tokens))}`
      : i18n.t("ui.message.usage.label")
  }

  const total = (tokens: ReplyTokens) =>
    i18n.t("ui.message.usage.tokens", { tokens: compactTokens(usageTotal(tokens)) })

  return (
    <HoverCard openDelay={180} closeDelay={120} placement="top" gutter={4}>
      <HoverCard.Trigger
        as="button"
        type="button"
        class="answer-usage-trigger"
        aria-label={i18n.t("ui.message.usage.open")}
      >
        <Icon name="database" size="normal" />
        <span>{triggerLabel()}</span>
      </HoverCard.Trigger>
      <HoverCard.Portal>
        <HoverCard.Content data-component="hover-card-content" class="answer-usage-card">
          <div data-slot="answer-usage-body">
            <div data-slot="answer-usage-head">{i18n.t("ui.message.usage.title")}</div>
            <Show when={props.tokens()} fallback={<UsageRow label={i18n.t("ui.message.usage.message")} value="—" />}>
              {(tokens) => (
                <>
                  <UsageRow label={i18n.t("ui.message.usage.message")} value={total(tokens())} />
                  <UsageRow
                    sub
                    label={i18n.t("ui.message.usage.cacheMiss")}
                    value={compactTokens(tokens().input + tokens().cache.write)}
                  />
                  <UsageRow
                    sub
                    label={i18n.t("ui.message.usage.output")}
                    value={compactTokens(tokens().output + tokens().reasoning)}
                  />
                  <UsageRow
                    sub
                    label={i18n.t("ui.message.usage.cacheHit")}
                    value={compactTokens(tokens().cache.read)}
                  />
                </>
              )}
            </Show>
            <Show when={props.epoch()}>
              {(epoch) => (
                <>
                  <div data-slot="answer-usage-separator" />
                  <UsageRow label={i18n.t("ui.message.usage.epoch")} value={total(epoch().tokens)} />
                  <Show when={epoch().partial}>
                    <div data-slot="answer-usage-note">{i18n.t("ui.message.usage.partial")}</div>
                  </Show>
                </>
              )}
            </Show>
            <Show when={props.session()}>
              {(tokens) => (
                <>
                  <div data-slot="answer-usage-separator" />
                  <UsageRow label={i18n.t("ui.message.usage.session")} value={total(tokens())} />
                </>
              )}
            </Show>
          </div>
        </HoverCard.Content>
      </HoverCard.Portal>
    </HoverCard>
  )
}

function emptyTokens(): ReplyTokens {
  return { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
}

function addTokens(target: ReplyTokens, tokens: ReplyTokens) {
  target.input += tokens.input
  target.output += tokens.output
  target.reasoning += tokens.reasoning
  target.cache.read += tokens.cache.read
  target.cache.write += tokens.cache.write
}

// PMT ISSUE: Reply usage double-counted the cached prompt prefix every Step resent, so summing cache hits and misses
// inflated a turn's total. Count each token once — new input and generated output — and report cache reuse separately.
function usageTotal(tokens: ReplyTokens) {
  return tokens.input + tokens.cache.write + tokens.output + tokens.reasoning
}

function compactTokens(value: number) {
  if (value >= 999_500) return `${decimal(value / 1_000_000)}M`

  if (value >= 1_000) return `${decimal(value / 1_000)}K`

  return String(value)
}

function decimal(value: number) {
  const fixed = value >= 100 ? String(Math.round(value)) : value.toFixed(1)

  return fixed.endsWith(".0") ? fixed.slice(0, -2) : fixed
}

function UsageRow(props: { label: string; value: string; sub?: boolean }) {
  return (
    <div data-slot="answer-usage-row" data-sub={props.sub ? "" : undefined}>
      <span>{props.label}</span>
      <span data-slot="answer-usage-value">{props.value}</span>
    </div>
  )
}

// A prompt past 12 lines shows its first 8, matching the conversation surface's fold: a fold always hides at
// least 5 lines, so a prompt just past the limit never folds away a line or two.
const INPUT_FOLD = { over: 12, show: 8 }

const NO_ATTACHMENTS: readonly PromptAttachment[] = []

// PMT [261231]: 没有路径附件时共享的空列表。
const NO_REFERENCES: readonly SessionUserAttachmentReference[] = []

const NO_AGENTS: readonly PromptAgentAttachment[] = []

const NO_SKILLS: readonly PromptSkillAttachment[] = []

/**
 * The prompt bubble. A long prompt folds to its first lines and keeps the rest behind a Read more toggle.
 *
 * Pictures the prompt carried sit above the bubble as thumbnails. Any other file is a reference the writer pasted,
 * so it reads as a link at the end of the prompt text instead of a second block; a file the writer already named in
 * the text keeps its mention there and gets no second link.
 */
function InputBubble(props: {
  text: string
  attachments?: readonly PromptAttachment[]
  // PMT [261231]: 路径附件（如粘贴长文本转成的 txt）像图片一样显示在气泡上方。
  references?: readonly SessionUserAttachmentReference[]
  agents?: readonly PromptAgentAttachment[]
  skills?: readonly PromptSkillAttachment[]
  cacheKey: string
  messageID: string
  createdAt: number
}) {
  const i18n = useI18n()
  const messageActions = useContext(MessageActionsContext)
  const rows = useContext(RowDisclosureContext)
  // The reader's disclosure lives in the page's store, so a streamed projection rebuild keeps it open.
  const expanded = () => rows?.open(props.cacheKey) === true
  // Hard line breaks are a floor on the laid-out lines, so most long prompts fold before the bubble is measured.
  const [lines, setLines] = createSignal(props.text.trimEnd().split("\n").length)
  const long = () => lines() > INPUT_FOLD.over
  const folded = () => long() && !expanded()

  const attachments = () => props.attachments ?? NO_ATTACHMENTS
  // PMT [261231]: 路径附件作为文件卡片与图片同排在气泡上方。
  const references = () => props.references ?? NO_REFERENCES
  const pictures = () => attachments().filter((file) => file.mime.startsWith("image/"))
  const links = () => attachments().filter((file) => !file.mime.startsWith("image/") && file.mention === undefined)
  // A file the writer already named in the text keeps its mention there and gets no second link.
  const inlineFiles = () => attachments().filter((file) => !!file.mention)
  const agents = () => props.agents ?? NO_AGENTS
  const skills = () => props.skills ?? NO_SKILLS
  const hasText = () => props.text.trim().length > 0 || links().length > 0

  const openMention = (file: PromptAttachment) => {
    const path = file.source.type === "uri" ? localImagePath(file.source.uri) : undefined

    if (!path) return

    messageActions.actions?.openReference?.({ name: file.name ?? getFilename(path), mime: file.mime, path })
  }

  let content: HTMLDivElement | undefined

  // The prompt is laid out whole and clipped, so its own height is the measure at any width. The observer's first
  // delivery measures a row that just mounted: measuring here as well would read style and layout in the middle of the
  // page insert that mounted this row, once per bubble, so every insert would recalculate the whole transcript instead
  // of landing in a frame. A delivery runs after layout and before paint, so the fold still applies to the first frame.
  const measure = () => {
    if (!content?.isConnected || content.offsetHeight === 0) return
    const lineHeight = parseFloat(getComputedStyle(content).lineHeight) || 22
    setLines(Math.round(content.offsetHeight / lineHeight))
  }

  onMount(() => {
    // A prompt that carries only pictures has no text block, so there is nothing to fold and nothing to observe.
    if (!content) return
    const observer = new ResizeObserver(measure)
    observer.observe(content)
    onCleanup(() => observer.disconnect())
  })

  return (
    <div data-slot="user-message-body" class="flex w-fit max-w-[min(82%,64ch)] flex-col items-end ms-auto">
      <Show when={pictures().length > 0 || references().length > 0}>
        {/* PMT [261231]: 气泡上方的附件（图片与文件卡片）共用同一尺寸阶梯，按总附件数取框。 */}
        <div
          data-slot="user-message-attachments"
          data-attachments={pictures().length + references().length}
        >
          <For each={references()}>{(file) => <PromptReference file={file} />}</For>
          <For each={pictures()}>{(file) => <PromptPicture file={file} />}</For>
        </div>
      </Show>
      {/* An @skill mention is resolved on the server, which injects the full content before the prompt text. Without
          this row the load leaves no trace in the timeline and reads as if the mention did nothing. */}
      <Show when={skills().length > 0}>
        <div data-slot="user-message-skills">
          <Icon name="post-skill" size="small" />
          <span>
            {i18n.plural("ui.tool.loadedSkills", skills().length, {
              name: skills()
                .map((skill) => skill.name)
                .join(", "),
            })}
          </span>
        </div>
      </Show>
      <Show when={hasText()}>
        <div
          dir="auto"
          data-slot="user-message-text"
          class="inline-block max-w-full overflow-hidden whitespace-pre-wrap rounded-[14px] px-3 py-2 text-[length:var(--content-font-size,14px)] leading-[calc(var(--content-font-size,14px)+8px)] [overflow-wrap:anywhere] [unicode-bidi:plaintext]"
          style={{ color: "var(--answer-ink)", background: "var(--v2-user-bubble-bg)" }}
        >
          <div
            data-slot="user-message-fold"
            data-folded={folded() ? "" : undefined}
            style={{ "max-height": folded() ? `${INPUT_FOLD.show}lh` : undefined }}
          >
            <div ref={content}>
              <Show when={props.text.length > 0}>
                <Show
                  when={hasMarkdownSyntax(props.text)}
                  fallback={
                    <HighlightedText
                      text={props.text}
                      files={inlineFiles()}
                      agents={agents()}
                      skills={skills()}
                      onOpenFile={messageActions.actions?.openReference ? openMention : undefined}
                    />
                  }
                >
                  <Markdown text={props.text} cacheKey={`${props.cacheKey}:input`} class="answer-input-markdown" />
                </Show>
              </Show>
              <Show when={links().length > 0}>
                <div data-slot="user-message-files">
                  <For each={links()}>{(file) => <PromptFileLink file={file} />}</For>
                </div>
              </Show>
            </div>
          </div>
          <Show when={long()}>
            <button
              type="button"
              data-slot="user-message-fold-toggle"
              aria-expanded={expanded()}
              onClick={() => rows?.toggle(props.cacheKey, !expanded())}
            >
              <span>{i18n.t(expanded() ? "ui.message.showLess" : "ui.message.readMore")}</span>
              <Icon name="chevron-down" size="small" />
            </button>
          </Show>
        </div>
      </Show>
      <UserMessageActions
        sessionID={messageActions.sessionID}
        messageID={props.messageID}
        createdAt={props.createdAt}
        actions={messageActions.actions}
        text={props.text}
        fork={false}
      />
    </div>
  )
}

/** A path attachment the prompt carried: a file chip above the bubble that opens the file when clicked. */
function PromptReference(props: { file: SessionUserAttachmentReference }) {
  const i18n = useI18n()
  const messageActions = useContext(MessageActionsContext)

  // PMT [261231]: 气泡里的路径附件与输入框附件卡片同样式，图标、类型、文本大小竖排居中。
  // PMT [261231]: 悬停显示完整路径的 Tooltip，与输入框附件卡片一致。
  return (
    <Tooltip value={props.file.path} placement="top" contentClass="break-all">
      <button
        type="button"
        data-slot="user-message-attachment"
        data-type="file"
        onClick={() => messageActions.actions?.openReference?.(props.file)}
      >
        <span data-slot="user-message-attachment-file">
          <FileIcon node={{ path: props.file.path, type: "file" }} />
          <span data-slot="user-message-attachment-label">
            {typeLabel(props.file.name, props.file.mime, i18n.t("ui.common.file"))}
          </span>
          <Show when={props.file.size !== undefined}>
            <span data-slot="user-message-attachment-size">{formatBytes(props.file.size!)}</span>
          </Show>
        </span>
      </button>
    </Tooltip>
  )
}

/** One picture the prompt carried: a thumbnail above the bubble that opens full size when clicked. */
function PromptPicture(props: { file: PromptAttachment }) {
  const i18n = useI18n()
  const preview = createImagePreview()
  const image = useImageUrl(() => ({ uri: attachmentUri(props.file), mime: props.file.mime }))
  const name = () => props.file.name ?? i18n.t("ui.message.attachment.alt")

  return (
    <div
      data-slot="user-message-attachment"
      data-state={image.broken() ? "broken" : image.url() ? "ready" : "loading"}
      class="relative shrink-0 overflow-hidden border-[0.5px] border-v2-border-border-base"
      style={{ background: "var(--v2-background-bg-layer-02)" }}
    >
      <Show when={image.broken() ? undefined : image.url()}>
        {(src) => (
          <img
            // Wired as it mounts: the url arrives after this wrapper rendered, so scanning the wrapper would miss an
            // image the <Show> had not created yet and the thumbnail would never open.
            ref={preview}
            data-slot="user-message-attachment-image"
            src={src()}
            alt={name()}
            class="size-full cursor-zoom-in object-cover"
            onError={() => image.setBroken(true)}
          />
        )}
      </Show>
    </div>
  )
}

/** A file the prompt carried reads as a link in its text; clicking it opens the attachment. */
function PromptFileLink(props: { file: PromptAttachment }) {
  const i18n = useI18n()
  const messageActions = useContext(MessageActionsContext)
  const name = () => props.file.name || i18n.t("ui.message.attachment.alt")

  return (
    <button
      type="button"
      data-slot="user-message-file-link"
      title={props.file.description || name()}
      onClick={() => messageActions.actions?.openAttachment?.(props.file)}
    >
      <FileIcon node={{ path: name(), type: "file" }} />
      <span>{name()}</span>
    </button>
  )
}

/** The URI a prompt attachment's bytes live at: its source URI, a stored `media:` ref, or an inline data URL. */
function attachmentUri(file: PromptAttachment) {
  if (file.source.type === "uri") return file.source.uri

  if ("uri" in file) return file.uri

  return `data:${file.mime};base64,${file.data}`
}

function Payload(props: {
  node: TimelineNode
  payload: NodePayload
  messageID: string
  cacheKey: string
  view: TranscriptView
  live: boolean
  leadingThought?: boolean
  rowOpen?: boolean
  onToggleRow?: (next: boolean) => void
}): JSX.Element {
  switch (props.payload.kind) {
    case "input":
      return (
        <InputBubble
          text={props.payload.text}
          attachments={props.payload.files}
          references={props.payload.references}
          agents={props.payload.agents}
          skills={props.payload.skills}
          cacheKey={props.cacheKey}
          messageID={props.messageID}
          createdAt={props.payload.created}
        />
      )
    case "assistant":
      return (
        <div data-slot="text-part-body">
          <Markdown
            text={props.payload.text}
            cacheKey={props.cacheKey}
            streaming={props.payload.streaming}
            class="answer-markdown [overflow-wrap:anywhere]"
          />
          <ReplyFooter node={props.node} text={props.payload.text} />
        </div>
      )
    case "reasoning":
      return (
        <ReasoningRow
          text={props.payload.text}
          cacheKey={props.cacheKey}
          streaming={props.payload.streaming}
          live={props.live}
          preview={props.view !== "compact"}
          leadingThought={props.leadingThought}
          rowOpen={props.rowOpen}
          onToggleRow={props.onToggleRow}
        />
      )
    case "tool":
      return <ToolRow tool={props.payload.tool} rowOpen={props.rowOpen} onToggleRow={props.onToggleRow} />
    case "notice":
      return (
        <NoticeRow
          text={props.payload.text}
          detail={props.payload.detail}
          notice={props.payload.notice}
          memories={props.payload.memories}
          wake={props.payload.wake}
          cacheKey={props.cacheKey}
          rowOpen={props.rowOpen}
          onToggleRow={props.onToggleRow}
        />
      )
    case "context":
      return (
        <ContextRow
          cacheKey={props.cacheKey}
          messageID={props.messageID}
          sources={props.payload.sources}
          change={props.payload.change}
          rowOpen={props.rowOpen}
          onToggleRow={props.onToggleRow}
        />
      )
    case "error":
      return <ErrorRow text={props.payload.text} />
    case "retry":
      return <RetryRow attempt={props.payload.attempt} text={props.payload.text} />
  }
}

/** A final step failure reads as one quiet block: a short danger title over the provider's reason. */
function ErrorRow(props: { text: string }) {
  const i18n = useI18n()

  return (
    <div
      role="alert"
      data-slot="answer-error"
      class="flex min-w-0 items-start gap-[8px] rounded-[12px] border-[0.5px] border-v2-border-border-muted bg-v2-background-bg-layer-01 px-[12px] py-[8px] text-[length:var(--content-font-size,14px)] leading-[calc(var(--content-font-size,14px)+8px)]"
    >
      <span class="mt-[2px] shrink-0 text-v2-state-fg-danger">
        <Icon name="outline-hexagonal-warning" />
      </span>
      <div class="flex min-w-0 flex-1 flex-col gap-[2px]">
        <span class="font-medium text-v2-state-fg-danger">{i18n.t("ui.answer.error.title")}</span>
        <span class="min-w-0 break-words [overflow-wrap:anywhere]" style={{ color: "var(--answer-ink-secondary)" }}>
          {props.text}
        </span>
      </div>
    </div>
  )
}

/** A scheduled retry stays one line: the attempt it is on, shimmering while it waits, with the provider's reason behind a button. */
function RetryRow(props: { attempt: number; text: string }) {
  const i18n = useI18n()
  const [copied, setCopied] = createSignal(false)
  let copyTimer: number | undefined

  onCleanup(() => {
    if (copyTimer !== undefined) window.clearTimeout(copyTimer)
  })

  const copy = async () => {
    if (!(await writeClipboard(props.text))) return
    setCopied(true)

    if (copyTimer !== undefined) window.clearTimeout(copyTimer)
    copyTimer = window.setTimeout(() => setCopied(false), 1200)
  }

  return (
    <div
      role="status"
      data-slot="answer-retry"
      class="flex min-w-0 items-center gap-[6px] text-[length:var(--content-font-size,14px)] leading-[calc(var(--content-font-size,14px)+6px)]"
      style={{ color: "var(--answer-ink-secondary)" }}
    >
      <Spinner width={18} height={18} class="size-[18px] shrink-0" state="loading" />
      <span class="shrink-0 font-medium">
        <TextShimmer text={i18n.t("ui.answer.retry", { attempt: props.attempt })} active />
      </span>
      <Show when={props.text}>
        <button
          type="button"
          data-slot="answer-retry-view"
          class="flex h-[20px] w-fit shrink-0 items-center gap-1 rounded-full border-[0.5px] border-v2-border-border-base px-2 text-[11px] leading-[16px] hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-v2-border-border-focus"
          style={{ color: "var(--answer-ink-secondary)", background: "var(--v2-background-bg-base)" }}
          onClick={(event) => {
            const next = event.currentTarget.nextElementSibling

            if (next instanceof HTMLDialogElement) next.showModal()
          }}
        >
          {i18n.t("ui.answer.retry.view")}
        </button>
        <dialog
          data-slot="answer-retry-dialog"
          aria-label={i18n.t("ui.answer.retry.errorDetails")}
          class="max-h-[70vh] max-w-[min(680px,90vw)] rounded-[12px] border-[0.5px] border-v2-border-border-base p-4"
          style={{ color: "var(--answer-ink)" }}
          onClick={(event) => {
            if (event.target === event.currentTarget) event.currentTarget.close()
          }}
        >
          <div class="flex flex-col gap-2">
            <span class="text-[13px] leading-[20px]">{i18n.t("ui.answer.retry.errorDetails")}</span>
            <pre class="max-h-[50vh] overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-[20px] [overflow-wrap:anywhere]">
              {props.text}
            </pre>
            <form method="dialog" class="flex items-center justify-end gap-3">
              <button
                type="button"
                data-slot="answer-copy"
                class="text-[12px] leading-[20px] hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-v2-border-border-focus"
                style={{ color: "var(--answer-ink-secondary)" }}
                onClick={() => void copy()}
              >
                {copied() ? i18n.t("ui.answer.copied") : i18n.t("ui.answer.copy")}
              </button>
              <button
                type="submit"
                class="text-[12px] leading-[20px] hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-v2-border-border-focus"
                style={{ color: "var(--answer-ink-secondary)" }}
              >
                {i18n.t("ui.answer.inspect.close")}
              </button>
            </form>
          </div>
        </dialog>
      </Show>
    </div>
  )
}

/** An injected context keeps its body behind a disclosure; a plain notice stays one truncated line. */
function NoticeRow(props: {
  text: string
  detail?: string
  // PMT ISSUE [261228]: exploration guard notices get their own notice kind.
  notice?: "instructions-updated" | "system-reminder" | "background" | "memory" | "context" | "exploration-guard"
  memories?: readonly {
    readonly text?: string
    readonly tags?: readonly string[]
    readonly scope?: string
    readonly topic?: readonly string[]
    /** `removed` on a tombstone, which has no body to show. */
    readonly hash?: string
  }[]
  wake?: NonNullable<Extract<NodePayload, { kind: "notice" }>["wake"]>
  cacheKey: string
  rowOpen?: boolean
  onToggleRow?: (next: boolean) => void
}) {
  const i18n = useI18n()
  const expanded = () => props.rowOpen ?? false

  // A background wake that opened its own segment reads as an expandable completion block: the call
  // it reports sits far above (often folded), so the row carries the command and the output itself.
  if (props.wake)
    return <WakeNoticeRow wake={props.wake} text={props.text} rowOpen={props.rowOpen} onToggleRow={props.onToggleRow} />

  const title = () => {
    if (props.notice === "instructions-updated") return i18n.t("ui.answer.notice.instructionsUpdated")

    if (props.notice === "system-reminder") return i18n.t("ui.sessionTimeline.notice.systemReminder")

    if (props.notice === "background") return i18n.t("ui.answer.notice.background")

    if (props.notice === "memory") return memoryNoticeLabel(i18n, props.memories)

    if (props.notice === "context") return i18n.t("ui.answer.context.change")

    // PMT ISSUE [261228]: give guard notices a dedicated title instead of the generic system reminder.
    if (props.notice === "exploration-guard") return i18n.t("ui.answer.notice.explorationGuard")

    return props.text
  }

  // Memory injects through the record-stack mark, not the generic context arrow.
  const icon = (): IconName => (props.notice === "memory" ? "answer-memory" : "answer-context")

  // A settled memory row opens onto the memories themselves, in the same cards a save row uses.
  const settled = () => props.memories?.flatMap((memory) => memoryItem(memory) ?? []) ?? []

  if (props.notice === "memory" && settled().length > 0)
    return (
      <DisclosureRow
        title={title()}
        state="ok"
        expanded={expanded()}
        leading={<FlowIcon name={icon()} />}
        onToggle={() => props.onToggleRow?.(!expanded())}
      >
        <MemoryCard items={settled()} cacheKey={props.cacheKey} />
      </DisclosureRow>
    )

  // A settled memory with no card to show has nothing to expand onto: its body is the raw
  // `<memory>` block, which the markdown renderer drops as an HTML tag and would render as an empty
  // panel. Treat it like a plain row instead.
  if (!props.detail || (props.notice === "memory" && settled().length === 0))
    return (
      <div
        class="flex min-w-0 items-center gap-1.5 text-[length:var(--content-font-size,14px)] leading-[24px]"
        style={{ color: "var(--answer-ink-tertiary)" }}
      >
        <FlowIcon name={icon()} />
        <bdi dir="auto" class="min-w-0 truncate">
          {title()}
        </bdi>
      </div>
    )

  return (
    <DisclosureRow
      title={title()}
      state="ok"
      expanded={expanded()}
      leading={<FlowIcon name={icon()} />}
      onToggle={() => props.onToggleRow?.(!expanded())}
    >
      <Markdown
        text={props.detail}
        cacheKey={`${props.cacheKey}:detail`}
        class="answer-markdown ps-[30px] py-1 [overflow-wrap:anywhere]"
      />
    </DisclosureRow>
  )
}

// PMT ISSUE [261225]: 退出码状态点同时用于后台通知块和命令步骤行，成功绿点、失败红点。
function ExitCodeBadge(props: { slot: string; code: number; ok: boolean }) {
  const i18n = useI18n()

  return (
    <span
      data-slot={props.slot}
      // PMT ISSUE [261225]: 退出码改为胶囊样式，带浅底与全圆角。
      class="flex h-[20px] shrink-0 items-center gap-1.5 rounded-full bg-v2-background-bg-layer-03 px-2 font-mono text-[11px] leading-[16px]"
      style={{ color: "var(--answer-ink-tertiary)" }}
    >
      <span
        aria-hidden="true"
        class={`size-1.5 rounded-full ${props.ok ? "bg-v2-state-fg-success" : "bg-v2-state-fg-danger"}`}
      />
      {i18n.t("ui.answer.notice.exitCode", { code: props.code })}
    </span>
  )
}

/**
 * A background completion that opened its own segment: an expandable block naming the finished call,
 * opening onto the command and the captured output, so the report reads like the tool row that
 * started the job instead of one truncated line under the question it woke past.
 */
function WakeNoticeRow(props: {
  wake: NonNullable<Extract<NodePayload, { kind: "notice" }>["wake"]>
  text: string
  rowOpen?: boolean
  onToggleRow?: (next: boolean) => void
}) {
  const i18n = useI18n()
  const expanded = () => props.rowOpen ?? false

  const titleClass = () => {
    if (props.wake.outcome === "error") return "text-v2-state-fg-danger"

    if (props.wake.outcome === "cancelled")
      return "text-[var(--v2-yellow-900)] [[data-color-scheme=dark]_&]:text-v2-state-fg-warning"

    return ""
  }

  // The banner names what happened, not who: the reader is asking why this segment exists at all.
  const title = () => {
    // PMT ISSUE [261225]: the background shell's generated label replaces the generic banner title.
    if (props.wake.title) return props.wake.title

    if (props.wake.source === "shell") {
      if (props.wake.outcome === "error") return i18n.t("ui.answer.notice.wakeShellFailed")

      if (props.wake.outcome === "cancelled") return i18n.t("ui.answer.notice.wakeShellCancelled")

      return i18n.t("ui.answer.notice.wakeShell")
    }

    if (props.wake.outcome === "error") return i18n.t("ui.answer.notice.wakeSubagentFailed")

    if (props.wake.outcome === "cancelled") return i18n.t("ui.answer.notice.wakeSubagentCancelled")

    return i18n.t("ui.answer.notice.wakeSubagent")
  }

  return (
    <div
      data-slot="answer-wake"
      data-outcome={props.wake.outcome}
      class="w-full min-w-0 rounded-[16px] border-[0.5px] border-v2-border-border-base px-5 py-3"
      style={{ background: "var(--answer-surface)" }}
    >
      <DisclosureRow
        title={title()}
        titleClass={titleClass()}
        // PMT ISSUE [261225]: a labelled background shell hides the raw command after the step.
        summary={props.wake.title ? undefined : props.text}
        summaryDanger={props.wake.outcome === "error"}
        state={props.wake.outcome === "error" ? "error" : "ok"}
        expanded={expanded()}
        leading={<FlowIcon name={props.wake.source === "shell" ? "answer-console" : "answer-subagent"} />}
        onToggle={() => props.onToggleRow?.(!expanded())}
        // PMT ISSUE [261225]: 通知块右侧显示退出码与状态点，成功绿点、失败红点。
        trailing={
          props.wake.exitCode === undefined ? undefined : (
            <ExitCodeBadge
              slot="answer-wake-exit"
              code={props.wake.exitCode}
              ok={props.wake.outcome === "completed" && props.wake.exitCode === 0}
            />
          )
        }
      >
        <div
          data-slot="answer-wake-body"
          class="ms-[24px] mt-1 flex flex-col gap-2 border-t-[0.5px] border-v2-border-border-muted pt-2"
        >
          <Show when={props.wake.command}>
            {(command) => (
              <>
                <section class="flex flex-col gap-1">
                  <span class="font-mono text-[11px] leading-[20px]" style={{ color: "var(--answer-ink-tertiary)" }}>
                    {i18n.t("ui.answer.io.input")}
                  </span>
                  <pre
                    data-slot="answer-wake-command"
                    class="whitespace-pre-wrap break-words font-mono text-[11px] leading-[20px] [overflow-wrap:anywhere]"
                    style={{ color: "var(--answer-ink-secondary)" }}
                  >
                    {command()}
                  </pre>
                </section>
                <div class="h-[0.5px] w-full bg-v2-border-border-muted" />
              </>
            )}
          </Show>
          <section class="flex flex-col gap-1">
            <span class="font-mono text-[11px] leading-[20px]" style={{ color: "var(--answer-ink-tertiary)" }}>
              {i18n.t("ui.answer.io.output")}
            </span>
            <pre
              data-slot="answer-wake-output"
              class="max-h-[50vh] overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-[20px] [overflow-wrap:anywhere]"
              style={{
                color: props.wake.outcome === "error" ? "var(--v2-state-fg-danger)" : "var(--answer-ink-secondary)",
              }}
            >
              {props.wake.output}
            </pre>
          </section>
        </div>
      </DisclosureRow>
    </div>
  )
}

/** Sources of the context a Step injected ahead of the conversation, listed by name and size. */
function ContextRow(props: {
  cacheKey: string
  messageID: string
  sources: readonly ContextSource[]
  change: "inject" | "change"
  rowOpen?: boolean
  onToggleRow?: (next: boolean) => void
}) {
  const i18n = useI18n()
  const rows = useContext(RowDisclosureContext)
  const expanded = () => props.rowOpen ?? false

  // Name and mark come from the same descriptor, so a block is described in one place and an unknown one
  // falls back to a plain document instead of needing a branch here.
  const describe = (key: string) => {
    // SAFETY: the table is partial, so an unknown key reads as undefined.
    const block = CONTEXT_BLOCKS[key as keyof typeof CONTEXT_BLOCKS]

    return {
      label: block ? i18n.t(block.label) : untitledSource(key),
      icon: block?.icon ?? FALLBACK_CONTEXT_ICON,
    }
  }

  // A source that breaks down into files lists them directly; anything else is one entry of its own.
  const entries = () =>
    props.sources.flatMap((source) => {
      const block = describe(source.key)

      return source.items && source.items.length > 0
        ? source.items.map((item, index) => ({
            key: `${props.cacheKey}:context:${source.key}:${index}`,
            sourceKey: source.key,
            // SAFETY: a file entry always has a position; the shared entry type allows absence.
            itemIndex: index as number | undefined,
            title: item.name,
            icon: block.icon,
            chars: item.chars,
            text: item.text,
          }))
        : [
            {
              key: `${props.cacheKey}:context:${source.key}`,
              sourceKey: source.key,
              // SAFETY: a whole-source entry has no item position; the shared type models it as absent.
              itemIndex: undefined as number | undefined,
              title: block.label,
              icon: block.icon,
              chars: source.chars,
              text: source.text,
            },
          ]
    })

  return (
    <DisclosureRow
      title={i18n.t(props.change === "inject" ? "ui.answer.context.inject" : "ui.answer.context.change")}
      summary={
        expanded() ? undefined : props.sources.map((source) => describe(source.key).label).join(i18n.t("ui.answer.step.comma"))
      }
      state="ok"
      expanded={expanded()}
      leading={<FlowIcon name="answer-context" />}
      onToggle={() => props.onToggleRow?.(!expanded())}
    >
      <div data-slot="answer-context-sources" class="answer-tree flex flex-col gap-1 py-1">
        <For each={entries()}>
          {(entry) => {
            const open = () => rows?.open(entry.key) ?? false
            const chars = () => i18n.t("ui.answer.context.chars", { count: String(entry.chars) })

            return (
              <Show
                when={entry.text}
                fallback={
                  <div
                    class="flex min-w-0 items-center gap-1.5 text-[length:var(--content-font-size,14px)] leading-[calc(var(--content-font-size,14px)+6px)]"
                    style={{ color: "var(--answer-ink-secondary)" }}
                  >
                    <FlowIcon name={entry.icon} />
                    <bdi dir="auto" class="min-w-0 truncate">
                      {entry.title}
                    </bdi>
                    <span class="ms-auto shrink-0 tabular-nums" style={{ color: "var(--answer-ink-tertiary)" }}>
                      {chars()}
                    </span>
                  </div>
                }
              >
                {(text) => (
                  <DisclosureRow
                    title={entry.title}
                    summary={chars()}
                    state="ok"
                    expanded={open()}
                    leading={<FlowIcon name={entry.icon} />}
                    onToggle={() => rows?.toggle(entry.key, !open())}
                  >
                    <Show
                      when={hasMarkdownSyntax(text())}
                      fallback={
                        <pre class="ps-[30px] py-1 whitespace-pre-wrap break-words font-mono text-[11px] leading-[1.6] [overflow-wrap:anywhere]">
                          {text()}
                        </pre>
                      }
                    >
                      <Markdown
                        text={text()}
                        cacheKey={`${entry.key}:text`}
                        class="answer-markdown ps-[30px] py-1 [overflow-wrap:anywhere]"
                      />
                    </Show>
                  </DisclosureRow>
                )}
              </Show>
            )
          }}
        </For>
      </div>
    </DisclosureRow>
  )
}

/** How one injected context block presents itself: the name it is listed under and the mark beside it. */
type ContextBlock = {
  label: UiI18nOrdinaryKey
  icon: IconName
}

const CONTEXT_BLOCKS = {
  system: { label: "ui.answer.context.system", icon: "answer-context-system" },
  "core/project": { label: "ui.answer.context.project", icon: "answer-context-project" },
  session: { label: "ui.answer.context.session", icon: "answer-context-session" },
  memory: { label: "ui.answer.context.memory", icon: "answer-memory" },
  // The save-rules block reports under its own key, which is not the retrieval block above.
  "memory/protocol": { label: "ui.answer.context.memoryProtocol", icon: "answer-context-memory-rules" },
  "core/language": { label: "ui.answer.context.language", icon: "answer-context-language" },
  "core/date": { label: "ui.answer.context.date", icon: "answer-context-date" },
  "core/environment": { label: "ui.answer.context.environment", icon: "answer-context-environment" },
  "core/instructions": { label: "ui.answer.context.instructions", icon: "answer-context-instructions" },
  "core/mcp-guidance": { label: "ui.answer.context.mcp", icon: "answer-context-mcp" },
  "core/skill-guidance": { label: "ui.answer.context.skills", icon: "answer-context-skills" },
  "core/codemode": { label: "ui.answer.context.codemode", icon: "answer-context-code" },
  "core/reference-guidance": { label: "ui.answer.context.references", icon: "answer-context-references" },
  "core/model-identity": { label: "ui.answer.context.modelIdentity", icon: "answer-context-model" },
  "core/tool-guidance": { label: "ui.answer.context.toolGuidance", icon: "answer-context-tools" },
  "core/tool-economy": { label: "ui.answer.context.toolEconomy", icon: "answer-context-tool-economy" },
} satisfies Record<string, ContextBlock>

/** A block contributed by something this build does not know about still gets a mark, not a hole. */
const FALLBACK_CONTEXT_ICON: IconName = "file-document"

/** Plugin blocks carry their own name after the `api/` prefix; anything else lists under its key. */
function untitledSource(key: string) {
  return key.startsWith("api/") ? key.slice(4) : key
}

function FlowIcon(props: { name: IconName }) {
  return (
    <span class="flex h-[24px] shrink-0 items-center [&_svg]:size-[18px]">
      <Icon aria-hidden="true" name={props.name} size="small" />
    </span>
  )
}

/**
 * One icon slot for an expandable row: the activity icon sits in place and the chevron replaces it on
 * hover or keyboard focus, the way DSH stacks iconIdle and chevronHover.
 */
function LeadingSlot(props: { icon: JSX.Element; open: boolean; expandable?: boolean; scope: "row" | "heading" }) {
  if (props.expandable === false)
    return (
      <span class="flex h-6 w-[18px] shrink-0 items-center justify-start">
        {props.icon}
      </span>
    )

  // Static class strings so the Tailwind scanner keeps the two named group variants.
  const idle =
    props.scope === "row"
      ? "flex items-center justify-center transition-opacity group-hover/row:opacity-0 group-focus-visible/row:opacity-0"
      : "flex items-center justify-center transition-opacity group-hover/heading:opacity-0 group-focus-visible/heading:opacity-0"

  const chevron = () =>
    props.scope === "row"
      ? `absolute opacity-0 transition-[opacity,transform] group-hover/row:opacity-100 group-focus-visible/row:opacity-100 motion-reduce:transition-none ${props.open ? "" : "-rotate-90"}`
      : `absolute opacity-0 transition-[opacity,transform] group-hover/heading:opacity-100 group-focus-visible/heading:opacity-100 motion-reduce:transition-none ${props.open ? "" : "-rotate-90"}`

  return (
    <span class="relative grid h-6 w-[18px] shrink-0 items-center justify-items-start [&_svg]:size-[18px]">
      <span data-slot="leading-idle" class={`${idle} col-start-1 row-start-1`}>
        {props.icon}
      </span>
      <Icon
        data-leading="chevron"
        aria-hidden="true"
        name="chevron-down"
        size="small"
        class={`col-start-1 row-start-1 ${chevron()}`}
      />
    </span>
  )
}

/** L2: one disclosure row. The chevron only appears on hover, as in DSH. */
function DisclosureRow(props: {
  title: string
  titleClass?: string
  titleLive?: boolean
  summary?: string
  summaryDanger?: boolean
  state: "ok" | "error" | "running"
  expanded: boolean
  leading: JSX.Element
  // PMT ISSUE [261225]: 某些通知行在标题行右侧展示附加状态（如退出码）。
  trailing?: JSX.Element
  onToggle: () => void
  children: JSX.Element
}) {
  const i18n = useI18n()
  const id = createUniqueId()

  return (
    <div class="min-w-0" data-slot="answer-disclosure" data-state={props.state}>
      <div
        role="button"
        tabindex={0}
        data-disclosure-row=""
        aria-expanded={props.expanded}
        aria-controls={id}
        class="group/row flex min-w-0 cursor-pointer items-center gap-[6px] text-[length:var(--content-font-size,14px)] leading-[24px] hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-v2-border-border-focus"
        style={{ color: "var(--answer-ink-secondary)" }}
        onClick={props.onToggle}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return
          event.preventDefault()
          props.onToggle()
        }}
      >
        <LeadingSlot icon={props.leading} open={props.expanded} scope="row" />
        <span class="flex h-[24px] min-w-0 items-center overflow-hidden">
          <bdi
            dir="auto"
            data-slot="answer-row-title"
            data-live={props.titleLive ? "" : undefined}
            class={`min-w-0 shrink truncate ${props.titleClass ?? ""}`}
          >
            <Show when={props.titleLive !== undefined} fallback={props.title}>
              <TextShimmer text={props.title} active={props.titleLive} />
            </Show>
          </bdi>
          <Show when={props.summary}>
            {(value) => (
              <span
                data-slot="answer-row-summary"
                class={`min-w-0 flex-1 truncate ${props.summaryDanger ? "text-v2-state-fg-danger" : ""}`}
              >
                {i18n.t("ui.answer.separator")}
                {value()}
              </span>
            )}
          </Show>
        </span>
        <Show when={props.trailing}>
          {/* PMT ISSUE [261225]: 标题行右侧的附加状态贴右显示，不挤压标题。 */}
          {/* PMT ISSUE [261225]: 退出码胶囊向左边微移一点，不贴行尾。 */}
          <span class="ms-auto flex shrink-0 -translate-x-2 items-center">{props.trailing}</span>
        </Show>
        <Show when={props.state === "error"}>
          <span class="sr-only">{i18n.t("ui.messagePart.diagnostic.error")}</span>
        </Show>
      </div>
      <Show when={props.expanded}>
        <div id={id}>{props.children}</div>
      </Show>
    </div>
  )
}

function ReasoningRow(props: {
  text: string
  cacheKey: string
  streaming?: boolean
  live: boolean
  preview?: boolean
  leadingThought?: boolean
  rowOpen?: boolean
  onToggleRow?: (next: boolean) => void
}) {
  const i18n = useI18n()
  // Only this reasoning part, inside a running turn, is live; a finished step stops spinning at once.
  const streaming = () => props.live === true && props.streaming === true
  // Thinking never opens itself, not even while it streams; only the reader opens it, and once open it stays open.
  const expanded = () => props.rowOpen ?? false

  const preview = () =>
    props.preview === false || props.leadingThought ? undefined : reasoningPreview(props.text, streaming())

  // An expanded thought caps at ten lines and scrolls in place, so a long one cannot stretch the turn. A finished
  // thought opens at its first line; while it streams the box keeps its newest paragraph in view and yields as soon
  // as the reader scrolls away from the bottom, the same intent rule a step panel uses.
  let reasoningBody: HTMLDivElement | undefined
  let reasoningObserver: ResizeObserver | undefined
  let reasoningFrame: number | undefined
  const [reasoningFollowing, setReasoningFollowing] = createSignal(streaming())
  const [reasoningEdges, setReasoningEdges] = createSignal({ up: false, down: false })

  const reportReasoningEdges = () => {
    const element = reasoningBody

    if (!element) return
    const floor = Math.max(0, element.scrollHeight - element.clientHeight)

    setReasoningEdges({ up: element.scrollTop > 1, down: element.scrollTop < floor - 1 })
  }

  const stickReasoning = () => {
    const element = reasoningBody

    if (!element || !reasoningFollowing()) return
    element.scrollTop = element.scrollHeight
  }

  const bindReasoning = (element: HTMLDivElement) => {
    reasoningBody = element
    reasoningObserver?.disconnect()

    if (reasoningFrame !== undefined) cancelAnimationFrame(reasoningFrame)
    reasoningFrame = undefined

    if (typeof ResizeObserver === "undefined") return
    reasoningObserver = new ResizeObserver(() => {
      // Same reasoning as the step body: defer so the callback does not re-lay-out what it just measured.
      if (reasoningFrame !== undefined) return
      reasoningFrame = requestAnimationFrame(() => {
        reasoningFrame = undefined

        if (reasoningBody !== element) return
        stickReasoning()
        reportReasoningEdges()
      })
    })
    reasoningObserver.observe(element)
    // The ref runs before Solid inserts the children, so the Markdown root is not there yet. Observe it once it is:
    // the scrollport keeps its capped size as text grows, so only the child reports the growth.
    queueMicrotask(() => {
      if (reasoningBody !== element) return
      const child = element.firstElementChild

      if (child) reasoningObserver?.observe(child)
    })
    reportReasoningEdges()
  }

  const onReasoningScroll = () => {
    const element = reasoningBody

    if (!element) return
    const floor = Math.max(0, element.scrollHeight - element.clientHeight)

    setReasoningFollowing(element.scrollTop >= floor - 1)
    reportReasoningEdges()
  }

  // The body lives inside DisclosureRow's `<Show>`, so folding it removes the DOM without unmounting this
  // component; release the observer and pending frame here instead of waiting for `onCleanup`.
  const detachReasoning = () => {
    if (reasoningFrame !== undefined) cancelAnimationFrame(reasoningFrame)
    reasoningFrame = undefined
    reasoningObserver?.disconnect()
    reasoningObserver = undefined
    reasoningBody = undefined
  }

  createEffect(() => {
    if (!expanded()) detachReasoning()
  })

  onCleanup(detachReasoning)

  return (
    <DisclosureRow
      title={
        props.leadingThought
          ? i18n.t(props.live ? "ui.answer.step.firstRequest" : "ui.answer.step.done.firstRequest")
          : i18n.t("ui.answer.thinking")
      }
      titleLive={props.leadingThought ? props.live : undefined}
      summary={expanded() ? undefined : preview()}
      state={streaming() ? "running" : "ok"}
      expanded={expanded()}
      leading={
        <Show when={streaming()} fallback={<FlowIcon name="answer-thinking" />}>
          <span
            data-slot="answer-reasoning-spinner"
            class="grid size-[18px] shrink-0 place-items-center overflow-hidden [&_svg]:size-[18px]"
          >
            <Spinner width={18} height={18} class="size-[18px]" />
          </span>
        </Show>
      }
      onToggle={() => props.onToggleRow?.(!expanded())}
    >
      <div
        data-slot="answer-reasoning-body"
        data-can-scroll-up={reasoningEdges().up ? "" : undefined}
        data-can-scroll-down={reasoningEdges().down ? "" : undefined}
        ref={bindReasoning}
        onScroll={onReasoningScroll}
      >
        <Markdown
          text={props.text}
          cacheKey={`${props.cacheKey}:reasoning`}
          streaming={streaming()}
          class="answer-markdown ps-[30px] py-1 [overflow-wrap:anywhere]"
        />
      </div>
    </DisclosureRow>
  )
}

/** Tools whose result is a file change, so their body reads as a diff instead of raw input and output. */
const EDIT_DIFF_TOOLS = new Set(["edit", "patch", "apply_patch"])

const decodeEditInput = Schema.decodeUnknownOption(
  Schema.Struct({
    oldString: Schema.String,
    newString: Schema.String,
    path: Schema.optionalKey(Schema.String),
    filePath: Schema.optionalKey(Schema.String),
  }),
)

/**
 * The diffs a tool body shows. The recorded patch is the real file diff, with context and correct line numbers;
 * an edit that has not recorded one yet still diffs the text it was given, so a running edit reads the same way.
 */
function toolDiffs(tool: Extract<NodePayload, { kind: "tool" }>["tool"]) {
  if (!EDIT_DIFF_TOOLS.has(toolLabel(tool.name))) return []

  const metadata = "metadata" in tool.state ? tool.state.metadata : undefined
  const recorded = Array.isArray(metadata?.files) ? metadata.files.filter(changedFileDiff) : []

  if (recorded.length > 0) return recorded.map((diff) => ({ file: diff.file, fileDiff: resolveFileDiff(diff) }))

  const input = toolInput(tool)

  if (Predicate.isString(input)) return []

  const edit = Option.getOrUndefined(decodeEditInput(input))

  if (!edit) return []

  const file = edit.path ?? edit.filePath ?? ""

  return [{ file, fileDiff: resolveFileDiff({ file, before: edit.oldString, after: edit.newString }) }]
}

function ToolRow(props: {
  tool: Extract<NodePayload, { kind: "tool" }>["tool"]
  rowOpen?: boolean
  onToggleRow?: (next: boolean) => void
}) {
  const i18n = useI18n()
  const failed = () => props.tool.state.status === "error"
  const running = () => props.tool.state.status === "running" || props.tool.state.status === "streaming"
  // Kept outside the component so a streamed rebuild does not close the row the reader opened.
  const expanded = () => props.rowOpen ?? false
  const [copied, setCopied] = createSignal(false)
  let copyTimer: number | undefined

  // The tool declares its own mark; parts recorded before that field resolve by name, and only an unknown one falls back.
  const icon = (): IconName => {
    const declared = toolMark(props.tool)

    return isIconName(declared) ? declared : "tool-default"
  }

  // A tool with its own phrase uses it; the rest fall back to the category, then to naming themselves.
  const title = () => {
    // PMT ISSUE [261225]: a command's generated description replaces the whole command step title.
    const described = toolCommandDescription(props.tool)

    if (described) return described

    const own = toolTitle(i18n, props.tool, !running())

    if (own) return own

    const key = actionKey(props.tool.name)

    if (key !== "call") return i18n.t(TOOL_ACTIONS[key])

    return i18n.t("ui.answer.tool.callNamed", { tool: toolLabel(props.tool.name) })
  }

  onCleanup(() => {
    if (copyTimer !== undefined) window.clearTimeout(copyTimer)
  })

  const copy = async (text: string) => {
    if (!(await writeClipboard(text))) return
    setCopied(true)

    if (copyTimer !== undefined) window.clearTimeout(copyTimer)
    copyTimer = window.setTimeout(() => setCopied(false), 1200)
  }

  // PMT [261231]: 大输入每次访问都 JSON.stringify，改为 memo 缓存，避免多次访问重复序列化。
  const input = createMemo(() => {
    const value = toolInput(props.tool)

    return Predicate.isString(value) ? value : JSON.stringify(value, null, 2)
  })

  // PMT [261231]: 记忆保存失败等内置文案以 i18n key 存在状态里，展示前翻译成当前语言。
  const errorText = () => {
    const message = toolError(props.tool)

    return message === MEMORY_SAVE_ERROR_KEY ? i18n.t(message as UiI18nOrdinaryKey) : message
  }

  const output = createMemo(() => toolOutput(props.tool) ?? errorText() ?? "")

  const outputLines = createMemo(() => {
    const text = output()

    if (!text) return []

    const lines = text.split("\n")

    // A trailing newline closes the last line rather than opening an empty numbered one.
    if (lines.length > 1 && lines.at(-1) === "") lines.pop()

    return lines
  })

  const outputNumberWidth = () => `${String(Math.max(outputLines().length, 1)).length}ch`

  const diffs = createMemo(() => toolDiffs(props.tool))
  const images = createMemo(() => toolImages(props.tool))
  // A memory call opens onto the entries themselves; every other tool keeps the raw input/output card.
  const memories = createMemo(() => memoryItems(props.tool))
  const memoryRow = () => toolActivity(props.tool) === "memory"

  const summary = () => {
    if (failed()) return errorText() ?? undefined

    // PMT ISSUE [261225]: a described command row hides the raw command after the step; the title already says it.
    if (toolCommandDescription(props.tool)) return undefined

    // A save's row is what it wrote: the text belongs beside the state, not only in the expanded body. Once the
    // card is open it carries the body itself, so the row drops the summary instead of saying it twice.
    if (toolActivity(props.tool) === "memory") {
      if (expanded()) return undefined

      const input = toolInput(props.tool)

      if (!Predicate.isString(input) && Predicate.isString(input.text)) return input.text
    }

    return toolDescription(props.tool)
  }

  // PMT ISSUE [261225]: 命令步骤行在标题右侧显示退出码状态点，成功绿点、失败红点。
  const exitBadge = () => {
    const code = toolExitCode(props.tool)

    return code === undefined ? undefined : (
      // PMT ISSUE [261225]: 命令步骤行没有通知卡片的 px-5 内边距，补 20px 尾距才能与通知块的退出码胶囊右对齐。
      <span class="me-5 flex items-center">
        <ExitCodeBadge slot="answer-tool-exit" code={code} ok={!failed() && code === 0} />
      </span>
    )
  }

  return (
    <DisclosureRow
      title={title()}
      summary={summary()}
      summaryDanger={failed()}
      state={failed() ? "error" : running() ? "running" : "ok"}
      expanded={expanded()}
      trailing={exitBadge()}
      leading={
        <Show when={running()} fallback={<FlowIcon name={icon()} />}>
          <span
            data-slot="answer-tool-spinner"
            class="grid size-[18px] shrink-0 place-items-center overflow-hidden [&_svg]:size-[18px]"
          >
            <Spinner
              width={18}
              height={18}
              class="size-[18px]"
              state={props.tool.state.status === "streaming" ? "loading" : "working"}
            />
          </span>
        </Show>
      }
      onToggle={() => props.onToggleRow?.(!expanded())}
    >
      <Show when={images().length > 0}>
        <div data-slot="answer-tool-images" class="mt-1 ms-[30px] flex min-w-0 flex-col gap-2">
          <For each={images()}>{(image) => <ToolImage image={image} fallbackPath={toolImagePath(props.tool)} />}</For>
        </div>
      </Show>
      <Show when={!failed() && diffs().length > 0}>
        <div
          data-slot="answer-diff"
          class="mt-1 ms-[30px] flex min-w-0 flex-col gap-2 overflow-hidden rounded-[12px] border-[0.5px] border-v2-border-border-muted"
          style={{
            "--diffs-code-font-size": "11px",
            "--diffs-code-line-height": "19px",
          }}
        >
          <For each={diffs()}>
            {(entry) => (
              <div data-slot="answer-diff-file" class="flex min-w-0 flex-col">
                <Show when={diffs().length > 1}>
                  <span
                    class="truncate px-3 pt-[6px] font-mono text-[11px] leading-[20px]"
                    style={{ color: "var(--answer-ink-tertiary)" }}
                  >
                    {entry.file}
                  </span>
                </Show>
                <File
                  mode="diff"
                  fileDiff={entry.fileDiff}
                  virtualize={false}
                  diffIndicators="classic"
                  overflow="scroll"
                  hunkSeparators={entry.fileDiff.isPartial ? "simple" : "line-info-basic"}
                />
              </div>
            )}
          </For>
        </div>
      </Show>
      <Show when={!failed() && memoryRow()}>
        <MemoryCard items={memories()} cacheKey={props.tool.id} />
      </Show>
      <Show when={failed() || (diffs().length === 0 && images().length === 0 && !memoryRow())}>
        <div
          data-slot="answer-io-card"
          class="mt-1 ms-[30px] flex flex-col gap-2 rounded-[12px] px-[22px] pt-[10px] pb-[12px]"
          style={{ background: "var(--answer-surface)" }}
        >
          <section class="flex flex-col gap-1">
            <div class="flex min-w-0 items-center gap-2">
              <span class="font-mono text-[11px] leading-[20px]" style={{ color: "var(--answer-ink-tertiary)" }}>
                {i18n.t("ui.answer.io.input")}
              </span>
              <span
                data-slot="answer-io-size"
                class="shrink-0 font-mono text-[11px] leading-[20px] tabular-nums"
                style={{ color: "var(--answer-ink-tertiary)" }}
              >
                {toolPayloadSize(input())}
              </span>
            </div>
            <pre
              class="whitespace-pre-wrap break-words font-mono text-[11px] leading-[20px] [overflow-wrap:anywhere]"
              style={{ color: "var(--answer-ink-secondary)" }}
            >
              {input()}
            </pre>
          </section>
          <div class="h-[0.5px] w-full bg-v2-border-border-muted" />
          <section data-slot="answer-io-output" class="flex flex-col gap-1" data-error={failed() ? "" : undefined}>
            <div data-slot="answer-io-output-head" class="flex min-w-0 items-center justify-between gap-2">
              <span class="flex min-w-0 items-center gap-2">
                <span class="font-mono text-[11px] leading-[20px]" style={{ color: "var(--answer-ink-tertiary)" }}>
                  {i18n.t("ui.answer.io.output")}
                </span>
                <span
                  data-slot="answer-io-size"
                  class="shrink-0 font-mono text-[11px] leading-[20px] tabular-nums"
                  style={{ color: "var(--answer-ink-tertiary)" }}
                >
                  {toolPayloadSize(output())}
                </span>
              </span>
              <button
                type="button"
                data-slot="answer-copy"
                class="shrink-0 text-[11px] leading-[20px] hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-v2-border-border-focus"
                style={{ color: "var(--answer-ink-secondary)" }}
                onClick={() => void copy(output())}
              >
                {copied() ? i18n.t("ui.answer.copied") : i18n.t("ui.answer.copy")}
              </button>
            </div>
            <div
              data-slot="answer-io-output-text"
              class="flex flex-col font-mono text-[11px] leading-[20px]"
              style={{
                color: failed() ? "var(--v2-state-fg-danger)" : "var(--answer-ink-secondary)",
                "--answer-io-number-width": outputNumberWidth(),
              }}
            >
              <Index each={outputLines()}>
                {(line, index) => (
                  <div
                    data-slot="answer-io-output-line"
                    class="grid min-h-[20px] grid-cols-[var(--answer-io-number-width)_1fr] gap-x-2"
                  >
                    <span
                      data-slot="answer-io-output-number"
                      aria-hidden="true"
                      class="select-none text-right tabular-nums"
                      style={{ color: "var(--answer-ink-tertiary)" }}
                    >
                      {index + 1}
                    </span>
                    <span class="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{line()}</span>
                  </div>
                )}
              </Index>
            </div>
          </section>
          <button
            type="button"
            data-slot="answer-inspect"
            class="mt-1 flex h-[22px] w-fit items-center gap-1 rounded-full border-[0.5px] border-v2-border-border-base px-2 text-[11px] leading-[16px] hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-v2-border-border-focus"
            style={{ color: "var(--answer-ink-secondary)", background: "var(--v2-background-bg-base)" }}
            onClick={(event) => {
              const next = event.currentTarget.nextElementSibling

              if (next instanceof HTMLDialogElement) next.showModal()
            }}
          >
            <Icon aria-hidden="true" name="answer-search" width={12} height={12} />
            {i18n.t("ui.answer.inspect")}
          </button>
          <dialog
            data-slot="answer-inspect-dialog"
            class="max-h-[70vh] max-w-[min(680px,90vw)] rounded-[12px] border-[0.5px] border-v2-border-border-base p-4"
            style={{ color: "var(--answer-ink)" }}
            onClick={(event) => {
              if (event.target === event.currentTarget) event.currentTarget.close()
            }}
          >
            <div class="flex flex-col gap-2">
              <span class="text-[13px] leading-[20px]">{i18n.t(TOOL_ACTIONS[actionKey(props.tool.name)])}</span>
              <pre class="max-h-[50vh] overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-[20px] [overflow-wrap:anywhere]">
                {input()}
                {"\n\n"}
                {output()}
              </pre>
              <form method="dialog" class="flex items-center justify-end gap-3">
                <button
                  type="button"
                  data-slot="answer-copy"
                  class="text-[12px] leading-[20px] hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-v2-border-border-focus"
                  style={{ color: "var(--answer-ink-secondary)" }}
                  onClick={() => void copy(`${input()}\n\n${output()}`)}
                >
                  {copied() ? i18n.t("ui.answer.copied") : i18n.t("ui.answer.copy")}
                </button>
                <button
                  type="submit"
                  class="text-[12px] leading-[20px]"
                  style={{ color: "var(--answer-ink-secondary)" }}
                >
                  {i18n.t("ui.answer.inspect.close")}
                </button>
              </form>
            </div>
          </dialog>
        </div>
      </Show>
    </DisclosureRow>
  )
}

/**
 * One image a tool returned, shown under its open row. Only the open row mounts it, so collapsed history loads no
 * pixels.
 */
function ToolImage(props: { image: ReturnType<typeof toolImages>[number]; fallbackPath?: string }) {
  const i18n = useI18n()
  const preview = createImagePreview()
  const image = useImageUrl(() => ({ uri: props.image.uri, mime: props.image.mime, fallbackPath: props.fallbackPath }))

  const name = () => props.image.name ?? i18n.t("ui.message.attachment.alt")
  const kind = () => i18n.t("ui.fileMedia.kind.image")

  return (
    <div
      data-slot="answer-tool-image"
      class="w-fit max-w-full overflow-hidden rounded-[12px] border-[0.5px] border-v2-border-border-muted"
      style={{ background: "var(--answer-surface)" }}
    >
      <Show
        when={image.broken() ? undefined : image.url()}
        fallback={
          <div
            data-slot="answer-tool-image-state"
            class="flex h-[180px] w-[320px] items-center justify-center text-[11px] leading-[20px]"
            style={{ color: "var(--answer-ink-tertiary)" }}
          >
            {image.broken()
              ? i18n.t("ui.fileMedia.state.unavailable", { kind: kind() })
              : i18n.t("ui.fileMedia.state.loading", { kind: kind() })}
          </div>
        }
      >
        {(src) => (
          <img
            // Wired as it mounts: the url arrives after this row rendered, so scanning the row would miss an image the
            // <Show> had not created yet and the screenshot would never open.
            ref={preview}
            data-slot="answer-tool-image-thumb"
            src={src()}
            alt={name()}
            class="block max-h-[360px] w-auto max-w-full cursor-zoom-in object-contain"
            onError={() => image.setBroken(true)}
          />
        )}
      </Show>
    </div>
  )
}

/**
 * Resolves an image source to something an `<img>` can show. A server-local path is read through the markdown image
 * loader; data, http(s) and blob sources are already renderable. Content the client stripped of its stored payload
 * falls back to the file the caller names. `media:` refs read their bytes from the server.
 */
function useImageUrl(source: () => { uri: string; mime: string; fallbackPath?: string }) {
  const markdown = useMarkdown()
  const data = useContext(DataContext)
  const [url, setUrl] = createSignal<string>()
  const [broken, setBroken] = createSignal(false)
  let objectUrl: string | undefined

  createEffect(() => {
    const current = source()
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    setBroken(false)

    // With `experimental.media_blob`, a stored image arrives as a `media:<hash>` ref whose bytes live on the server,
    // not at a local path or in a data URL.
    const mediaUri = mediaHashFromUri(current.uri)
    const cachedMedia = mediaUri ? data?.peekMedia?.(current.uri, current.mime) : undefined

    if (objectUrl) {
      // PMT [261231]: 缓存 URL 可能正是之前创建的 object URL，不能吊销正在复用的地址。
      if (cachedMedia !== objectUrl) URL.revokeObjectURL(objectUrl)
      objectUrl = undefined
    }

    if (mediaUri) {
      const cached = cachedMedia

      if (cached) {
        setUrl(cached)

        return
      }

      if (!data?.readMedia) {
        setBroken(true)

        return
      }

      setUrl(undefined)
      void data.readMedia(current.uri, current.mime, controller.signal).then(
        (loaded) => {
          if (controller.signal.aborted) return

          if (loaded) setUrl(loaded)
          else setBroken(true)
        },
        () => {
          if (!controller.signal.aborted) setBroken(true)
        },
      )

      return
    }

    // The client drops stored image payloads from message content, leaving only `data:<mime>;base64,` behind. The
    // tool's own input still names the file it read, so draw that file instead of the emptied URL.
    const stripped = /^data:[^,]*;base64,$/i.test(current.uri)
    const resolved = stripped ? current.fallbackPath : current.uri

    if (!resolved) {
      setBroken(true)

      return
    }

    // A read result points at its file with a `file:` URL, which the host's local image loader refuses as a scheme.
    const path = localImagePath(resolved)

    if (!path || !markdown?.readImage) {
      if (/^(data|blob|https?):/i.test(resolved)) {
        setUrl(resolved)

        return
      }

      setBroken(true)

      return
    }

    setUrl(undefined)
    void markdown
      .readImage(path, controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return

        if (!blob) {
          setBroken(true)

          return
        }

        objectUrl = URL.createObjectURL(blob)
        setUrl(objectUrl)
      })
      .catch(() => {
        if (!controller.signal.aborted) setBroken(true)
      })
  })

  onCleanup(() => {
    if (objectUrl) URL.revokeObjectURL(objectUrl)
  })

  return { url, broken, setBroken }
}

/** UTF-8 payload size of a tool input or output, shown beside its panel label. */
function toolPayloadSize(text: string) {
  const bytes = new TextEncoder().encode(text).length

  if (bytes < 1024) return `${bytes} B`

  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`

  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** The one-line summary a reasoning row previews beside its title. */
function reasoningPreview(text: string, streaming: boolean) {
  const blocks = text.split(/\n\s*\n/).filter((block) => block.trim())

  if (streaming)
    return blocks
      .at(-1)
      ?.split("\n")
      .find((line) => line.trim())
      ?.replace(/^#+\s*/, "")
      .trim()

  return blocks[0]
    ?.split("\n")
    .find((line) => line.trim())
    ?.replace(/^#+\s*/, "")
    .trim()
}
