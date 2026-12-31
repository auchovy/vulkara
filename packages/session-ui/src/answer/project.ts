import type {
  JsonValue,
  PromptAttachment,
  PromptMention,
  SessionMessageInfo,
  SessionMessageUser,
} from "@vulkara/client/promise"
import { parseStepTitle } from "@vulkara/util/step-title"
import { Option, Schema } from "effect"
import type { SessionUserAttachmentReference } from "../actions"
import { changedFileDiff } from "../components/apply-patch-file"
import {
  currentToolMetadata,
  executeToolCalls,
  MEMORY_SAVE_CALL,
  type ExecuteToolCall,
} from "../message/current-tool-state"
import { isInterruptedError } from "../timeline/turn-phase-machine"
import {
  toolActivity,
  toolCommandPending,
  toolDescription,
  toolLabel,
  toolMark,
  toolSummary,
  type ToolPart,
} from "./tool"
import type {
  ActivityCount,
  ChangedFile,
  GroupItem,
  GroupTree,
  NodePayload,
  ProcessActivity,
  Snapshot,
  TimelineChild,
  TimelineEntry,
  TimelineGroup,
  TimelineNode,
  TimelineTurn,
  ToolContent,
} from "./types"

type TurnDraft = {
  readonly turn: number
  readonly nodes: TimelineNode[]
  startedAt?: number
  completedAt?: number
  failure?: "stopped" | "failed"
  streaming?: boolean
  /** Whether the turn's last settled word was the server's idle marker; work arriving after one reopens it. */
  idle?: boolean
  /** Kept so a later step can replace the failure or retry notice of the step it continues. */
  errorNode?: TimelineNode
  retryNode?: TimelineNode
}

const decodeNotice = Schema.decodeUnknownOption(
  Schema.Struct({
    text: Schema.optionalKey(Schema.String),
    description: Schema.optionalKey(Schema.String),
  }),
)

const decodeString = Schema.decodeUnknownOption(Schema.String)

/** One row of the settled `memories` list; older rows carried only `id`/`hash`/`topic`. */
const settledMemory = Schema.Struct({
  text: Schema.optionalKey(Schema.String),
  tags: Schema.optionalKey(Schema.Array(Schema.String)),
  scope: Schema.optionalKey(Schema.String),
  topic: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Kept so a tombstone can be told from an older load row, which also states no body or scope. */
  hash: Schema.optionalKey(Schema.String),
})

const settleMemories = Schema.decodeUnknownOption(Schema.Array(settledMemory))

const contextItem = Schema.Struct({
  name: Schema.String,
  chars: Schema.Number,
  text: Schema.optionalKey(Schema.String),
  hash: Schema.optionalKey(Schema.String),
})

const contextSource = Schema.Struct({
  key: Schema.String,
  layer: Schema.optionalKey(Schema.String),
  chars: Schema.Number,
  text: Schema.optionalKey(Schema.String),
  hash: Schema.optionalKey(Schema.String),
  items: Schema.optionalKey(Schema.Array(contextItem)),
})

type ContextSource = Schema.Schema.Type<typeof contextSource>

type ContextItem = Schema.Schema.Type<typeof contextItem>

const decodeContext = Schema.decodeUnknownOption(
  Schema.Struct({
    metadata: Schema.Struct({ context: Schema.Array(contextSource) }),
  }),
)

const decodeStoredSources = Schema.decodeUnknownOption(Schema.Array(contextSource))

// PMT [261231]: 每帧对全部历史 assistant 文本重跑 parseStepTitle 是投影热路径，按 content 对象缓存并在 text 变化时失效。
const stepTitleByContent = new WeakMap<object, { text: string; parsed: ReturnType<typeof parseStepTitle> }>()

function parseStepTitleCached(content: { readonly text: string }) {
  const cached = stepTitleByContent.get(content)

  if (cached && cached.text === content.text) return cached.parsed

  const parsed = parseStepTitle(content.text, false)
  stepTitleByContent.set(content, { text: content.text, parsed })

  return parsed
}

function stepTitleOf(message: SessionMessageInfo) {
  const title = Option.getOrUndefined(decodeString(message.metadata?.stepTitle))

  if (title === undefined) return undefined

  const value = title.trim()

  return value === "" ? undefined : value
}

// PMT [261231]: 记忆保存失败的用户可见文案走 i18n key，渲染层翻译，不再在纯模块里硬编码中文。
export const MEMORY_SAVE_ERROR_KEY = "ui.answer.tool.memorySaveFailed"

/** Decodes the sources a host read on demand for one Step, whose stored rows kept only digests. */
export const decodeContextSources = (input: readonly JsonValue[] | undefined) =>
  Option.getOrUndefined(decodeStoredSources(input))

const EMPTY_CONTEXT: readonly ContextSource[] = []

// Decoding every history message on each re-projection is the transcript's dominant cost on a long
// session. Solid's store reconciles by value and mutates fields in place, so the cache also records the
// raw context array reference and re-decodes when it changes. PMT [261231]: 缓存需随元数据变化失效。
const contextByMetadata = new WeakMap<object, { raw: JsonValue; sources: readonly ContextSource[] }>()

/** Context the Step injected ahead of the conversation, as its assistant message recorded it. */
function injectedContext(message: SessionMessageInfo) {
  const metadata = message.metadata
  const raw = metadata?.context

  if (!metadata || raw === undefined) return undefined

  const cached = contextByMetadata.get(metadata)

  if (cached && cached.raw === raw) return cached.sources.length === 0 ? undefined : cached.sources

  // Memory reaches the transcript as its own settled row, so it is not also a context change here.
  const sources = (Option.getOrUndefined(decodeContext(message))?.metadata.context ?? EMPTY_CONTEXT).filter(
    (source) => source.key !== "memory",
  )

  contextByMetadata.set(metadata, { raw, sources })

  return sources.length === 0 ? undefined : sources
}

/**
 * What identifies an injected body. A store that keeps only identities reports the digest instead of the text, so
 * the change check compares whichever one the row carries.
 */
function contextBody(source: { readonly text?: string; readonly hash?: string }) {
  return source.text ?? source.hash
}

function sameContextSource(a: ContextSource | undefined, b: ContextSource) {
  if (!a) return false

  if (a.key !== b.key || a.chars !== b.chars || contextBody(a) !== contextBody(b)) return false
  const left = a.items ?? []
  const right = b.items ?? []

  return left.length === right.length && left.every((item, index) => sameContextItem(item, right[index]!))
}

function sameContextItem(a: ContextItem, b: ContextItem) {
  return a.name === b.name && a.chars === b.chars && contextBody(a) === contextBody(b)
}

type NoticeCopy = {
  text: string
  detail?: string
  // PMT ISSUE [261228]: exploration guard notices get their own notice kind.
  notice?: "instructions-updated" | "system-reminder" | "background" | "memory" | "context" | "exploration-guard"
  /** A settled memory row states the memories themselves, so the row can show them as cards. */
  memories?: readonly {
    readonly text?: string
    readonly tags?: readonly string[]
    readonly scope?: string
    readonly topic?: readonly string[]
  }[]
}

// PMT [261231]: 消息对象会被 store 原地更新，缓存必须校验其依赖字段，避免内容变化后仍返回旧 notice。
const noticeByMessage = new WeakMap<
  SessionMessageInfo,
  {
    text: string | undefined
    description: string | undefined
    revert: unknown
    notice: unknown
    source: unknown
    title: unknown
    memories: unknown
    copy: NoticeCopy | null
  }
>()

/**
 * Notice copy, or undefined when the message carries none (so its type tag never reaches the reader).
 * An injected context carries a one-line description and the full body in `text`; the body is what the
 * reader expands, so the row keeps it instead of flattening it into the truncated summary.
 */
function noticeCopy(message: SessionMessageInfo) {
  const metadata = message.metadata
  const cached = noticeByMessage.get(message)
  const text = "text" in message ? message.text : undefined
  const description = "description" in message ? message.description : undefined

  if (
    cached &&
    cached.text === text &&
    cached.description === description &&
    cached.revert === metadata?.revert &&
    cached.notice === metadata?.notice &&
    cached.source === metadata?.source &&
    cached.title === metadata?.title &&
    cached.memories === metadata?.memories
  )
    return cached.copy ?? undefined

  const copy = computeNoticeCopy(message)
  noticeByMessage.set(message, {
    text,
    description,
    revert: metadata?.revert,
    notice: metadata?.notice,
    source: metadata?.source,
    title: metadata?.title,
    memories: metadata?.memories,
    copy: copy ?? null,
  })

  return copy
}

function computeNoticeCopy(message: SessionMessageInfo): NoticeCopy | undefined {
  // The revert marker is bookkeeping for the model; the transcript never reads it as a step.
  if (message.metadata?.revert !== undefined) return undefined

  const value = Option.getOrUndefined(decodeNotice(message))
  const body = value?.text?.trim()

  // Instruction updates carry an English description from the event; show localized copy instead.
  if (message.metadata?.notice === "instructions" || value?.description?.trim().startsWith("Instructions updated: "))
    return { text: "", detail: body, notice: "instructions-updated" as const }

  // Moving blocking work to the background is its own injection kind: the prompt stays the body, while
  // the row reads the localized title instead of the English first line the model sees.
  if (message.metadata?.notice === "background") return { text: "", detail: body, notice: "background" as const }

  // A memory settlement is its own row: the description is the raw `memory` marker, the body the block.
  // Rows written before the explicit marker carry only the settled `memories` list.
  if (message.metadata?.notice === "memory" || Array.isArray(message.metadata?.memories))
    return {
      text: "",
      detail: body,
      notice: "memory" as const,
      memories: Option.getOrUndefined(settleMemories(message.metadata?.memories)) ?? [],
    }

  // A context change rides the request as a tagged block; the reader sees the localized title and
  // expands onto the statement the model read.
  if (message.metadata?.notice === "context")
    return { text: "", detail: reminderBody(body), notice: "context" as const }

  // PMT ISSUE [261228]: guard notices keep a dedicated localized title and tolerate legacy reminder-wrapped text.
  if (message.metadata?.notice === "exploration-guard")
    return { text: "", detail: reminderBody(body) ?? body, notice: "exploration-guard" as const }

  // A reminder is wrapped in an English tag that must never reach the reader; its body is already localized.
  const reminder = reminderBody(body)

  if (reminder) return { text: "", detail: reminder, notice: "system-reminder" as const }

  // PMT ISSUE [261225]: an inline background shell notice prefers its generated label over the raw command.
  const shellTitle =
    message.metadata?.source === "shell" ? Option.getOrUndefined(decodeString(message.metadata?.title)) : undefined

  const text = shellTitle?.trim() || value?.description?.trim() || firstLine(body) || undefined

  if (!text) return undefined

  return { text, detail: body && body !== text ? body : undefined }
}

function firstLine(text: string | undefined) {
  return text
    ?.split("\n")
    .find((line) => line.trim())
    ?.trim()
}

type WakeReport = Extract<NodePayload, { kind: "notice" }>["wake"]

function sameWake(previous: WakeReport, next: WakeReport) {
  if (previous === next) return true

  if (!previous || !next) return false

  return (
    previous.source === next.source &&
    previous.outcome === next.outcome &&
    previous.agent === next.agent &&
    // PMT ISSUE [261225]: a late generated label changes the block's title, so it is part of the wake identity.
    previous.title === next.title &&
    previous.command === next.command &&
    previous.output === next.output &&
    // PMT ISSUE [261225]: 退出码影响通知块右侧的状态点与文案，纳入复用比较。
    previous.exitCode === next.exitCode
  )
}

/**
 * A background completion is the only notice that spawns follow-up work: delivered on top of finished
 * work it opens a segment of its own, so the run it wakes cannot take the answer slot of the question
 * above. Undelivered wakes are queued input and keep riding until delivery splits them off.
 */
function backgroundWake(message: SessionMessageInfo, pendingInputIDs?: ReadonlySet<string>): WakeReport {
  if (message.type !== "synthetic" || pendingInputIDs?.has(message.id)) return undefined
  const source = message.metadata?.source

  if (source !== "shell" && source !== "subagent") return undefined

  const state = message.metadata?.state
  const agent = Option.getOrUndefined(decodeString(message.metadata?.agent))
  // The report arrives wrapped in the tag core builds (see shell/result.ts). The command attribute can
  // embed `>` (as in `2>&1`), so the body is cut between the opening tag and its closing pair rather
  // than re-parsing attributes; the command text comes from the description, the attribute is the fallback.
  const raw = message.text.trim()
  const wrapped = /^<(shell|subagent)\b(?:\s+[\w-]+="[^"]*")*\s*>([\s\S]*)<\/\1>$/.exec(raw)

  // PMT ISSUE [261225]: 背景 shell 的退出码随消息 metadata.exit 到达，通知块右侧据此显示绿点或红点。
  const exitCode = typeof message.metadata?.exit === "number" ? message.metadata.exit : undefined

  const report: NonNullable<WakeReport> = {
    source,
    outcome: state === "error" || state === "cancelled" ? state : "completed",
    // PMT ISSUE [261225]: the background shell's generated label names the completion block.
    title: source === "shell" ? Option.getOrUndefined(decodeString(message.metadata?.title)) : undefined,
    command: source === "shell" ? message.description?.trim() || /\bcommand="([^"]*)"/.exec(raw)?.[1] : undefined,
    output: (wrapped?.[2] ?? raw).trim(),
    ...(exitCode !== undefined ? { exitCode } : {}),
  }

  return agent === undefined || agent === "" ? report : { ...report, agent }
}

// A wake that arrives before the turn has done any work still belongs to it: only a report interrupting
// finished work starts a segment, so batched wakes delivered together share the one the first opened.
// A bare prompt is not work yet, so notices queued behind it keep riding the question's turn.
function turnHasWork(turn: TurnDraft) {
  return turn.nodes.some((node) => node.payload.kind !== "notice" && node.payload.kind !== "input")
}

/** The localized body inside an English `<system-reminder>` tag, or undefined when the text is anything else. */
function reminderBody(text: string | undefined) {
  return text
    ? /^<system-reminder\b[^>]*>([\s\S]*?)<\/system-reminder>$/.exec(text)?.[1]?.trim() || undefined
    : undefined
}

/**
 * Keeps the previous payload when this projection produced the same row content. Rendering reads
 * `node.payload`, so reusing it stops a streamed delta from invalidating every other row's props.
 * The comparisons are by value: a store may mutate a nested record in place, and an identity check
 * would then carry a stale payload forward.
 */
function reusePayload(previous: NodePayload | undefined, next: NodePayload): NodePayload {
  if (!previous) return next

  // Each case re-checks `previous.kind`: TypeScript cannot carry one variable's discriminant narrowing
  // over to the other, and an unchecked field read would be a lie.
  switch (next.kind) {
    case "input":
      // PMT [261231]: 输入气泡还需比较 @ 引用（agents/skills）与路径附件（references），避免内容变化后仍复用旧 payload。
      return previous.kind === "input" &&
        previous.text === next.text &&
        sameFiles(previous.files, next.files) &&
        sameReferences(previous.references, next.references) &&
        sameMentions(previous.agents, next.agents) &&
        sameMentions(previous.skills, next.skills)
        ? previous
        : next
    case "assistant":
    case "reasoning":
      return (previous.kind === "assistant" || previous.kind === "reasoning") &&
        previous.text === next.text &&
        previous.streaming === next.streaming
        ? previous
        : next
    case "tool":
      // PMT [261231]: 工具状态可能被原地更新，按引用比较会吞掉流式进度；改为比较渲染依赖的字段值。
      return previous.kind === "tool" && sameTool(previous.tool, next.tool) ? previous : next
    case "notice":
      // PMT [261231]: 记忆结算行的卡片内容在 memories 里，漏比它会残留旧记忆列表。
      return previous.kind === "notice" &&
        previous.text === next.text &&
        previous.detail === next.detail &&
        previous.notice === next.notice &&
        sameWake(previous.wake, next.wake) &&
        sameMemories(previous.memories, next.memories)
        ? previous
        : next
    case "context":
      // Sources come from one decoded metadata value: a new array means the step reported something new.
      return previous.kind === "context" && previous.change === next.change && previous.sources === next.sources
        ? previous
        : next
    case "error":
      return previous.kind === "error" && previous.text === next.text ? previous : next
    case "retry":
      return previous.kind === "retry" && previous.attempt === next.attempt && previous.text === next.text
        ? previous
        : next
  }
}

// PMT [261231]: 提示的路径附件列表按值比较，避免每次投影都给气泡重建附件卡片。
function sameReferences(
  previous: readonly SessionUserAttachmentReference[] | undefined,
  next: readonly SessionUserAttachmentReference[] | undefined,
) {
  if (previous === next) return true

  if (!previous || !next || previous.length !== next.length) return false

  return previous.every((reference, index) => {
    const other = next[index]!

    return (
      reference.name === other.name &&
      reference.mime === other.mime &&
      reference.path === other.path &&
      reference.size === other.size
    )
  })
}

/**
 * A prompt's attachments are re-decoded on every refresh, so comparing them by value keeps the prompt row (and the
 * pictures it mounted) from remounting. Bytes are not compared: the source file a prompt carries never changes.
 */
function sameFiles(previous: readonly PromptAttachment[] | undefined, next: readonly PromptAttachment[] | undefined) {
  if (previous === next) return true

  if (!previous || !next || previous.length !== next.length) return false

  return previous.every((file, index) => {
    const other = next[index]!

    return file.mime === other.mime && file.name === other.name && sameFileSource(file.source, other.source)
  })
}

function sameFileSource(previous: PromptAttachment["source"], next: PromptAttachment["source"]) {
  if (previous.type === "uri") return next.type === "uri" && previous.uri === next.uri

  return next.type === "inline"
}

// PMT [261231]: @ 引用的 agents/skills 按值比较，偏移或文本变化时输入气泡要重建。
type MentionLike = { readonly name: string; readonly id?: string; readonly text?: string; readonly mention?: PromptMention }

function sameMention(previous: PromptMention | undefined, next: PromptMention | undefined) {
  if (previous === next) return true

  if (!previous || !next) return false

  return previous.start === next.start && previous.end === next.end && previous.text === next.text
}

function sameMentions(previous: readonly MentionLike[] | undefined, next: readonly MentionLike[] | undefined) {
  if (previous === next) return true

  if (!previous || !next || previous.length !== next.length) return false

  return previous.every((item, index) => {
    const other = next[index]!

    return (
      item.name === other.name &&
      item.id === other.id &&
      item.text === other.text &&
      sameMention(item.mention, other.mention)
    )
  })
}

// PMT [261231]: 记忆卡片按值比较，memories 变化时通知行必须重建。
type MemoryLike = {
  readonly text?: string
  readonly tags?: readonly string[]
  readonly scope?: string
  readonly topic?: readonly string[]
  readonly hash?: string
}

function sameMemories(previous: readonly MemoryLike[] | undefined, next: readonly MemoryLike[] | undefined) {
  if (previous === next) return true

  if (!previous || !next || previous.length !== next.length) return false

  return previous.every((item, index) => {
    const other = next[index]!

    return (
      item.text === other.text &&
      item.scope === other.scope &&
      item.hash === other.hash &&
      sameStrings(item.tags ?? [], other.tags ?? []) &&
      sameStrings(item.topic ?? [], other.topic ?? [])
    )
  })
}

// PMT [261231]: 工具行按值比较渲染依赖字段，避免用引用相等时原地更新吞掉流式进度。
function sameTool(previous: ToolContent, next: ToolContent) {
  if (previous === next) return true

  return (
    previous.id === next.id &&
    previous.name === next.name &&
    previous.icon === next.icon &&
    previous.executed === next.executed &&
    sameJson(previous.state, next.state)
  )
}

function sameJson(left: unknown, right: unknown) {
  if (left === right) return true

  if (left === undefined || right === undefined) return false

  return JSON.stringify(left) === JSON.stringify(right)
}

/**
 * Keeps the previous row when this projection produced the same row. Every field but the payload is an
 * identity the projection derives from the message, so an equal row is the same row: reusing it stops a
 * streamed delta from invalidating rows it did not touch.
 */
function reuseNode(previous: TimelineNode | undefined, next: TimelineNode): TimelineNode {
  return previous && sameNode(previous, next) ? previous : next
}

function sameNode(left: TimelineNode, right: TimelineNode) {
  return (
    left.key === right.key &&
    left.turn === right.turn &&
    left.messageID === right.messageID &&
    left.partID === right.partID &&
    left.groupTree === right.groupTree &&
    left.hidden === right.hidden &&
    left.payload === right.payload
  )
}

function reuseTurn(previous: TimelineTurn | undefined, next: TimelineTurn): TimelineTurn {
  if (!previous) return next

  return previous.turn === next.turn &&
    previous.status === next.status &&
    previous.answer === next.answer &&
    previous.hasProcess === next.hasProcess &&
    previous.processStart === next.processStart &&
    previous.foldable === next.foldable &&
    previous.interleaved === next.interleaved &&
    previous.startedAt === next.startedAt &&
    previous.completedAt === next.completedAt &&
    previous.elapsedMs === next.elapsedMs
    ? previous
    : next
}

function reuseEntries(previous: readonly TimelineEntry[] | undefined, next: TimelineEntry[]) {
  if (!previous || previous.length !== next.length) return next

  return previous.every((entry, index) => sameEntry(entry, next[index]!)) ? previous : next
}

function sameEntry(left: TimelineEntry, right: TimelineEntry) {
  if (left.kind !== right.kind || left.key !== right.key) return false

  if (left.kind === "node" || right.kind === "node") return true

  return left.turn === right.turn && sameChildren(left.children, right.children)
}

function sameChildren(previous: readonly TimelineChild[], next: readonly TimelineChild[]) {
  return previous.length === next.length && previous.every((child, index) => sameChild(child, next[index]!))
}

function sameChild(left: TimelineChild, right: TimelineChild) {
  return left.kind === right.kind && left.key === right.key
}

/**
 * Keeps the previous group when its rendering inputs did not change. Groups are rebuilt every projection,
 * so without this every mounted fold re-reads its heading and rows on each streamed delta.
 */
function reuseGroup(previous: TimelineGroup | undefined, next: TimelineGroup): TimelineGroup {
  return previous && sameGroup(previous, next) ? previous : next
}

function sameGroup(left: TimelineGroup, right: TimelineGroup) {
  return (
    left.key === right.key &&
    left.turn === right.turn &&
    left.closed === right.closed &&
    left.title === right.title &&
    left.running === right.running &&
    left.icon === right.icon &&
    left.single === right.single &&
    left.runningDetail === right.runningDetail &&
    left.lead === right.lead &&
    // PMT ISSUE [261225]: a new reasoning row changes the hover statistics, so group equality must compare it.
    left.thinking === right.thinking &&
    sameStrings(left.members, right.members) &&
    sameItems(left.items, right.items) &&
    sameCounts(left.counts, right.counts) &&
    sameStrings(left.uncategorized, right.uncategorized)
  )
}

function sameStrings(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

function sameItems(left: readonly GroupItem[], right: readonly GroupItem[]) {
  if (left.length !== right.length) return false

  return left.every((item, index) => {
    const other = right[index]

    if (!other || item.kind !== other.kind || item.key !== other.key) return false

    if (item.kind === "row" || other.kind === "row") return item.kind === other.kind

    return item.activity === other.activity && sameStrings(item.members, other.members)
  })
}

function sameCounts(left: readonly ActivityCount[], right: readonly ActivityCount[]) {
  if (left.length !== right.length) return false

  return left.every((count, index) => {
    const other = right[index]

    return other !== undefined && count.kind === other.kind && count.count === other.count
  })
}

/** Keeps a turn's changed-file entries when a step recorded the same file and counts again. */
function reuseChanges(previous: readonly ChangedFile[] | undefined, next: ChangedFile[]) {
  if (!previous || previous.length !== next.length) return next

  let same = true

  const files = next.map((file, index) => {
    const old = previous[index]

    if (
      !old ||
      old.path !== file.path ||
      old.additions !== file.additions ||
      old.deletions !== file.deletions ||
      // PMT ISSUE [261225]: a file changing from modified to added must rebuild its row so the output badge updates.
      old.status !== file.status
    ) {
      same = false

      return file
    }

    return old
  })

  return same ? previous : files
}

// PMT ISSUE [261225]: fold one step's file change into the turn's outputs; deleted files leave the output list.
function recordChange(
  changed: Map<string, ChangedFile>,
  file: string,
  status: "added" | "deleted" | "modified",
  additions: number,
  deletions: number,
) {
  if (status === "deleted") {
    changed.delete(file)

    return
  }

  const previous = changed.get(file)
  changed.set(file, {
    path: file,
    additions: (previous?.additions ?? 0) + additions,
    deletions: (previous?.deletions ?? 0) + deletions,
    // Once created during this turn, later edits still describe a new file.
    status: previous?.status === "added" || status === "added" ? "added" : "modified",
  })
}

/**
 * The files a turn produced or changed, summed per path, read only from its own tool results. This runs once
 * per projection over the turn's own rows; a per-row component would rescan the whole transcript each time.
 */
function turnChanges(nodes: readonly TimelineNode[], turn: number): ChangedFile[] {
  // PMT ISSUE [261225]: 每个回答只列出自己工具记录的产出，不再读取整工作区的快照统计以免混入其他改动。
  const changed = new Map<string, ChangedFile>()

  for (const node of nodes) {
    if (node.turn !== turn || node.hidden || node.payload.kind !== "tool") continue
    const metadata = "metadata" in node.payload.tool.state ? node.payload.tool.state.metadata : undefined

    if (!Array.isArray(metadata?.files)) continue

    for (const diff of metadata.files) {
      if (!changedFileDiff(diff)) continue

      // PMT ISSUE [261225]: 产出只统计本回答自身工具的改动，不再用快照统计去重或补全。
      recordChange(changed, diff.file, diff.status, diff.additions, diff.deletions)
    }
  }

  return [...changed.values()]
}

const decodeDisplayText = Schema.decodeUnknownOption(Schema.Struct({ displayText: Schema.String }))

// PMT [261231]: 气泡上方展示用户提示里的路径附件，读取 metadata 里客户端已保存的附件列表。
const decodePromptAttachments = Schema.decodeUnknownOption(
  Schema.Struct({
    attachments: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        mime: Schema.String,
        path: Schema.String,
        size: Schema.optionalKey(Schema.Finite),
      }),
    ),
  }),
)

function promptAttachments(message: SessionMessageUser) {
  return Option.getOrUndefined(decodePromptAttachments(message.metadata))?.attachments ?? []
}

// PMT [261231]: 模型可见文本里的 `Attached file: \`path\`` 行不再显示在气泡里，由气泡上方的附件卡片代替。
function stripAttachmentLines(text: string, references: readonly SessionUserAttachmentReference[]) {
  if (references.length === 0) return text
  const lines = new Set(references.map((file) => `Attached file: \`${file.path}\``))

  return text
    .split("\n")
    .filter((line) => !lines.has(line))
    .join("\n")
    .trim()
}

/**
 * A cross-session delivery's model-visible text is an envelope shaped for the model, while its `displayText` is the
 * mail header and body a person reads. Only a stamped delivery gets the header: the transcript shows the prompt as it
 * was written everywhere else, including how a quoted or reviewed excerpt reached the model.
 */
function promptText(message: SessionMessageUser) {
  const text =
    message.metadata?.delivery === undefined
      ? message.text
      : (Option.getOrUndefined(decodeDisplayText(message.metadata))?.displayText ?? message.text)

  return stripAttachmentLines(text, promptAttachments(message))
}

/**
 * A prompt's outline label: its first non-empty line, without a markdown heading marker, with whitespace collapsed
 * so a pasted command or paragraph reads as one line.
 */
export function promptLabel(text: string) {
  const line = text.split(/\r?\n/).find((value) => value.trim() !== "")

  return line === undefined ? "" : line.trim().replace(/^#{1,6}\s+/, "").replace(/\s+/g, " ").trim()
}

/**
 * Project the loaded message window into ordered turns: one input, one process run, and the answer
 * per turn. Streaming parts keep their identity, so a delta updates a row instead of replacing it.
 * `previous` is the last projection: a row whose payload did not change keeps that payload object, so a
 * streamed delta only wakes the row it touched instead of every memo in the transcript.
 */
export function projectTimeline(
  messages: readonly SessionMessageInfo[],
  previous?: Snapshot,
  pendingInputIDs?: ReadonlySet<string>,
): Snapshot {
  const drafts: TurnDraft[] = []
  const turns = new Map<number, TimelineTurn>()
  const changes = new Map<number, readonly ChangedFile[]>()
  const nodes: TimelineNode[] = []
  // PMT ISSUE [261225]: 产出不再依赖全工作区快照统计，避免把其他回答的改动带进当前回答。
  // PMT ISSUE [261230]: 标题固定后不再变化，去掉 streaming 标记，挂载条件不再依赖工具是否已到来
  const stepTitles = new Map<string, string>()
  let current: TurnDraft | undefined
  /** What the previous step injected, so an unchanged baseline is not reported as a new event. */
  let injected: Map<string, ContextSource> | undefined

  const openTurn = (startedAt?: number): TurnDraft => {
    if (current) return current
    current = { turn: drafts.length + 1, nodes: [], startedAt }
    drafts.push(current)
    // PMT [261231]: 每个 turn 的首个注入是它自己的基线，跨 turn 必须重置，否则基线 change 行会丢失。
    injected = undefined

    return current
  }

  const push = (
    draft: TurnDraft,
    payload: TimelineNode["payload"],
    key: string,
    messageID: string,
    groupTree?: GroupTree,
    partID?: string,
    hidden?: boolean,
  ) => {
    const node = reuseNode(previous?.nodes.get(key), {
      key,
      turn: draft.turn,
      payload: reusePayload(previous?.nodes.get(key)?.payload, payload),
      messageID,
      partID,
      groupTree,
      hidden,
    })

    draft.nodes.push(node)
    nodes.push(node)

    return node
  }

  // A later step supersedes the one before it, so the turn's failure and retry notice belong to its last step.
  const drop = (draft: TurnDraft, node: TimelineNode) => {
    const local = draft.nodes.indexOf(node)

    if (local >= 0) draft.nodes.splice(local, 1)
    const global = nodes.indexOf(node)

    if (global >= 0) nodes.splice(global, 1)
  }

  const supersede = (draft: TurnDraft) => {
    if (draft.errorNode) drop(draft, draft.errorNode)

    if (draft.retryNode) drop(draft, draft.retryNode)
    draft.errorNode = undefined
    draft.retryNode = undefined
    draft.failure = undefined

    // The idle marker closes a busy period, not the turn: a doorbell successor (a background job, a
    // subagent report, a moved or compacted continuation) keeps working in the same turn with no input
    // row between. Its step reopens the turn, so the reader never watches a "completed" answer grow.
    draft.idle = false
  }

  for (const message of messages) {
    if (message.type === "user") {
      // A steer joins the run it interrupts: the execution ends at the idle marker, not at the next
      // input. Only an input that finds no live turn opens a turn of its own.
      if (!current || current.idle) {
        current = { turn: drafts.length + 1, nodes: [], startedAt: message.time.created }
        drafts.push(current)
        // PMT [261231]: 新 turn 重新计算注入基线。
        injected = undefined
      }

      push(
        current,
        {
          kind: "input",
          text: promptText(message),
          files: message.files,
          references: promptAttachments(message),
          agents: message.agents,
          skills: message.skills,
          created: message.time.created,
        },
        `input:${message.id}`,
        message.id,
        "exchange",
        `${message.id}:text:0`,
      )

      continue
    }

    const draft = openTurn(message.time.created)

    if (message.type === "shell") {
      // A shell row after a marker is a successor's work (a background command settling), not a
      // settled turn's detail: the run is going again, so the marker no longer ends the turn.
      draft.idle = false
      push(draft, { kind: "notice", text: message.command }, `shell:${message.id}`, message.id, "turn")

      continue
    }

    if (message.type === "idle") {
      draft.idle = true

      // A settled turn cannot still be waiting to retry; a late label must not outlive the execution.
      if (draft.retryNode) drop(draft, draft.retryNode)
      draft.retryNode = undefined

      // An execution can also end failed or stopped with the reason recorded only on the marker: a turn
      // whose last step never wrote its own error would otherwise read as a plain completed answer.
      if (message.outcome !== "succeeded" && draft.failure === undefined)
        if (message.outcome === "failed") {
          draft.failure = "failed"

          if (message.error && !draft.errorNode)
            draft.errorNode = push(
              draft,
              { kind: "error", text: message.error.message },
              `error:${message.id}`,
              message.id,
              "turn",
            )
        } else draft.failure = "stopped"

      continue
    }

    if (message.type !== "assistant") {
      const copy = noticeCopy(message)
      const wake = backgroundWake(message, pendingInputIDs)

      // Interrupting finished work, the report opens its own segment; the run it wakes hangs off the
      // notice instead of off the question whose answer slot it would otherwise steal.
      if (copy && wake && turnHasWork(draft)) {
        const segment: TurnDraft = {
          turn: drafts.length + 1,
          nodes: [],
          startedAt: message.time.created,
        }

        drafts.push(segment)
        current = segment
        // PMT [261231]: wake 段是新的 turn，重置注入基线。
        injected = undefined
        push(segment, { kind: "notice", ...copy, wake }, `notice:${message.id}`, message.id, "turn")

        continue
      }

      if (copy) push(draft, { kind: "notice", ...copy }, `notice:${message.id}`, message.id, "turn")

      continue
    }

    const streaming = message.time.completed === undefined

    // Each message is a step of the turn; the reader sees only the last step's failure.
    supersede(draft)

    if (streaming) draft.streaming = true

    const context = injectedContext(message)

    if (context) {
      // Every step resends the same system prefix; only the sources that changed since the previous step are an event.
      // A notice (L4) restates a key whose baseline block is another layer, so identity is the key and the layer.
      // Field equality keeps the unchanged bodies from being serialized on every re-projection of the history.
      const identity = (source: ContextSource) => `${source.key}\u0000${source.layer ?? ""}`
      const incoming = new Map(context.map((source) => [identity(source), source]))
      const changed = context.filter((source) => !sameContextSource(injected?.get(identity(source)), source))

      if (changed.length > 0) {
        push(
          draft,
          {
            kind: "context",
            // A change row lists only what differs; the first injection of a turn is the baseline itself.
            sources: injected === undefined ? context : changed,
            change: injected === undefined ? "inject" : "change",
          },
          `context:${message.id}`,
          message.id,
          "turn",
        )
      }

      // Fold every step in so a consumed notice leaves the map.
      injected = incoming
    }

    if (message.time.completed !== undefined) draft.completedAt = message.time.completed

    const stepTitle = stepTitleOf(message)

    // PMT ISSUE [261230]: stepTitles 现在只存标题字符串，标题一旦写入不再随流式状态变化
    if (stepTitle !== undefined) stepTitles.set(message.id, stepTitle)

    const ordinals = { text: 0, reasoning: 0 }

    for (const content of message.content) {
      if (content.type === "text") {
        const ordinal = ordinals.text++
        // PMT [261231]: 走按 content 缓存的解析，避免每帧重解析全部历史正文。
        const parsed = parseStepTitleCached(content)
        const text = parsed.text

        // PMT [261231]: 解析器只认首行标签，正文里的标签字面量原样保留。
        if (stepTitle === undefined && parsed.title !== undefined && !stepTitles.has(message.id))
          stepTitles.set(message.id, parsed.title)

        if (!text.trim()) continue
        push(
          draft,
          { kind: "assistant", text, streaming },
          `assistant:${message.id}:${ordinal}`,
          message.id,
          undefined,
          `${message.id}:text:${ordinal}`,
        )

        continue
      }

      if (content.type === "reasoning") {
        const ordinal = ordinals.reasoning++

        if (!content.text.trim()) continue
        push(
          draft,
          { kind: "reasoning", text: content.text, streaming },
          `reasoning:${message.id}:${ordinal}`,
          message.id,
          "process",
          `${message.id}:reasoning:${ordinal}`,
          false,
        )

        continue
      }

      // PMT [261231]: execute 判断去 vulkara_ 前缀，和其他工具名归一化一致。
      if (toolLabel(content.name) === "execute") {
        const calls = executeToolCalls(currentToolMetadata(content))
        let saves = 0
        let script = false

        // Rows keep the script's own order: a save between two shell calls stays between them.
        for (const call of calls) {
          if (call.tool === MEMORY_SAVE_CALL) {
            push(
              draft,
              { kind: "tool", tool: memoryCallPart(content, call, saves) },
              `tool:${message.id}:${content.id}:memory:${saves}`,
              message.id,
              "process",
              content.id,
            )
            saves += 1

            continue
          }

          if (script) continue
          script = true
          push(
            draft,
            { kind: "tool", tool: content },
            `tool:${message.id}:${content.id}`,
            message.id,
            "process",
            content.id,
          )
        }

        // A script whose only calls were memory saves is fully described by those rows; the script row
        // would repeat the same work as one command step. A script that called nothing still shows.
        if (!script && saves === 0)
          push(
            draft,
            { kind: "tool", tool: content },
            `tool:${message.id}:${content.id}`,
            message.id,
            "process",
            content.id,
          )

        continue
      }

      // PMT ISSUE [261225]: a shell step waits for its generated label instead of showing a bare "Run command" row.
      if (toolCommandPending(content)) continue

      push(
        draft,
        { kind: "tool", tool: content },
        `tool:${message.id}:${content.id}`,
        message.id,
        "process",
        content.id,
      )
    }

    // A retry schedule and the failure it retries describe the same step, so only one of them owns the
    // reason: a pending retry shows the retry row, and a final failure shows the error row. Messages
    // written before a retry cleared its error must not show the same reason twice.
    if (message.retry && !message.error)
      draft.retryNode = push(
        draft,
        { kind: "retry", attempt: message.retry.attempt, text: message.retry.error.message },
        `retry:${message.id}`,
        message.id,
        "turn",
      )

    if (message.error) {
      const interrupted = isInterruptedError(message.error)
      draft.failure = interrupted ? "stopped" : "failed"

      // A stopped turn already says it stopped; repeating "Step interrupted" under a failure title only
      // restates the state in worse words.
      if (!interrupted)
        draft.errorNode = push(
          draft,
          { kind: "error", text: message.error.message },
          `error:${message.id}`,
          message.id,
          "turn",
        )
    }
  }

  const groups = new Map<string, TimelineGroup>()
  const entries: TimelineEntry[] = []
  // PMT [261231]: 被丢弃的 context notice 先在全局 nodes 里标记，最后统一过滤掉，避免逐个 indexOf/splice 的 O(n²)。
  const droppedNoticeKeys = new Set<string>()

  for (const draft of drafts) {
    // A context change reaches the transcript twice: as the tagged notice row the model read, and as the
    // structured sources the Step reported. They describe one event, so the sources row is the single place
    // to read it; the notice row is dropped instead of stacking a second "context change" above it.
    const contextNode = draft.nodes.find((node) => node.payload.kind === "context")
    const contextNotices =
      contextNode === undefined
        ? []
        : draft.nodes.filter((entry) => entry.payload.kind === "notice" && entry.payload.notice === "context")

    if (contextNotices.length > 0) {
      for (const node of contextNotices) droppedNoticeKeys.add(node.key)
      // nodes 是只读属性但数组本身可变，原地压缩一次过滤，保持后续读取同一数组引用。
      const kept = draft.nodes.filter((node) => !droppedNoticeKeys.has(node.key))
      draft.nodes.length = 0
      draft.nodes.push(...kept)
    }

    // The answer is the turn's last reply that was not a step still doing work, like DSH's turn tail picks
    // its closing reply: a message that also called tools is process commentary, so the reply the reader
    // asked for stays outside the folded process even when more tool steps follow it.
    const toolMessages = new Set(
      draft.nodes.filter((node) => node.payload.kind === "tool").map((node) => node.messageID),
    )

    const answer =
      draft.nodes.findLast(
        (node) =>
          node.payload.kind === "assistant" && node.payload.text.trim() !== "" && !toolMessages.has(node.messageID),
      ) ?? tailReply(draft)

    // A turn closes only when a closing answer exists; a step reply followed by work never closes it.
    // The server marks the end of a turn with an idle message; without one, a closing answer ends it.
    const lastTurn = draft === drafts[drafts.length - 1]

    // Historical turns are always closed; only the tail turn can still be running.
    // The last turn closes only while the idle marker is its last settled word: a step finishing
    // mid-stream is not the end (closing it for one frame collapses the transcript and the next step
    // expands it again, which the reader sees as the content jumping), and neither is a marker the
    // run already worked past — a doorbell successor reopens the turn until its own marker settles.
    const status: TimelineTurn["status"] = draft.failure ?? (!lastTurn || draft.idle === true ? "closed" : "open")

    const process = draft.nodes.filter((node) => node.groupTree === "process")
    // Only a settled turn folds its process: an open turn's text is still step output rather than the final
    // answer, so the reader keeps seeing the steps while the answer streams.
    const foldable = status === "closed" && answer !== undefined && process.length > 0
    const inputs = draft.nodes.filter((node) => node.payload.kind === "input")
    const firstInput = inputs[0]
    // Where each steered prompt cuts the process: how many rows were already laid out above it.
    const splits = new Map<string, number>()
    const turnChildren: TimelineChild[] = []
    // A wake banner sits outside the fold: it is the headline of the whole segment, always visible.
    const wakeKeys: string[] = []
    const runs: { key: string; members: TimelineNode[] }[] = []

    // A group never abuts another group: two stages are only separate steps when a reply row stands between them.
    // Without one they are one continuous stretch, so the later stage joins the group already there.
    // A steered prompt cuts between folds, never joins.
    const attachGroup = (members: TimelineNode[], at: number) => {
      const previous = at > 0 ? turnChildren[at - 1] : undefined
      const split = [...splits.values()].includes(at)

      if (!split && previous?.kind === "group") {
        const owner = runs.find((item) => item.key === previous.key)

        if (owner) {
          owner.members.push(...members)

          return owner
        }
      }

      // The group key names its first row, not the turn's position in the loaded window: a page-in shifts every turn
      // number, and a disclosure keyed by that number would reopen the wrong step.
      const key = `group:${members[0]?.key ?? ""}`
      const owner = { key, members }
      runs.push(owner)
      turnChildren.splice(at, 0, { kind: "group", key })

      return owner
    }

    let run: TimelineNode[] = []

    const flush = () => {
      if (run.length === 0) return

      // An injected context is a step of its own, so it keeps a group and its entries; a bare summary
      // row still lays flat.
      const injected = run.some((node) => node.payload.kind === "notice" || node.payload.kind === "context")

      if (!injected && !run.some((node) => node.groupTree === "process")) {
        for (const node of run) turnChildren.push({ kind: "node", key: node.key })
        run = []

        return
      }

      attachGroup(run, turnChildren.length)
      run = []
    }

    // Process rows stay in one run until a reply row closes it: rows keep the order the model produced them in,
    // so a reply text ends the stage before it and work that follows starts a new group below it.
    for (const node of draft.nodes) {
      // The wake block is its segment's headline: it lays flat above the folded process so the reader
      // always sees what woke the work below without opening anything.
      if (node.payload.kind === "notice" && node.payload.wake) {
        flush()
        wakeKeys.push(node.key)
        continue
      }

      if (node.payload.kind === "input") {
        // A steered prompt cuts the process at this point: the work it set off belongs under the bubble, not above
        // it, or the reader sees the run still busy with the old task after their own words. A prompt delivered
        // into a wake-opened segment cuts too: it arrived after the work the report woke, above the reply it asked.
        if (node !== firstInput || draft.nodes[0] !== node) {
          flush()
          splits.set(node.key, turnChildren.length)
        }

        continue
      }

      if (node.payload.kind === "assistant") {
        flush()
        turnChildren.push({ kind: "node", key: node.key })
        continue
      }

      if (node.groupTree !== "process" && node.payload.kind !== "notice" && node.payload.kind !== "context") continue

      run.push(node)
    }

    flush()

    // A group is live while the running turn has nothing after it but replies: those replies are the same
    // step's text, not a later block that already closed the run. Once a steered prompt has been taken up its
    // earlier stretch is settled even if it has not produced a new group yet.
    const lastWork = draft.nodes.findLastIndex((node) => node.payload.kind !== "input")
    let lastTakenSplit = -1

    for (const [index, node] of draft.nodes.entries())
      if (index < lastWork && node.payload.kind === "input")
        lastTakenSplit = Math.max(lastTakenSplit, splits.get(node.key) ?? -1)

    const liveIndex = turnChildren.findLastIndex((child) => child.kind === "group")

    const liveKey =
      status === "open" &&
      liveIndex >= 0 &&
      liveIndex >= lastTakenSplit &&
      turnChildren.slice(liveIndex + 1).every((child) => child.kind === "node")
        ? turnChildren[liveIndex]!.key
        : undefined

    const titlesByGroup = new Map<string, string>()

    const leadingThoughtGroup = (run: { members: TimelineNode[] }) => {
      let thought = false

      for (const member of run.members) {
        if (member.payload.kind === "reasoning") thought = true
        else if (member.payload.kind !== "notice" && member.payload.kind !== "context") return false
      }

      return thought
    }

    const seenTitleMessages = new Set<string>()

    const titleSteps = draft.nodes.flatMap((node) => {
      const messageID = node.messageID

      if (messageID === undefined || seenTitleMessages.has(messageID)) return []

      seenTitleMessages.add(messageID)

      const title = stepTitles.get(messageID)

      // PMT ISSUE [261230]: 标题一旦出现就固定，不再带 streaming 标记，避免挂载条件随工具是否已到来而抖动
      return title === undefined ? [] : [{ messageID, title }]
    })

    for (const step of titleSteps) {
      const containing = runs.filter((run) => run.members.some((member) => member.messageID === step.messageID))

      if (containing.length === 0) continue

      // PMT ISSUE [261230]: 标题在流式早期工具还没进来时也要挂上，否则渲染会退回 liveTitle 的「正在分析请求」；只要 run 里有这个 message 就取它，进程树优先
      const target =
        containing.findLast((run) => leadingThoughtGroup(run)) ??
        containing.findLast((run) => run.members.some((member) => member.groupTree === "process")) ??
        containing.at(-1)

      if (target && !titlesByGroup.has(target.key)) titlesByGroup.set(target.key, step.title)
    }

    for (const item of runs) {
      const closed = item.key !== liveKey

      groups.set(
        item.key,
        reuseGroup(
          previous?.groups.get(item.key),
          summarizeGroup(item.key, draft.turn, item.members, closed, titlesByGroup.get(item.key)),
        ),
      )
    }

    // A plain turn opens on its prompt; a wake-anchored segment opens on its banner, and a prompt delivered
    // into it joins the cut list at the spot delivery put it: under the woken work, above the reply it asked.
    const leading = draft.nodes[0]
    const opensWithPrompt = leading?.payload.kind === "input"

    if (leading && opensWithPrompt) entries.push({ kind: "node", key: leading.key })

    for (const key of wakeKeys) entries.push({ kind: "node", key })

    // One fold per stretch of work, each steered prompt dropped between the stretch it interrupted and the stretch
    // that answers it. A prompt the run has not taken up yet splits nothing: no work has come from it, so it stays
    // past the streaming reply, below everything the run has done so far.
    // The run takes a prompt up as soon as a row of its own follows it, reply text or not: waiting for the first
    // words would leave the work it set off reading as the task before the prompt.
    const steers = opensWithPrompt ? inputs.slice(1) : inputs
    const taken = steers.filter((steer) => draft.nodes.indexOf(steer) < lastWork)
    const waiting = steers.filter((steer) => draft.nodes.indexOf(steer) >= lastWork)
    let laid = 0

    for (const steer of taken) {
      const at = splits.get(steer.key) ?? turnChildren.length

      pushFold(entries, draft.turn, turnChildren.slice(laid, at))
      entries.push({ kind: "node", key: steer.key })
      laid = at
    }

    pushFold(entries, draft.turn, turnChildren.slice(laid))

    if (answer) entries.push({ kind: "node", key: answer.key })

    for (const steer of waiting) entries.push({ kind: "node", key: steer.key })

    for (const node of draft.nodes)
      if (node.payload.kind === "error" || node.payload.kind === "retry") entries.push({ kind: "node", key: node.key })

    const elapsedMs =
      draft.startedAt === undefined || draft.completedAt === undefined
        ? undefined
        : Math.max(0, draft.completedAt - draft.startedAt)

    turns.set(
      draft.turn,
      reuseTurn(previous?.turns.get(draft.turn), {
        turn: draft.turn,
        status,
        answer: answer?.key ?? null,
        hasProcess: process.length > 0,
        processStart: process[0]?.key ?? null,
        foldable,
        interleaved: inputs.length > 1,
        startedAt: draft.startedAt,
        completedAt: draft.completedAt,
        elapsedMs,
      }),
    )
    // PMT ISSUE [261225]: 每个回答只汇总自己工具记录的产出，不共享全局快照统计。
    changes.set(
      draft.turn,
      reuseChanges(previous?.changes.get(draft.turn), turnChanges(draft.nodes, draft.turn)),
    )
  }

  return {
    entries: reuseEntries(previous?.entries, entries),
    // PMT [261231]: 过滤掉上面标记丢弃的 context notice。
    nodes: new Map(nodes.filter((node) => !droppedNoticeKeys.has(node.key)).map((node) => [node.key, node] as const)),
    groups,
    turns,
    changes,
  }
}

/**
 * The reply to fall back on when every text of the turn sat in a message that also called tools. Only the text
 * that really ended the turn's work can be a closing reply: when a tool call, reasoning round, or retry follows
 * it, the text is a step's commentary and must not take the answer slot and its footer. This holds for a turn the
 * reader stopped or that failed as well as one that closed on its own.
 */
function tailReply(draft: TurnDraft) {
  const tail = draft.nodes.findLast((node) => node.payload.kind === "assistant" && node.payload.text.trim() !== "")

  if (!tail) return undefined

  return draft.nodes
    .slice(draft.nodes.indexOf(tail) + 1)
    .some((node) => node.payload.kind === "tool" || node.payload.kind === "reasoning" || node.payload.kind === "retry")
    ? undefined
    : tail
}

/** One stretch of a turn's process as its own fold. A steer leaves an empty stretch behind, which folds nothing. */
function pushFold(entries: TimelineEntry[], turn: number, children: readonly TimelineChild[]) {
  if (children.length === 0) return

  entries.push({ kind: "fold", turn, key: `fold:${children[0]!.key}`, children })
}

/** One contiguous run's ranked categories and live activity. Only tools count as categories. */
function summarizeGroup(
  key: string,
  turn: number,
  members: readonly TimelineNode[],
  closed: boolean,
  title?: string,
): TimelineGroup {
  const counts = new Map<ProcessActivity, number>()
  const names: string[] = []
  // Tools with no category of their own are named in the summary instead of "Called tools".
  const uncategorized: string[] = []
  const order: ProcessActivity[] = []
  let running: ProcessActivity | undefined
  let runningDetail = ""
  let runningIndex = -1
  // PMT ISSUE [261225]: count the rows that thought so the timeline origin hover panel can report thinking.
  let thinking = 0
  let reasoningStreaming = false
  let reasoningDetail = ""
  // The heading speaks for the running call, else the last one.
  let icon: string | undefined
  let runningIcon: string | undefined
  let lead: ToolContent | undefined
  let runningLead: ToolContent | undefined

  for (const [index, member] of members.entries()) {
    if (member.payload.kind === "reasoning") {
      // PMT ISSUE [261225]: every reasoning row counts as one thought in the hover statistics.
      thinking++

      if (member.payload.streaming) {
        reasoningStreaming = true
        reasoningDetail = reasoningTail(member.payload.text) ?? reasoningDetail
      }

      continue
    }

    if (member.payload.kind === "notice" || member.payload.kind === "context") {
      if (!counts.has("context")) order.push("context")
      counts.set("context", (counts.get("context") ?? 0) + 1)

      continue
    }

    if (member.payload.kind !== "tool") continue
    const kind = toolActivity(member.payload.tool)
    const memberIcon = toolMark(member.payload.tool)
    const name = toolLabel(member.payload.tool.name)

    icon = memberIcon
    lead = member.payload.tool

    if (!names.includes(name)) names.push(name)

    if (kind === "tools" && !uncategorized.includes(name)) uncategorized.push(name)

    if (!counts.has(kind)) order.push(kind)
    counts.set(kind, (counts.get(kind) ?? 0) + 1)

    const state = member.payload.tool.state.status

    if ((state === "running" || state === "streaming") && index >= runningIndex) {
      running = kind
      runningDetail = toolDescription(member.payload.tool) ?? ""
      runningIndex = index
      runningIcon = memberIcon
      runningLead = member.payload.tool
    }
  }

  const ranked: ActivityCount[] = [...counts]
    .map(([kind, count]) => ({ kind, count }))
    .sort((left, right) => right.count - left.count || order.indexOf(left.kind) - order.indexOf(right.kind))

  const base = {
    key,
    turn,
    members: members.map((member) => member.key),
    items: groupItems(key, members),
    closed,
    counts: ranked,
    // PMT ISSUE [261225]: publish the group's thinking count to the timeline origin hover panel.
    thinking,
    uncategorized,
    lead: runningLead ?? lead,
    single: names.length === 1 ? names[0] : undefined,
    icon: runningIcon ?? icon,
    runningDetail: closed ? "" : running ? runningDetail : reasoningDetail,
  }

  const group = title === undefined ? base : { ...base, title }

  if (closed) return group

  if (running !== undefined) return { ...group, running }

  if (reasoningStreaming) return { ...group, running: "thinking" }

  return group
}

/**
 * Two steps fold together only when they repeat the same activity on the same target. This covers every
 * step kind, not only edits: a run of reads on one file, one command, one thought, or one notice folds too.
 */
function repeatSignature(node: TimelineNode) {
  if (node.payload.kind === "tool") return `${toolActivity(node.payload.tool)}|${toolSummary(node.payload.tool)}`

  if (node.payload.kind === "reasoning") return "thinking"

  // PMT [261231]: notice 重复签名带入类型与 detail，避免不同 notice 因 text 相同被错误折叠。
  if (node.payload.kind === "notice")
    return `notice|${node.payload.notice ?? ""}|${node.payload.text}|${node.payload.detail ?? ""}`

  return undefined
}

function activityOf(node: TimelineNode): ProcessActivity {
  if (node.payload.kind === "tool") return toolActivity(node.payload.tool)

  if (node.payload.kind === "reasoning") return "thinking"

  return "context"
}

/**
 * The group body in order: consecutive steps with the same signature become one repeat item, so a burst
 * of reads or edits on one target reads as one row. A run of one stays a plain row, and a step with no
 * signature (or a different neighbour) never merges.
 */
function groupItems(groupKey: string, members: readonly TimelineNode[]): GroupItem[] {
  const runs: { key: string; activity: ProcessActivity; signature: string; members: string[] }[] = []

  for (const member of members) {
    // Step summaries sit outside the group body; only process rows fold.
    if (member.payload.kind === "assistant") continue

    const signature = repeatSignature(member)
    const last = runs.at(-1)

    if (signature !== undefined && last?.signature === signature) {
      last.members.push(member.key)

      continue
    }

    runs.push({
      // A solo member is keyed by its row; a repeat run needs its own identity across projections.
      key: `repeat:${groupKey}:${member.key}`,
      activity: activityOf(member),
      // Rows without a signature never merge, so each keeps its own run.
      signature: signature ?? member.key,
      members: [member.key],
    })
  }

  return runs.map((run) =>
    run.members.length === 1
      ? { kind: "row", key: run.members[0] }
      : { kind: "repeat", key: run.key, activity: run.activity, members: run.members },
  )
}

/** The first line of the newest reasoning paragraph, for the live activity detail. */
function reasoningTail(text: string) {
  const blocks = text.split(/\n\s*\n/).filter((block) => block.trim())

  return blocks
    .at(-1)
    ?.split("\n")
    .find((line) => line.trim())
    ?.replace(/^#+\s*/, "")
    .trim()
}

/** The vertical space, in px, between entry `index` and the one above it in the answer flow. */
export function flowGapPx(snapshot: Snapshot, entries: readonly TimelineEntry[], index: number) {
  if (index <= 0) return 0

  const current = entries[index]
  const previous = entries[index - 1]

  if (!current || !previous) return 0

  // The answer sits 50px below the bubble. The prompt's action line is the row's own 24px tail (20px line plus a
  // 4px gap), so the answer contributes only the remaining 26px; making this gap 50 would double-count the time
  // line. The gap above the prompt stays wider than the rhythm because nothing sits in it.
  if (previous.kind === "node" && snapshot.nodes.get(previous.key)?.payload.kind === "input") return 26

  if (current.kind === "node" && snapshot.nodes.get(current.key)?.payload.kind === "input") return 24

  // A wake banner follows whatever sits above it with the same 24px it gets below, so it sits
  // centered in its segment. The closing reply ends in a visible action line, never an invisible
  // reserved band, so hugging it would read as a missing gap.
  if (isWakeBanner(snapshot, current)) return 24

  // Below the banner the row it introduces keeps the same breathing room the banner gets above it.
  if (isWakeBanner(snapshot, previous)) return 24

  if (current.kind === "fold") return 12

  if (isResponse(snapshot, current) || isResponse(snapshot, previous)) return 16

  return 4
}

function isResponse(snapshot: Snapshot, entry: TimelineEntry) {
  return entry.kind === "node" && snapshot.nodes.get(entry.key)?.payload.kind === "assistant"
}

/** The flat segment-opening report row, as opposed to a notice riding inside a fold. */
export function isWakeBanner(snapshot: Snapshot, entry: TimelineEntry) {
  const payload = entry.kind === "node" ? snapshot.nodes.get(entry.key)?.payload : undefined

  return payload?.kind === "notice" && payload.wake !== undefined
}

/**
 * A script's `memory.save` call is its own step: it says what the session will remember, not what it
 * ran. Left in the script's call list it hid among commands behind one `execute` row, so each save
 * becomes the same two-state `memory_save` part a native call produces.
 */
function memoryCallPart(source: ToolPart, call: ExecuteToolCall, index: number): ToolPart {
  const shared = { type: "tool" as const, id: `${source.id}:memory:${index}`, name: "memory_save", time: source.time }
  // SAFETY: the call's input came out of the script's JSON, so it is already a JSON object.
  const input = (call.input ?? {}) as Record<string, JsonValue>

  if (call.status === "error")
    return {
      ...shared,
      // PMT [261231]: 保存失败文案改用 i18n key，由 ToolRow 翻译展示。
      state: { status: "error", input, error: { type: MEMORY_SAVE_CALL, message: MEMORY_SAVE_ERROR_KEY } },
    }

  if (call.status === "running") return { ...shared, state: { status: "running", input, metadata: {} } }
  // SAFETY: the call's value came out of the script's JSON, so it is already a JSON value.
  const output = call.output === undefined ? undefined : (call.output as JsonValue)

  // The call's value rides along as metadata so the row can render the entry it wrote or read.
  return output === undefined
    ? { ...shared, state: { status: "completed", input, content: [{ type: "text", text: "" }] } }
    : {
        ...shared,
        state: { status: "completed", input, content: [{ type: "text", text: "" }], metadata: { output } },
      }
}
