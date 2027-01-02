// PMT [261231]: 小窗独立轻量界面，不挂主客户端外壳/路由/启动动画。
// 能力直接复用主进程已启动的 sidecar server（与主窗口共用同一数据源）。
import { Vulkara, type SessionMetadata } from "@vulkara/client/promise"
import { Option, Predicate, Schema } from "effect"
// PMT [270102]: 小窗发送消息时接入 btw 宽高提示注入，并复用共享附件规则与 uuid。
import {
  applyReminder,
  ATTACHMENT_IMAGE_MIMES,
  attachmentMime,
  BTW_SURFACE_STORAGE_KEY,
  btwFileUri,
  btwSessionMetadata,
  LanguageProvider,
  Markdown,
  MAX_INLINE_ATTACHMENT_BYTES,
  PlatformProvider,
  quietVariant,
  readAttachmentDataUrl,
  resolveBtwReminder,
  // PMT [270102]: 小窗时间线复用工具步骤的摘要、图标与输出读取。
  toolError,
  toolMark,
  toolOutput,
  toolSummary,
  UiI18nBridge,
  useLanguage,
  uuid,
  type Locale,
} from "@vulkara/app/desktop"
import { DialogProvider } from "@vulkara/ui/context/dialog"
import { Icon } from "@vulkara/ui/icon"
import { IconButton } from "@vulkara/ui/icon-button"
import { isIconName } from "@vulkara/ui/icons/catalog"
import { Spinner } from "@vulkara/ui/spinner"
import { ThemeProvider, useTheme } from "@vulkara/ui/theme/context"
import { createEffect, createMemo, createSignal, For, Index, onCleanup, onMount, Show, untrack } from "solid-js"
import type { ElectronAPI } from "../api-types"
import { createDesktopPlatform } from "../platform"

type Client = ReturnType<typeof Vulkara.make>

type SessionItem = Awaited<ReturnType<Client["session"]["list"]>>["data"][number]

type MessageItem = Awaited<ReturnType<Client["message"]["list"]>>["data"][number]

// PMT [270102]: 小窗时间线按 assistant 消息的 part 序列渲染思考块与工具步骤。
type AssistantMessageItem = Extract<MessageItem, { type: "assistant" }>

type AssistantPart = AssistantMessageItem["content"][number]

type ReasoningPart = Extract<AssistantPart, { type: "reasoning" }>

type ToolPart = Extract<AssistantPart, { type: "tool" }>

type ProjectItem = Awaited<ReturnType<Client["project"]["list"]>>[number]

type ModelItem = Awaited<ReturnType<Client["model"]["list"]>>["data"][number]

type ModelChoice = { id: string; providerID: string }

// PMT [270102]: 小窗输入附件，图片走 data URL 内联，其余文件优先走本地 file URI。
type MiniAttachment = {
  id: string
  name: string
  mime: string
  kind: "image" | "file"
  uri: string
}

// PMT [270102]: btw 会话创建与切换模型时固定取关闭思考档位。
// PMT [270102]: 一并传入当前已选档位，与 kernel 的判定一致，避免无故把 low 当作关闭思考。
const quietModelVariant = (model: { variants?: ReadonlyArray<{ id: string }> } | undefined, selected?: string) => {
  const variant = quietVariant(model, selected)

  return variant ? { variant } : {}
}

// PMT [261231]: 从共享全局存储中读取主客户端最近使用的模型（recent 首位）。
const StoredModelState = Schema.Struct({
  recent: Schema.Array(Schema.Struct({ providerID: Schema.String, modelID: Schema.String })),
})

const decodeStoredModelState = Schema.decodeUnknownOption(Schema.fromJsonString(StoredModelState))

// PMT [270102]: 用户消息可能内嵌 btw 提示，界面只渲染保存的 displayText 原文。
const decodeDisplayText = Schema.decodeUnknownOption(Schema.Struct({ displayText: Schema.String }))

const displayedText = (metadata: SessionMetadata | undefined) =>
  Option.getOrUndefined(Option.map(decodeDisplayText(metadata), (value) => value.displayText))

const readRecentModel = async (platform: ReturnType<typeof createDesktopPlatform>): Promise<ModelChoice | undefined> => {
  const raw = await platform.storage?.("vulkara.global.dat").getItem("model")

  if (!raw) return

  const parsed = decodeStoredModelState(raw)

  if (Option.isNone(parsed)) return

  const first = parsed.value.recent[0]

  if (!first) return

  return { id: first.modelID, providerID: first.providerID }
}

function initialLocale(): Locale {
  return navigator.language.toLowerCase().startsWith("zh") ? "zh" : "en"
}

// PMT [261231]: 小窗入口：同一个 renderer bundle，但按窗口类型走独立小窗界面而不是完整客户端。
export function MiniApp(props: { api: ElectronAPI; version: string }) {
  const platform = createDesktopPlatform(props.api, { id: props.api.getWindowID(), version: props.version })

  return (
    <PlatformProvider value={platform}>
      <ThemeProvider>
        <LanguageProvider locale={initialLocale()}>
          <UiI18nBridge>
            <DialogProvider>
              <MiniBackground api={props.api} />
              {/* PMT [261231]: 小窗需要读取共享存储中的最近使用模型。 */}
              <MiniShell api={props.api} platform={platform} />
            </DialogProvider>
          </UiI18nBridge>
        </LanguageProvider>
      </ThemeProvider>
    </PlatformProvider>
  )
}

// PMT [261231]: 窗口底色跟随小窗画布主题色，避免系统浅色底在圆角/边缘露出一圈白边。
function MiniBackground(props: { api: ElectronAPI }) {
  const theme = useTheme()

  createEffect(() => {
    theme.themeId()
    theme.mode()
    const background = getComputedStyle(document.documentElement).getPropertyValue("--v2-background-bg-base").trim()

    if (background) void props.api.setBackgroundColor(background)
  })

  return null
}

// PMT [270102]: 小窗深度思考折叠块，进行中自动展开并显示 spinner，结束后自动收起为“已深度思考（用时）”。
function MiniReasoning(props: {
  part: ReasoningPart
  live: boolean
  open: boolean
  now: number
  cacheKey: string
  onToggle: () => void
}) {
  const language = useLanguage()

  const duration = () => {
    const time = props.part.time

    if (!time) return undefined

    const end = time.completed ?? (props.live ? props.now : Date.now())

    return Math.max(1, Math.round((end - time.created) / 1000))
  }

  const title = () => {
    if (props.live) return language.t("ui.answer.deepThinkingActive")
    const seconds = duration()

    if (seconds === undefined) return language.t("ui.answer.thinking")

    return language.t("ui.answer.deepThinkingDone", {
      duration: language.t("ui.message.duration.seconds", { count: seconds }),
    })
  }

  return (
    <div data-slot="mini-reasoning" class="min-w-0">
      <button
        type="button"
        data-slot="mini-reasoning-toggle"
        aria-expanded={props.open}
        class="flex h-[24px] w-full min-w-0 items-center gap-1.5 rounded-[var(--radius-md)] text-start text-[12px] leading-[18px] text-[var(--v2-text-text-muted)] hover:text-[var(--v2-text-text-base)]"
        onClick={props.onToggle}
      >
        <Show when={props.live} fallback={<Icon name="answer-thinking" size="small" class="shrink-0" />}>
          <Spinner width={14} height={14} state="working" class="shrink-0" />
        </Show>
        <span class="min-w-0 truncate">{title()}</span>
        <Icon name={props.open ? "chevron-down" : "outline-chevron-right"} size="small" class="shrink-0" />
      </button>
      <Show when={props.open}>
        <div
          data-slot="mini-reasoning-content"
          class="mb-2 mt-1 max-h-[220px] overflow-y-auto border-l border-[var(--v2-border-border-muted)] pl-2.5 text-[12px] leading-[18px] text-[var(--v2-text-text-muted)]"
        >
          <Markdown text={props.part.text} cacheKey={props.cacheKey} />
        </div>
      </Show>
    </div>
  )
}

// PMT [270102]: 小窗工具步骤行，运行中显示 spinner，点击展开查看输出或错误。
function MiniTool(props: { part: ToolPart; live: boolean; open: boolean; onToggle: () => void }) {
  // PMT [270102]: 仅运行中的会话才显示工具 spinner，避免历史中断的步骤永远转圈。
  const running = () =>
    props.live && (props.part.state.status === "running" || props.part.state.status === "streaming")

  const error = () => props.part.state.status === "error"

  const icon = () => {
    const mark = toolMark(props.part)

    return isIconName(mark) ? mark : "tool-default"
  }

  const detail = () => {
    const failure = toolError(props.part)

    if (failure) return failure
    const output = toolOutput(props.part)

    if (output) return output
    const input = props.part.state.input

    if (input === undefined) return ""

    return Predicate.isString(input) ? input : JSON.stringify(input, undefined, 2)
  }

  return (
    <div data-slot="mini-tool-step" class="min-w-0">
      <button
        type="button"
        data-slot="mini-tool-toggle"
        aria-expanded={props.open}
        class="flex min-h-[24px] w-full min-w-0 items-center gap-1.5 rounded-[var(--radius-md)] py-0.5 text-start text-[12px] leading-[18px] text-[var(--v2-text-text-muted)] hover:text-[var(--v2-text-text-base)]"
        onClick={props.onToggle}
      >
        <Show when={running()} fallback={<Icon name={icon()} size="small" class="shrink-0" />}>
          <Spinner width={14} height={14} state="working" class="shrink-0" />
        </Show>
        <span class="min-w-0 flex-1 truncate" classList={{ "text-[var(--v2-state-fg-danger)]": error() }}>
          {toolSummary(props.part)}
        </span>
        <Icon name={props.open ? "chevron-down" : "outline-chevron-right"} size="small" class="shrink-0" />
      </button>
      <Show when={props.open && detail() !== ""}>
        <pre
          data-slot="mini-tool-detail"
          class="mb-2 ml-5 mt-1 max-h-[200px] overflow-auto whitespace-pre-wrap break-words rounded-[var(--radius-md)] bg-[var(--v2-background-bg-layer-02)] p-2 text-[11px] leading-[16px] text-[var(--v2-text-text-muted)] select-text"
        >
          {detail()}
        </pre>
      </Show>
    </div>
  )
}

// PMT [270102]: 小窗 assistant 消息按 content part 顺序渲染思考块、工具步骤与正文，形成 DeepSeek 式步骤时间线。
function MiniAssistantMessage(props: {
  message: () => MessageItem
  lastAssistantID: () => string | undefined
  busy: () => boolean
  now: () => number
  expanded: () => Readonly<Record<string, boolean>>
  onToggle: (key: string, open: boolean) => void
}) {
  const content = createMemo(() => {
    const message = props.message()

    return message.type === "assistant" ? message.content : []
  })

  const messageID = () => props.message().id

  const live = () => {
    if (!props.busy()) return false
    const message = props.message()

    // PMT [270102]: 只有最后一条未完成的 assistant 消息视为流式，历史缺完成时间的消息不会被误判。
    return (
      message.type === "assistant" &&
      message.id === props.lastAssistantID() &&
      message.time.completed === undefined
    )
  }

  return (
    <div data-slot="mini-assistant" class="flex min-w-0 flex-1 flex-col gap-1">
      {/* PMT [270102]: 按位置索引 part，流式更新只替换内容节点，不重建整条消息 DOM。 */}
      <Index each={content()}>
        {(part, index) => {
          const key = () => `${messageID()}:${index}`

          const reasoning = () => {
            const value = part()

            return value.type === "reasoning" ? value : undefined
          }

          const tool = () => {
            const value = part()

            return value.type === "tool" ? value : undefined
          }

          const text = () => {
            const value = part()

            return value.type === "text" ? value : undefined
          }

          return (
            <>
              <Show when={reasoning()}>
                {(item) => {
                  const streaming = () => live() && item().time?.completed === undefined
                  const open = () => props.expanded()[key()] ?? streaming()

                  return (
                    <MiniReasoning
                      part={item()}
                      live={streaming()}
                      open={open()}
                      now={props.now()}
                      cacheKey={key()}
                      onToggle={() => props.onToggle(key(), !open())}
                    />
                  )
                }}
              </Show>
              <Show when={tool()}>
                {(item) => (
                  <MiniTool
                    part={item()}
                    live={live()}
                    open={props.expanded()[key()] === true}
                    onToggle={() => props.onToggle(key(), props.expanded()[key()] !== true)}
                  />
                )}
              </Show>
              <Show when={text()}>
                {(item) => (
                  <Show when={item().text.trim() !== ""}>
                    <div data-slot="mini-assistant-text" class="min-w-0 break-words text-[13px] leading-[20px]">
                      <Markdown text={item().text} cacheKey={`${key()}:text`} />
                    </div>
                  </Show>
                )}
              </Show>
            </>
          )
        }}
      </Index>
    </div>
  )
}

function MiniShell(props: { api: ElectronAPI; platform: ReturnType<typeof createDesktopPlatform> }) {
  const language = useLanguage()
  const [url, setUrl] = createSignal<string>()
  const [error, setError] = createSignal<string>()
  const [sessions, setSessions] = createSignal<SessionItem[]>([])
  const [projects, setProjects] = createSignal<ProjectItem[]>([])
  // PMT [261231]: activeId 为空表示“新会话”草稿，首次发送时才向主进程创建会话。
  const [activeId, setActiveId] = createSignal<string>()
  const [messages, setMessages] = createSignal<MessageItem[]>([])
  const [input, setInput] = createSignal("")
  // PMT [270102]: 小窗输入支持图片与文本等附件。
  const [attachments, setAttachments] = createSignal<MiniAttachment[]>([])
  const [sending, setSending] = createSignal(false)
  // PMT [261231]: 记录正在执行的会话，用于在等待/回复期间显示 AI 活动动画。
  const [runningIDs, setRunningIDs] = createSignal<ReadonlySet<string>>(new Set())
  // PMT [261231]: 小窗模型选择状态，默认取用户最近使用的模型。
  const [models, setModels] = createSignal<ModelItem[]>([])
  const [recentModel, setRecentModel] = createSignal<ModelChoice>()
  const [selectedModel, setSelectedModel] = createSignal<ModelChoice>()
  const [modelMenuOpen, setModelMenuOpen] = createSignal(false)
  const [menuOpen, setMenuOpen] = createSignal(false)
  const [alwaysOnTop, setAlwaysOnTop] = createSignal(true)
  // PMT [261231]: 草稿状态下打开面板时不自动跳回最近会话。
  const [drafting, setDrafting] = createSignal(false)
  // PMT [270102]: 是否跟随底部；用户上滚离底后不再自动滚动，避免刷新消息时跳回底部。
  const [followBottom, setFollowBottom] = createSignal(true)
  // PMT [270102]: 小窗时间线折叠状态按 part key 记录用户手动展开/收起。
  const [expandedParts, setExpandedParts] = createSignal<Readonly<Record<string, boolean>>>({})
  // PMT [270102]: 运行中每秒推进时钟，驱动思考块用时实时递增。
  const [now, setNow] = createSignal(Date.now())

  const client = createMemo(() => {
    const base = url()

    if (!base) return

    return Vulkara.make({ baseUrl: base })
  })

  const activeSession = createMemo(() => sessions().find((item) => item.id === activeId()))

  const activeTitle = () => {
    if (!activeId()) return language.t("command.session.new")

    return activeSession()?.title || language.t("session.tab.session")
  }

  const setErrorFrom = (cause: unknown) => {
    setError(cause instanceof Error ? cause.message : language.t("common.requestFailed"))
  }

  const refreshSessions = async () => {
    const api = client()

    if (!api) return

    try {
      // PMT [270102]: 小窗会话在服务端按 btw 标记过滤，不再靠大 limit 捞取后前端筛选。
      const result = await api.session.list({ limit: 100, order: "desc", archived: false, btw: true })

      setSessions(result.data)

      if (!activeId() && result.data[0] && !drafting()) setActiveId(result.data[0].id)
    } catch (cause) {
      setErrorFrom(cause)
    }
  }

  // PMT [261231]: 拉取运行中会话快照，保证小窗初次显示/重连时也能立刻看到等待动画。
  const refreshActive = () => {
    const api = client()

    if (!api) return

    void api.session
      .active()
      .then((active) => setRunningIDs(new Set(Object.keys(active))))
      .catch(() => undefined)
  }

  const setRunning = (sessionID: string, running: boolean) => {
    setRunningIDs((current) => {
      if (current.has(sessionID) === running) return current

      const next = new Set(current)

      if (running) next.add(sessionID)
      else next.delete(sessionID)

      return next
    })
  }

  // PMT [261231]: 加载可用模型列表，并默认选中用户最近使用的模型。
  const refreshModels = async () => {
    const api = client()

    if (!api) return

    const directory = projects()[0]?.canonical

    const [list, recent] = await Promise.all([
      api.model.list(directory ? { location: { directory } } : undefined).then((result) => result.data),
      readRecentModel(props.platform),
    ])

    const enabled = list.filter((item) => item.enabled !== false)

    setModels(enabled)
    setRecentModel(recent)

    const fallback =
      recent && enabled.some((item) => item.id === recent.id && item.providerID === recent.providerID)
        ? recent
        : enabled[0] && { id: enabled[0].id, providerID: enabled[0].providerID }

    const session = activeSession()

    setSelectedModel(
      (current) =>
        current ??
        (session?.model ? { id: session.model.id, providerID: session.model.providerID } : fallback),
    )
  }

  const refreshProjects = async () => {
    const api = client()

    if (!api) return

    try {
      setProjects(await api.project.list())
      // PMT [261231]: 模型列表按默认工作目录加载，需在项目就绪后刷新。
      void refreshModels().catch(setErrorFrom)
    } catch (cause) {
      setErrorFrom(cause)
    }
  }

  const refreshMessages = async (sessionID = activeId()) => {
    if (!sessionID) {
      setMessages([])

      return
    }

    const api = client()

    if (!api) return

    try {
      // PMT [270102]: 最新 100 条需按 desc 拉取再反转，避免长会话只拿到最早一页。
      const result = await api.message.list({ sessionID, limit: 100, order: "desc" })

      if (activeId() !== sessionID) return

      setMessages(result.data.toReversed())
    } catch (cause) {
      setErrorFrom(cause)
    }
  }

  let messageTimer: ReturnType<typeof setTimeout> | undefined
  let sessionTimer: ReturnType<typeof setTimeout> | undefined

  const refreshMessagesSoon = () => {
    clearTimeout(messageTimer)
    messageTimer = setTimeout(() => void refreshMessages(), 120)
  }

  const refreshSessionsSoon = () => {
    clearTimeout(sessionTimer)
    sessionTimer = setTimeout(() => void refreshSessions(), 400)
  }

  onMount(() => {
    const off = props.api.onSidecarChanged((data) => setUrl(data.url))
    onCleanup(off)

    props.api
      .awaitInitialization()
      .then((data) => setUrl(data.url))
      .catch(setErrorFrom)

    // PMT [270102]: 置顶状态持久化到共享全局存储并在启动时恢复，避免重启后回到默认置顶。
    const storage = props.platform.storage?.("vulkara.global.dat")

    void Promise.resolve(storage?.getItem("mini.alwaysOnTop"))
      .then(async (raw) => {
        if (raw !== "false") return props.api.getWindowAlwaysOnTop?.()

        return props.api.setWindowAlwaysOnTop?.(false)
      })
      .then((value) => {
        if (value !== undefined) setAlwaysOnTop(value)
      })
      .catch(() => undefined)
  })

  // 主进程服务就绪/切换后加载会话与项目列表。
  createEffect(() => {
    if (!client()) return

    void refreshProjects()
    void refreshSessions()
    refreshActive()
  })

  // 切换会话后读取该会话消息。
  createEffect(() => {
    const sessionID = activeId()

    setError(undefined)
    setMessages([])
    // PMT [270102]: 切换会话时清空上一条会话留下的思考块/工具步骤展开状态。
    setExpandedParts({})
    void refreshMessages(sessionID)
  })

  // 订阅主进程 sidecar 事件流，实时刷新消息与会话列表。
  createEffect(() => {
    const api = client()

    if (!api) return

    const controller = new AbortController()

    const run = async () => {
      while (!controller.signal.aborted) {
        try {
          for await (const event of api.event.subscribe({ signal: controller.signal })) {
            if (event.type === "server.connected") {
              void refreshSessions()
              void refreshMessages()
              refreshActive()

              continue
            }

            if (!event.type.startsWith("session.")) continue

            // SAFETY: session.* events carry a sessionID in their data payload.
            const sessionID = (event.data as { sessionID?: string }).sessionID

            // PMT [261231]: 根据执行生命周期事件更新运行态，驱动等待动画显隐。
            if (event.type === "session.execution.started" && sessionID) setRunning(sessionID, true)

            if (
              (event.type === "session.execution.succeeded" ||
                event.type === "session.execution.failed" ||
                event.type === "session.execution.interrupted") &&
              sessionID
            )
              setRunning(sessionID, false)

            if (
              event.type === "session.created" ||
              event.type === "session.deleted" ||
              event.type === "session.renamed" ||
              event.type === "session.archived" ||
              event.type === "session.unarchived" ||
              event.type === "session.moved"
            )
              refreshSessionsSoon()

            if (!sessionID || sessionID === activeId()) refreshMessagesSoon()
          }
        } catch {
          if (controller.signal.aborted) return

          await new Promise((resolve) => setTimeout(resolve, 1000))
        }
      }
    }

    void run()
    onCleanup(() => controller.abort())
  })

  onCleanup(() => {
    clearTimeout(messageTimer)
    clearTimeout(sessionTimer)
  })

  const newSession = () => {
    setDrafting(true)
    setMenuOpen(false)
    setModelMenuOpen(false)
    setActiveId(undefined)
    setError(undefined)
    // PMT [270102]: 新建 btw 会话时清空输入区遗留附件。
    setAttachments([])
    // PMT [270102]: 切到新会话时恢复跟随底部。
    setFollowBottom(true)
    // PMT [261231]: 新会话默认沿用用户最近使用的模型。
    const recent = recentModel()
    const first = models()[0]

    setSelectedModel(
      recent && models().some((item) => item.id === recent.id && item.providerID === recent.providerID)
        ? recent
        : first && { id: first.id, providerID: first.providerID },
    )
    requestAnimationFrame(() => inputRef?.focus())
  }

  const choose = (id: string) => {
    setDrafting(false)
    setMenuOpen(false)
    setModelMenuOpen(false)
    setActiveId(id)
    // PMT [270102]: 切换 btw 会话时清空输入区遗留附件。
    setAttachments([])
    // PMT [270102]: 切换会话时恢复跟随底部。
    setFollowBottom(true)
  }

  // PMT [261231]: 切换已有会话时同步显示该会话当前使用的模型。
  createEffect(() => {
    const model = activeSession()?.model

    if (model) setSelectedModel({ id: model.id, providerID: model.providerID })
  })

  const pickModel = async (item: ModelItem) => {
    const choice = { id: item.id, providerID: item.providerID }
    // PMT [270102]: 记录切换前的模型，切换失败时回滚界面选择。
    const previous = selectedModel()

    setSelectedModel(choice)
    setModelMenuOpen(false)

    const api = client()
    const sessionID = activeId()

    if (!api || !sessionID) return

    try {
      // PMT [270102]: 切换模型时同样强制关闭思考档位，并以当前已选档位作为判定基准。
      await api.session.switchModel({
        sessionID,
        model: { ...choice, ...quietModelVariant(item, activeSession()?.model?.variant) },
      })
    } catch (cause) {
      setSelectedModel(previous)
      setErrorFrom(cause)
    }
  }

  const selectedModelName = () => {
    const choice = selectedModel()

    if (!choice) return language.t("dialog.model.select.title")

    return (
      models().find((item) => item.id === choice.id && item.providerID === choice.providerID)?.name ?? choice.id
    )
  }

  // PMT [270102]: Project.list 按最近活跃时间排序，首位即主窗口最近使用的项目。
  const defaultDirectory = () => projects()[0]?.canonical

  // PMT [270102]: 加入附件：图片内联为 data URL，其余文件优先引用本地路径，无路径则内联传输。
  const addFiles = async (files: File[]) => {
    for (const file of files) {
      try {
        const mime = await attachmentMime(file)
        const path = props.platform.getPathForFile?.(file)

        if (ATTACHMENT_IMAGE_MIMES.has(mime) && file.size <= MAX_INLINE_ATTACHMENT_BYTES) {
          const uri = await readAttachmentDataUrl(file)

          setAttachments((list) => [...list, { id: uuid(), name: file.name, mime, kind: "image", uri }])

          continue
        }

        if (path) {
          setAttachments((list) => [
            ...list,
            { id: uuid(), name: file.name, mime, kind: "file", uri: btwFileUri(path) },
          ])

          continue
        }

        if (file.size <= MAX_INLINE_ATTACHMENT_BYTES) {
          const uri = await readAttachmentDataUrl(file)

          setAttachments((list) => [...list, { id: uuid(), name: file.name, mime, kind: "file", uri }])

          continue
        }

        setError(language.t("common.requestFailed"))
      } catch (cause) {
        setErrorFrom(cause)
      }
    }
  }

  const pickAttachments = () => {
    const picker = props.platform.openAttachmentPickerDialog

    if (!picker) return

    void picker({ multiple: true }, async (file) => {
      await addFiles([file])

      return true
    }).catch(setErrorFrom)
  }

  const removeAttachment = (id: string) => {
    setAttachments((list) => list.filter((item) => item.id !== id))
  }

  const onPaste = (event: ClipboardEvent) => {
    const files = Array.from(event.clipboardData?.items ?? []).flatMap((item) => {
      if (item.kind !== "file") return []
      const file = item.getAsFile()

      return file ? [file] : []
    })

    // PMT [270102]: 同时读取剪贴板文本，判断是否需要保留默认的文本粘贴行为。
    const text = event.clipboardData?.getData("text/plain") ?? ""

    // PMT [270102]: 剪贴板同时含文件与文本时两者都保留，不因处理附件而丢掉文本粘贴。
    if (files.length > 0) {
      void addFiles(files)

      if (text === "") event.preventDefault()

      return
    }

    if (text !== "") return
    event.preventDefault()
    void props.platform
      .readClipboardImage?.()
      .then((image) => image && addFiles([image]))
      .catch(setErrorFrom)
  }

  const onDrop = (event: DragEvent) => {
    const files = Array.from(event.dataTransfer?.files ?? [])

    if (files.length === 0) return

    event.preventDefault()
    void addFiles(files)
  }

  const send = async () => {
    const text = input().trim()
    const pending = attachments()

    if ((!text && pending.length === 0) || sending()) return

    const api = client()

    if (!api) return

    setSending(true)
    setError(undefined)
    // PMT [270102]: 发送消息时回到跟随底部。
    setFollowBottom(true)

    let sessionID = activeId()

    try {
      if (!sessionID) {
        const directory = defaultDirectory()

        if (!directory) {
          setError(language.t("home.sessions.empty.description"))

          return
        }

        const fallback = await api.model.default({ location: { directory } }).catch(() => undefined)
        // PMT [261231]: 新会话优先使用用户选中的模型（默认最近使用模型）。
        const model = selectedModel() ?? fallback?.data

        // PMT [270102]: 从模型目录取完整信息以计算关闭思考档位。
        const modelInfo =
          models().find((item) => item.id === model?.id && item.providerID === model?.providerID) ??
          fallback?.data ??
          undefined

        const created = await api.session.create({
          location: { directory },
          // PMT [270102]: btw 新建会话强制关闭思考，并用 metadata 标记为隔离会话。
          model: model ? { id: model.id, providerID: model.providerID, ...quietModelVariant(modelInfo) } : undefined,
          metadata: btwSessionMetadata(),
        })

        sessionID = created.id
        setDrafting(false)
        setActiveId(sessionID)
      }

      // PMT [270102]: btw 面板发送前读取最新会话 metadata，按当前宽高注入提示；尺寸未变化时不重复注入。
      const latest = await api.session.get({ sessionID })

      const reminder = resolveBtwReminder({
        width: window.innerWidth,
        height: window.innerHeight,
        metadata: latest.metadata,
      })

      setInput("")
      setAttachments([])
      await api.session.prompt({
        sessionID,
        text: applyReminder(text, reminder.text),
        // PMT [270102]: 小窗附件按主 composer 的 files 结构随消息一起发送。
        files:
          pending.length > 0
            ? pending.map((attachment) => ({
                uri: attachment.uri,
                name: attachment.name,
              }))
            : undefined,
        metadata: { displayText: text },
      })

      // PMT [270102]: 提示状态与跨界面来源在发送成功后才落盘，失败重试时仍会注入。
      if (reminder.metadata)
        await api.session.update({ sessionID, metadata: reminder.metadata }).catch(() => undefined)

      const storage = props.platform.storage?.("vulkara.global.dat")

      if (storage)
        await Promise.resolve(storage.setItem(BTW_SURFACE_STORAGE_KEY, "btw")).catch(() => undefined)

      await refreshMessages(sessionID)
      refreshSessionsSoon()
    } catch (cause) {
      // PMT [270102]: 失败回滚不覆盖用户在等待期间新输入的内容。
      if (input() === "") setInput(text)

      if (attachments().length === 0) setAttachments(pending)

      setErrorFrom(cause)
    } finally {
      setSending(false)
    }
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.shiftKey) return

    if (event.isComposing) return

    event.preventDefault()
    void send()
  }

  const toggleAlwaysOnTop = async () => {
    if (!props.api.setWindowAlwaysOnTop) return

    const next = await props.api.setWindowAlwaysOnTop(!alwaysOnTop())

    setAlwaysOnTop(next)
    // PMT [270102]: 置顶切换后写入共享全局存储，下次启动继续沿用。
    void Promise.resolve(
      props.platform.storage?.("vulkara.global.dat")?.setItem("mini.alwaysOnTop", next ? "true" : "false"),
    ).catch(() => undefined)
  }

  const messageText = (message: MessageItem) => {
    // PMT [270102]: 用户消息优先显示 displayText，隐藏注入给模型的 system-reminder。
    if (message.type === "user") return displayedText(message.metadata) ?? message.text

    // PMT [270102]: assistant 正文改由时间线逐 part 渲染，这里只服务用户消息气泡。
    return ""
  }

  // PMT [270102]: 读取用户消息携带的附件，内联附件由 mime 与 base64 data 重建展示地址。
  const messageFiles = (message: MessageItem) => {
    if (message.type !== "user") return []

    return (message.files ?? []).map((file) => ({
      name: file.name ?? language.t("ui.promptInput.attachments"),
      mime: file.mime,
      uri: file.source.type === "uri" ? file.source.uri : `data:${file.mime};base64,${file.data}`,
    }))
  }

  // PMT [270102]: 纯附件消息也要显示；assistant 消息只要含思考、工具或正文 part 就进入时间线。
  const visibleMessages = createMemo(() =>
    messages().filter((message) => {
      if (message.type === "assistant")
        return message.content.some((part) => {
          if (part.type === "text") return part.text.trim() !== ""

          if (part.type === "reasoning") return part.text.trim() !== ""

          return true
        })

      return messageText(message) !== "" || messageFiles(message).length > 0
    }),
  )

  // PMT [261231]: 发送中或当前会话正在执行时显示等待动画。
  const busy = createMemo(() => {
    const sessionID = activeId()

    return sending() || (sessionID !== undefined && runningIDs().has(sessionID))
  })

  // PMT [270102]: 最后一条 assistant 消息用于判定流式思考/工具步骤及其 key。
  const lastAssistantID = createMemo(() => messages().findLast((item) => item.type === "assistant")?.id)

  // PMT [270102]: 当前运行中的思考块/工具步骤自带 spinner 时，底部不再重复显示等待动画。
  const hasLivePart = createMemo(() => {
    if (!busy()) return false
    const message = messages().findLast((item) => item.type === "assistant")

    if (!message || message.type !== "assistant" || message.time.completed !== undefined) return false

    return message.content.some((part) => {
      if (part.type === "reasoning") return part.time?.completed === undefined

      if (part.type === "tool") return part.state.status === "running" || part.state.status === "streaming"

      return false
    })
  })

  // PMT [270102]: 等待期间每秒推进时钟，只更新思考块标题里的用时文本。
  createEffect(() => {
    if (!busy()) return

    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)

    onCleanup(() => window.clearInterval(timer))
  })

  const togglePart = (key: string, open: boolean) => {
    setExpandedParts((current) => ({ ...current, [key]: open }))
  }

  // PMT [270102]: SSE 事件可能漏收结束事件，等待期间定时校对活跃会话与消息，避免一直卡在思考中。
  createEffect(() => {
    if (!busy()) return

    const timer = window.setInterval(() => {
      refreshActive()

      const sessionID = activeId()

      if (sessionID) void refreshMessages(sessionID)
    }, 2000)

    onCleanup(() => window.clearInterval(timer))
  })

  let scrollRef: HTMLDivElement | undefined
  let inputRef: HTMLTextAreaElement | undefined

  createEffect(() => {
    visibleMessages()
    // PMT [261231]: 等待动画出现时也让消息区贴底，确保状态可见。
    busy()

    // PMT [270102]: 仅在当前贴底时才跟随滚动，用户上翻后不因消息刷新跳回底部。
    if (!untrack(followBottom)) return

    requestAnimationFrame(() => scrollRef?.scrollTo({ top: scrollRef.scrollHeight }))
  })

  return (
    <div
      data-mini
      class="relative flex h-dvh w-full min-w-0 flex-col overflow-hidden bg-[var(--v2-background-bg-base)] text-[var(--v2-text-text-base)] select-none [&_textarea]:select-text"
      // PMT [270102]: 小窗支持从系统拖拽文件到窗口内作为附件。
      onDragOver={(event) => event.preventDefault()}
      onDrop={onDrop}
    >
      <header
        data-slot="mini-titlebar"
        class="relative flex h-10 shrink-0 items-center gap-1 px-2 [app-region:drag]"
      >
        {/* PMT [261231]: 标题文字区作为拖动区域，仅保留下拉箭头按钮为可点击控件。 */}
        <div class="flex h-8 min-w-0 flex-1 items-center gap-1.5 px-2 text-start text-[13px] leading-[20px] text-[var(--v2-text-text-base)]">
          <button
            type="button"
            data-slot="mini-tabs-trigger"
            aria-label={language.t("titlebar.tabs")}
            aria-expanded={menuOpen()}
            class="flex size-6 shrink-0 items-center justify-center rounded-[var(--radius-md)] text-[var(--v2-icon-icon-muted)] hover:bg-[var(--v2-overlay-simple-overlay-hover)] data-[expanded]:bg-[var(--v2-overlay-simple-overlay-pressed)] [app-region:no-drag]"
            onClick={() => setMenuOpen((open) => !open)}
          >
            <Icon name="chevron-down" size="small" class="shrink-0" />
          </button>
          <span class="min-w-0 flex-1 truncate">{activeTitle()}</span>
        </div>
        <IconButton
          variant="ghost-muted"
          size="large"
          icon={<Icon name="plus" />}
          data-action="mini-new-session"
          title={language.t("command.session.new")}
          aria-label={language.t("command.session.new")}
          class="[app-region:no-drag]"
          onClick={newSession}
        />
        <IconButton
          variant="ghost-muted"
          size="large"
          icon={
            <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
              <path d="M9.9 1.8a.6.6 0 0 1 .85 0l3.45 3.45a.6.6 0 0 1 0 .85l-1.3 1.3a.6.6 0 0 1-.7.1l-2.15 2.15.35 2.05a.6.6 0 0 1-.17.55l-.6.6a.6.6 0 0 1-.85 0L5.5 9.6l-3.1 3.1a.5.5 0 0 1-.7-.7l3.1-3.1-2.25-2.25a.6.6 0 0 1 0-.85l.6-.6a.6.6 0 0 1 .55-.16l2.05.34 2.15-2.15a.6.6 0 0 1 .1-.7l1.3-1.3Z" />
            </svg>
          }
          data-action="mini-toggle-pin"
          aria-pressed={alwaysOnTop()}
          title={language.t(alwaysOnTop() ? "common.unpin" : "common.pin")}
          aria-label={language.t(alwaysOnTop() ? "common.unpin" : "common.pin")}
          state={alwaysOnTop() ? "pressed" : undefined}
          class="[app-region:no-drag]"
          classList={{ "opacity-50": !alwaysOnTop() }}
          onClick={() => void toggleAlwaysOnTop()}
        />
        <IconButton
          variant="ghost-muted"
          size="large"
          icon={<Icon name="minus" />}
          data-action="mini-minimize"
          title={language.t("desktop.menu.minimize")}
          aria-label={language.t("desktop.menu.minimize")}
          class="[app-region:no-drag]"
          onClick={() => void props.api.minimizeWindow?.()}
        />
        <IconButton
          variant="ghost-muted"
          size="large"
          icon={<Icon name="outline-xmark" />}
          data-action="mini-close"
          title={language.t("desktop.menu.closeWindow")}
          aria-label={language.t("desktop.menu.closeWindow")}
          class="[app-region:no-drag]"
          onClick={() => void props.api.closeWindow?.()}
        />
        {/* PMT [261231]: 标题栏底部加一根分隔线。 */}
        <div
          data-slot="mini-titlebar-divider"
          class="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-[var(--v2-border-border-muted)]"
        />
        <Show when={menuOpen()}>
          <div
            data-slot="mini-tabs-menu"
            class="absolute inset-x-2 top-[calc(100%+4px)] flex max-h-[320px] flex-col gap-0.5 overflow-y-auto rounded-[var(--radius-popover)] bg-[var(--v2-material-surface-strong)] p-1 shadow-[var(--v2-elevation-floating)] [backdrop-filter:var(--v2-material-blur-thick)] [app-region:no-drag]"
            style={{ "z-index": "var(--layer-dropdown)" }}
          >
            <Show
              when={sessions().length > 0}
              fallback={
                <div class="px-2 py-2 text-[13px] leading-[20px] text-[var(--v2-text-text-muted)]">
                  {language.t("home.sessions.empty")}
                </div>
              }
            >
              <For each={sessions()}>
                {(item) => (
                  <button
                    type="button"
                    data-slot="mini-tab-item"
                    data-active={item.id === activeId() ? "" : undefined}
                    class="flex h-[30px] w-full shrink-0 items-center gap-2 rounded-[var(--radius-md)] px-2 text-start text-[13px] leading-[20px] text-[var(--v2-text-text-muted)] hover:bg-[var(--v2-overlay-simple-overlay-hover)] data-[active]:bg-[var(--v2-overlay-simple-overlay-hover)] data-[active]:text-[var(--v2-text-text-base)]"
                    onClick={() => choose(item.id)}
                  >
                    <span class="min-w-0 flex-1 truncate">{item.title || language.t("session.tab.session")}</span>
                  </button>
                )}
              </For>
            </Show>
          </div>
        </Show>
      </header>

      {/* PMT [261231]: 消息区上下边缘渐隐，滚动内容在标题栏与输入区之间柔和过渡。 */}
      <main
        ref={scrollRef}
        class="min-h-0 flex-1 overflow-y-auto px-4 py-4"
        // PMT [270102]: 记录是否贴近底部，上滚离底后暂停自动跟随。
        onScroll={(event) => {
          const el = event.currentTarget

          setFollowBottom(el.scrollHeight - el.scrollTop - el.clientHeight <= 24)
        }}
        style={{
          "mask-image": "linear-gradient(to bottom, transparent 0, black 16px, black calc(100% - 16px), transparent 100%)",
          "-webkit-mask-image":
            "linear-gradient(to bottom, transparent 0, black 16px, black calc(100% - 16px), transparent 100%)",
        }}
      >
        <Show
          when={visibleMessages().length > 0}
          fallback={
            <div class="flex h-full items-center justify-center px-4 text-center text-[13px] leading-[20px] text-[var(--v2-text-text-muted)]">
              {language.t("session.new.welcome.subtitle")}
            </div>
          }
        >
          {/* PMT [270102]: 按消息索引渲染并按 part 索引更新，流式刷新不重建已挂载的消息 DOM。 */}
          <Index each={visibleMessages()}>
            {(message) => (
              <div class="mb-3 flex min-w-0 last:mb-0" classList={{ "justify-end": message().type === "user" }}>
                <Show
                  when={message().type === "user"}
                  fallback={
                    <MiniAssistantMessage
                      message={message}
                      lastAssistantID={lastAssistantID}
                      busy={busy}
                      now={now}
                      expanded={expandedParts}
                      onToggle={togglePart}
                    />
                  }
                >
                  <div
                    class="max-w-[85%] min-w-0 break-words text-[13px] leading-[20px]"
                    classList={{
                      "rounded-[var(--radius-lg)] bg-[var(--v2-background-bg-layer-02)] px-3 py-2 shadow-[inset_0_0_0_0.5px_var(--v2-border-border-muted)]":
                        message().type === "user",
                    }}
                  >
                    {/* PMT [270102]: 用户消息附件以图片缩略图或文件标签展示。 */}
                    <Show when={messageFiles(message()).length > 0}>
                      <div class="mb-1.5 flex flex-wrap gap-1.5 last:mb-0">
                        <For each={messageFiles(message())}>
                          {(file) => (
                            <Show
                              when={file.mime.startsWith("image/") && file.uri.startsWith("data:")}
                              fallback={
                                <span class="flex h-7 max-w-[180px] items-center gap-1 rounded-[var(--radius-md)] bg-[var(--v2-background-bg-layer-02)] px-2 text-[12px] leading-[16px] text-[var(--v2-text-text-muted)]">
                                  <Icon name="file-document" size="small" class="shrink-0" />
                                  <span class="min-w-0 truncate">{file.name}</span>
                                </span>
                              }
                            >
                              <img
                                src={file.uri}
                                alt={file.name}
                                class="max-h-32 max-w-full rounded-[var(--radius-md)] object-cover"
                              />
                            </Show>
                          )}
                        </For>
                      </div>
                    </Show>
                    <Show when={messageText(message()) !== ""}>
                      {/* PMT [261231]: 小窗消息接入主客户端共享的 Markdown 渲染组件，代码块/列表按原样式呈现。 */}
                      <Markdown text={messageText(message())} cacheKey={`${message().id}:user`} />
                    </Show>
                  </div>
                </Show>
              </div>
            )}
          </Index>
        </Show>
        {/* PMT [261231]: 等待回复时展示设计系统的 AI 活动点阵动画与状态文案。 */}
        {/* PMT [270102]: 思考块或工具步骤已显示运行态时不再重复展示底部等待动画。 */}
        <Show when={busy() && !hasLivePart()}>
          <div
            role="status"
            data-slot="mini-running"
            class="flex items-center gap-1.5 text-[12px] leading-[18px] text-[var(--v2-text-text-muted)]"
          >
            <Spinner width={16} height={16} state={sending() ? "loading" : "working"} class="shrink-0" />
            <span>{language.t("ui.sessionTurn.status.thinking")}</span>
          </div>
        </Show>
      </main>

      <footer class="shrink-0 px-3 pb-3 pt-2">
        <Show when={error()}>
          <div role="alert" class="mb-2 line-clamp-2 text-[12px] leading-[16px] text-[var(--v2-state-fg-danger)]">
            {error()}
          </div>
        </Show>
        {/* PMT [261231]: 模型选择按钮，默认显示用户最近使用的模型。 */}
        <div class="relative mb-1.5 flex min-w-0 items-center">
          <button
            type="button"
            data-action="mini-model"
            aria-expanded={modelMenuOpen()}
            aria-label={language.t("dialog.model.select.title")}
            title={language.t("dialog.model.select.title")}
            class="flex h-7 max-w-full items-center gap-1 rounded-[var(--radius-md)] px-1.5 text-[12px] leading-[18px] text-[var(--v2-text-text-muted)] hover:bg-[var(--v2-overlay-simple-overlay-hover)] data-[expanded]:bg-[var(--v2-overlay-simple-overlay-pressed)]"
            onClick={() => setModelMenuOpen((open) => !open)}
          >
            <span class="min-w-0 truncate">{selectedModelName()}</span>
            <Icon name="chevron-down" size="small" class="shrink-0" />
          </button>
          <Show when={modelMenuOpen()}>
            <div
              data-slot="mini-model-menu"
              class="absolute bottom-[calc(100%+4px)] left-0 flex max-h-[260px] w-full flex-col gap-0.5 overflow-y-auto rounded-[var(--radius-popover)] bg-[var(--v2-material-surface-strong)] p-1 shadow-[var(--v2-elevation-floating)] [backdrop-filter:var(--v2-material-blur-thick)]"
              style={{ "z-index": "var(--layer-dropdown)" }}
            >
              <Show
                when={models().length > 0}
                fallback={
                  <div class="px-2 py-2 text-[13px] leading-[20px] text-[var(--v2-text-text-muted)]">
                    {language.t("dialog.model.empty")}
                  </div>
                }
              >
                <For each={models()}>
                  {(item) => (
                    <button
                      type="button"
                      data-slot="mini-model-item"
                      data-active={
                        item.id === selectedModel()?.id && item.providerID === selectedModel()?.providerID
                          ? ""
                          : undefined
                      }
                      class="flex h-[30px] w-full shrink-0 items-center gap-2 rounded-[var(--radius-md)] px-2 text-start text-[13px] leading-[20px] text-[var(--v2-text-text-muted)] hover:bg-[var(--v2-overlay-simple-overlay-hover)] data-[active]:bg-[var(--v2-overlay-simple-overlay-hover)] data-[active]:text-[var(--v2-text-text-base)]"
                      onClick={() => void pickModel(item)}
                    >
                      <span class="min-w-0 flex-1 truncate">{item.name}</span>
                    </button>
                  )}
                </For>
              </Show>
            </div>
          </Show>
        </div>
        {/* PMT [261231]: 小窗输入框不用胶囊，改回圆角矩形。 */}
        <div class="rounded-[var(--radius-lg)] bg-[var(--v2-background-bg-layer-02)] p-2 shadow-[inset_0_0_0_0.5px_var(--v2-border-border-muted)] focus-within:shadow-[inset_0_0_0_1px_var(--v2-border-border-focus)]">
          {/* PMT [270102]: 已选附件在输入框上方展示，可逐个移除。 */}
          <Show when={attachments().length > 0}>
            <div data-slot="mini-attachments" class="mb-1.5 flex gap-1.5 overflow-x-auto pb-0.5">
              <For each={attachments()}>
                {(attachment) => (
                  <div class="relative shrink-0">
                    <Show
                      when={attachment.kind === "image"}
                      fallback={
                        <span class="flex h-8 max-w-[180px] items-center gap-1 rounded-[var(--radius-md)] bg-[var(--v2-background-bg-layer-02)] px-2 pe-6 text-[12px] leading-[16px] text-[var(--v2-text-text-muted)] shadow-[inset_0_0_0_0.5px_var(--v2-border-border-muted)]">
                          <Icon name="file-document" size="small" class="shrink-0" />
                          <span class="min-w-0 truncate">{attachment.name}</span>
                        </span>
                      }
                    >
                      <img
                        src={attachment.uri}
                        alt={attachment.name}
                        class="size-12 rounded-[var(--radius-md)] object-cover shadow-[inset_0_0_0_0.5px_var(--v2-border-border-muted)]"
                      />
                    </Show>
                    <button
                      type="button"
                      data-action="mini-attachment-remove"
                      aria-label={language.t("ui.promptInput.removeAttachment")}
                      title={language.t("ui.promptInput.removeAttachment")}
                      class="absolute right-0.5 top-0.5 flex size-4 items-center justify-center rounded-[var(--radius-pill)] bg-[var(--v2-material-surface-strong)] text-[var(--v2-icon-icon-muted)] hover:text-[var(--v2-icon-icon-base)]"
                      onClick={() => removeAttachment(attachment.id)}
                    >
                      <Icon name="outline-xmark" size="small" class="size-3" />
                    </button>
                  </div>
                )}
              </For>
            </div>
          </Show>
          <div class="flex items-end gap-2">
            <IconButton
              variant="ghost-muted"
              size="large"
              icon={<Icon name="plus" />}
              data-action="mini-attach"
              aria-label={language.t("ui.promptInput.add")}
              title={language.t("ui.promptInput.attachments")}
              class="shrink-0 [app-region:no-drag]"
              onClick={pickAttachments}
            />
            <textarea
              ref={inputRef}
              rows={1}
              value={input()}
              // PMT [270102]: 小窗没有命令与上下文弹层，占位文案不再提示 / 和 @。
              placeholder={language.t("ui.promptInput.placeholder.plain")}
              // PMT [270102]: 输入框无障碍标签使用提示词标签，不再误用标签页文案。
              aria-label={language.t("ui.promptInput.label")}
              class="max-h-[120px] min-h-[24px] flex-1 resize-none bg-transparent px-1 py-1 text-[14px] leading-[20px] text-[var(--v2-text-text-base)] outline-none placeholder:text-[var(--v2-text-text-faint)] [field-sizing:content]"
              onInput={(event) => setInput(event.currentTarget.value)}
              onKeyDown={onKeyDown}
              // PMT [270102]: 小窗支持粘贴图片或文件为附件，纯文本保持普通输入。
              onPaste={onPaste}
            />
            <IconButton
              variant="submit"
              size="large"
              icon={<Icon name="arrow-up" />}
              data-action="mini-send"
              aria-label={language.t("session.queue.send")}
              title={language.t("session.queue.send")}
              disabled={sending() || (!input().trim() && attachments().length === 0)}
              class="shrink-0 rounded-[var(--radius-pill)] [app-region:no-drag]"
              onClick={() => void send()}
            />
          </div>
        </div>
      </footer>
    </div>
  )
}
