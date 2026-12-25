import type { Context } from "@vulkara/vkx/gui"
import { Option, Schema } from "effect"
import { startCapture } from "./audio.js"
import type { VoiceCapture } from "./audio.js"
import { SpeakerBridge } from "./ipc.js"
import type { UsageEntry } from "./ipc.js"
import { createStreamView } from "./stream.js"
import type { StreamView } from "./stream.js"

export const MIC_ICON = `<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="5.7" y="1.5" width="4.6" height="7.8" rx="2.3" fill="currentColor"/><path d="M3.3 7.3a4.7 4.7 0 0 0 9.4 0M8 12v2.3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`

/** 声波条高度：与设计稿一致。 */
const BAR_HEIGHT = 76
/** 退出后等待声波收起、输入框复原的时长。 */
const EXIT_MS = 400
/** 发送前把最终修正文本留在字幕上展示的时长。 */
const FINAL_PREVIEW_MS = 220
/** 发送时字幕退场的动画时长，与样式里的 speaker-send-out 对齐。 */
const SEND_OUT_MS = 180
/** 发送前统一做一次最终修正与把关：不带上下文，把口语文本整理成一句通顺的话，并拦下误发。 */
const FINAL_SYSTEM = `你是语音输入的整理与把关助手。用户会发来一段语音识别得到的口语文本，里面可能有大量口头禅、重复、停顿、犹豫、自我纠正和没有实际意义的思考碎片。
请完成两件事：
1. 删除所有口头禅、语气词、停顿词、重复、自我纠正和与最终意思无关的内容，用最简洁的方式整理成一句通顺、可以直接发给 AI 助手的话；补上标点，不改数字、专有名词和语言，不增删信息，不加解释、引号或前缀。
2. 判断是否值得发送：如果内容只是在测试（如"测试一下"）、要求忽略这句话、纯语气词或复读同一个词、明显误触、没有明确意图和意义，就判定为不发送。
只输出严格 JSON，不要代码块和多余文字：
{"send":true,"text":"整理后的话"}
或
{"send":false,"text":""}`
/** 备用通道调用模型时的 token 预算。 */
const CHAT_BUDGET = 1000
/** 模型迟迟不回就退回本地清理后的文本发送，不拖住语音输入。 */
const FINALIZE_TIMEOUT = 8000
/** 字幕/提示默认文案。 */
const SENT_LABEL = "已发送 · 继续聆听"
/** 当前会话模型引用的形状，用于在 provider 内换小模型时保留 variant。 */
type SessionModel = { readonly id: string; readonly providerID: string; readonly variant?: string | undefined }
/** 本地部署的 provider 才可能用零成本模型。 */
const LOCAL_PROVIDER = /local|ollama|lmstudio|vllm/i
/**
 * 启动语音前测速用的短提示词、单模型超时和最多测试的模型数：用接近实际整理任务的短句测耗时，
 * 避免“短回复很快、长文本很慢”的模型误胜，同时保持 token 消耗很低。
 */
const PROBE_PROMPT = "整理成一句通顺的话：呃那个，然后我们下午三点开会。"
const PROBE_TIMEOUT = 3000
const MAX_PROBE_MODELS = 6
/** 测速优先覆盖命名上就偏快的模型；当前会话模型始终包含在候选中。 */
const FAST_NAME = /flash|mini|lite|fast|haiku|highspeed|instant|turbo/i

const Message = Schema.Struct({
  type: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
})
const decodeMessage = Schema.decodeUnknownOption(Schema.fromJsonString(Message))
const Verdict = Schema.Struct({ send: Schema.Boolean, text: Schema.String })
const decodeVerdict = Schema.decodeUnknownOption(Schema.fromJsonString(Verdict))

interface VoiceSession {
  readonly form: HTMLElement
  close(): void
}

/** 一次模型调用的用量。 */
interface CallStat {
  readonly kind: "finalize"
  readonly model: string
  readonly ok: boolean
  readonly input: number
  readonly output: number
  readonly ms: number
}

/** 一句已识别完成的原文；只有发送前才会统一调用一次模型做最终修正。 */
interface Segment {
  text: string
}

let active: VoiceSession | undefined
/** 因切到非会话页而暂停时记住 ctx；回到会话页后自动恢复聆听。按 Esc 退出会清除。 */
let resumeOnReturn: Context | undefined

/** 插件卸载或窗口关闭时调用：放弃当前语音输入并复原输入框。 */
export function cancelVoice() {
  resumeOnReturn = undefined
  active?.close()
}

/** 点击麦克风：开始一段持续聆听，只有 Esc 才会退出。 */
export function toggleVoice(ctx: Context, button: HTMLElement) {
  const form = button.closest<HTMLElement>('form[data-component="composer"]')
  if (!form || active) return
  resumeOnReturn = undefined
  void begin(ctx, form, button)
}

/** 当前画面上唯一可见的会话层里的 composer。 */
function currentComposer(): HTMLElement | undefined {
  for (const layer of document.querySelectorAll<HTMLElement>("[data-session-layer]")) {
    if (layer.style.getPropertyValue("content-visibility") !== "visible") continue
    const form = layer.querySelector<HTMLElement>('form[data-component="composer"]')
    if (form) return form
  }
  return undefined
}

/** 从其他页面切回会话页时，若音频输入并未被用户按 Esc 结束，就自动重新开启。 */
export function resumeVoice(ctx: Context) {
  if (active || resumeOnReturn !== ctx || !ctx.screen.current()) return
  const form = currentComposer()
  const button = form?.querySelector<HTMLElement>('[data-action="speaker-mic"]')
  if (!form || !button) return
  resumeOnReturn = undefined
  void begin(ctx, form, button)
}

function joinText(head: string, tail: string): string {
  if (!head) return tail
  if (!tail) return head
  const space = /[A-Za-z0-9]$/.test(head) && /^[A-Za-z0-9]/.test(tail) ? " " : ""
  return head + space + tail
}

function errorMessage(cause: unknown): string {
  if (cause instanceof Error) return cause.message
  return String(cause)
}

/** 给一次模型调用加上超时，测速时不至于被某个卡住的模型拖住。 */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(`超过 ${ms}ms 未返回`)), ms)
    void promise.then(
      (value) => {
        window.clearTimeout(timer)
        resolve(value)
      },
      (cause) => {
        window.clearTimeout(timer)
        reject(cause)
      },
    )
  })
}

/** 与宿主一致的中文 token 估算：CJK 记 1，其余记 0.25。 */
function estimateTokens(text: string): number {
  let tokens = 0
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    tokens += code >= 0x2e80 && code <= 0x9fff ? 1 : 0.25
  }
  return Math.ceil(tokens)
}

function buildStage(): HTMLElement {
  const stage = document.createElement("div")
  stage.className = "speaker-stage"
  stage.dataset.stage = "listening"
  stage.innerHTML = `
    <div class="speaker-bar">
      <span class="speaker-bar-mic" aria-hidden="true">${MIC_ICON}</span>
      <canvas class="speaker-canvas"></canvas>
    </div>
    <div class="speaker-text" data-empty="true"></div>
    <div class="speaker-sent">${SENT_LABEL}</div>
  `
  return stage
}

function openSocket(base: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`${base}/ws`)
    socket.binaryType = "arraybuffer"
    const timer = window.setTimeout(() => {
      socket.close()
      reject(new Error("连接语音服务超时"))
    }, 6000)
    socket.onopen = () => {
      window.clearTimeout(timer)
      resolve(socket)
    }
    socket.onerror = () => {
      window.clearTimeout(timer)
      reject(new Error("无法连接语音服务"))
    }
  })
}

/** 模型不可用时的兜底：删掉口语填充词和整词重复，绝不把口头禅原样发出去。 */
function cleanSpeech(text: string): string {
  return text
    .replace(/(?:呃|嗯|额|唔|哎|啊)(?:[，,。！？、\s]*)/g, "")
    .replace(/(?:然后|就是|那个|这个)(?=[，,。！？、\s]|$)/g, "")
    .replace(/([\u4e00-\u9fff]{2,4})\1+/g, "$1")
    .replace(/[，,、]{2,}/g, "，")
    .replace(/^[，,、。！？\s]+|[，,、\s]+$/g, "")
    .trim()
}

/** 去掉模型可能加的包裹引号或前缀。 */
function tidyPolish(text: string): string {
  return text
    .trim()
    .replace(/^["'“”‘’「」]+|["'“”‘’「」]+$/g, "")
    .replace(/^(?:整理后|整理结果|结果|回答)[:：]\s*/, "")
    .trim()
}

/**
 * 把识别文本以 steer 直接发给当前会话。
 * 先以 steer 入队（排在任何排队消息之前），若回合正在运行立刻 interrupt：
 * resume 只唤醒 steer 输入，当前回合被掐断后新输入马上接管。
 */
async function sendText(ctx: Context, text: string): Promise<boolean> {
  const session = ctx.sessions.current()
  if (!session || !ctx.screen.current()) return false
  const api = session.server.client.session
  try {
    await api.prompt({ sessionID: session.id, text, delivery: "steer" })
    if (session.server.data.session.status(session.id) === "running") {
      await api.interrupt({ sessionID: session.id, resume: true }).catch(() => undefined)
    }
    return true
  } catch {
    return false
  }
}

async function begin(ctx: Context, initialForm: HTMLElement, initialButton: HTMLElement) {
  if (!ctx.screen.current()) {
    ctx.toast.show({ title: "语音输入需要先打开一个会话" })
    return
  }

  const stage = buildStage()
  const bar = stage.querySelector<HTMLElement>(".speaker-bar")
  const textEl = stage.querySelector<HTMLElement>(".speaker-text")
  const sentEl = stage.querySelector<HTMLElement>(".speaker-sent")
  if (!bar || !textEl || !sentEl) return

  let form = initialForm
  let button = initialButton
  let card = form.closest<HTMLElement>('[data-ui="composer"]') ?? form

  let closed = false
  let leaving = false
  let capture: VoiceCapture | undefined
  let socket: WebSocket | undefined
  let view: StreamView | undefined
  let segments: Segment[] = []
  let partial = ""
  /** 最后修正完成、发送前展示在字幕上的最终文本。 */
  let preview: string | undefined
  let sending: Promise<void> = Promise.resolve()
  let placeFrame = 0
  const bridge = ctx.main(SpeakerBridge)

  const logUsage = (entry: UsageEntry) => {
    ctx.log.write("info", "speaker usage", entry)
    void bridge.log(entry).catch(() => undefined)
  }

  const routed = ctx.sessions.current()
  const currentModel = routed ? routed.server.data.session.get(routed.id)?.model : undefined

  /**
   * 每次开始语音前并发测一遍同 provider 下的候选模型：用极短提示词测首包延迟，
   * 谁先成功返回就选谁（并发下最先返回即最快）；全部失败退回当前会话模型。
   */
  const selectModel = (session: NonNullable<typeof routed>, current: SessionModel) =>
    new Promise<SessionModel>((resolve) => {
      let decided = false
      const pick = (model: SessionModel) => {
        if (decided) return
        decided = true
        resolve(model)
      }
      const run = async () => {
        const { data } = await session.server.client.model.list()
        const usable = data.filter(
          (item) =>
            item.providerID === current.providerID &&
            item.enabled &&
            item.status === "active" &&
            (item.type === undefined || item.type === "chat") &&
            item.capabilities.input.some((name) => name.startsWith("text")) &&
            item.capabilities.output.some((name) => name.startsWith("text")) &&
            (LOCAL_PROVIDER.test(item.providerID) ||
              item.cost.length === 0 ||
              item.cost.some((cost) => cost.input > 0 || cost.output > 0)),
        )
        // 当前会话模型排第一以保证入选，其余按名称挑偏快的模型补足名额；全部并发，谁先成功返回就选谁。
        const shortlist = usable
          .filter((item) => item.id === current.id || FAST_NAME.test(item.id))
          .toSorted((a, b) => Number(b.id === current.id) - Number(a.id === current.id))
          .slice(0, MAX_PROBE_MODELS)
        if (shortlist.length === 0) return pick(current)
        let finished = 0
        for (const item of shortlist) {
          void (async () => {
            const started = performance.now()
            const model = { providerID: item.providerID, id: item.id }
            const label = `${model.providerID}/${model.id}`
            try {
              const reply = await withTimeout(
                session.server.client.experimental.generate.text({ prompt: PROBE_PROMPT, model }),
                PROBE_TIMEOUT,
              )
              pick(model)
              const ms = Math.round(performance.now() - started)
              logUsage({
                ts: Date.now(),
                kind: "probe",
                model: label,
                ok: true,
                input_tokens: estimateTokens(PROBE_PROMPT),
                output_tokens: estimateTokens(reply.text),
                ms,
                text_in: PROBE_PROMPT,
                text_out: reply.text.trim().slice(0, 120),
              })
            } catch (cause) {
              const ms = Math.round(performance.now() - started)
              logUsage({
                ts: Date.now(),
                kind: "probe",
                model: label,
                ok: false,
                input_tokens: 0,
                output_tokens: 0,
                ms,
                text_in: PROBE_PROMPT,
                text_out: errorMessage(cause).slice(0, 200),
              })
            } finally {
              finished += 1
              if (finished === shortlist.length) pick(current)
            }
          })()
        }
      }
      void run().catch(() => pick(current))
    })

  const selectedModel: Promise<SessionModel | undefined> =
    routed && currentModel ? selectModel(routed, currentModel) : Promise.resolve(currentModel)

  /** 调用一次模型并记录用量；失败也记一笔后抛出。使用启动时测速选出的最快模型。 */
  const complete = async (kind: "finalize", system: string, text: string, calls: CallStat[]) => {
    const started = performance.now()
    const session = ctx.sessions.current()
    const model = session?.server.data.session.get(session.id)?.model
    const prompt = ["System:", system.trim(), "", "User:", text].join("\n")
    // 切到其他会话后若 provider 变了，退回当前会话模型，绝不拿启动时另一 provider 的测速结果去调用。
    const fastest = model && model.providerID === currentModel?.providerID ? await selectedModel : undefined
    const chosen = session && model ? (fastest?.providerID === model.providerID ? fastest : model) : undefined
    const label = chosen ? `${chosen.providerID}/${chosen.id}` : "default"
    try {
      let reply: string
      if (session && chosen) {
        const result = await session.server.client.experimental.generate.text({ prompt, model: chosen })
        reply = result.text.trim()
      } else {
        const result = await ctx.chat.complete({
          system,
          messages: [{ role: "user", content: text }],
          budget: CHAT_BUDGET,
          small: false,
        })
        reply = result.text.trim()
      }
      const ms = Math.round(performance.now() - started)
      const input = estimateTokens(prompt)
      const output = estimateTokens(reply)
      calls.push({ kind, model: label, ok: true, input, output, ms })
      logUsage({
        ts: Date.now(),
        kind,
        model: label,
        ok: true,
        input_tokens: input,
        output_tokens: output,
        ms,
        text_in: text,
        text_out: reply,
      })
      return reply
    } catch (cause) {
      const ms = Math.round(performance.now() - started)
      calls.push({ kind, model: label, ok: false, input: 0, output: 0, ms })
      logUsage({
        ts: Date.now(),
        kind,
        model: label,
        ok: false,
        input_tokens: 0,
        output_tokens: 0,
        ms,
        text_in: text,
        text_out: errorMessage(cause),
      })
      throw cause
    }
  }

  const merged = () => {
    if (preview !== undefined) return preview
    const head = segments.map((segment) => segment.text).reduce(joinText, "")
    return joinText(head, partial).trim()
  }

  const flashSent = (label = SENT_LABEL) => {
    sentEl.textContent = label
    sentEl.classList.remove("show")
    void sentEl.offsetWidth
    sentEl.classList.add("show")
  }

  /** 发送前唯一一次模型调用：整理成通顺的一句并判断是否值得发送；失败或超时退回本地清理后照常发送。 */
  const finalize = (text: string, calls: CallStat[]): Promise<{ send: boolean; text: string }> => {
    const request = complete("finalize", FINAL_SYSTEM, text, calls)
      .then((reply) => {
        const raw = reply
          .trim()
          .replace(/^```(?:json)?\s*|\s*```$/g, "")
          .trim()
        const verdict = Option.getOrUndefined(decodeVerdict(raw))
        if (!verdict) return undefined
        const clean = tidyPolish(verdict.text)
        return verdict.send && clean ? { send: true, text: clean } : { send: false, text: "" }
      })
      .catch(() => undefined)
    const fallback = { send: true, text: cleanSpeech(text) || text }
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => resolve(fallback), FINALIZE_TIMEOUT)
      void request.then((value) => {
        window.clearTimeout(timer)
        resolve(value ?? fallback)
      })
    })
  }

  const showText = (replay = false) => {
    const value = merged()
    if (value) sentEl.classList.remove("show")
    if (view) {
      view.setText(value, replay)
      return
    }
    textEl.textContent = value
    textEl.dataset.empty = value ? "false" : "true"
  }

  let batchID = 0

  /** 把当前累积的原文发出去并清空，录音与流继续保持。不做实时修正，只在发送前统一调用一次模型。 */
  const flushPending = () => {
    if (leaving) return sending
    if (segments.length === 0 && !partial) return sending
    // 每个批次记住序号：最终修正期间可能又说了下一句，旧批次不能覆盖新句的字幕或动画。
    const myBatch = ++batchID
    const batch = segments
    const tail = partial
    segments = []
    partial = ""
    const text = joinText(batch.map((segment) => segment.text).reduce(joinText, ""), tail).trim()
    // 保留当前字幕继续显示，不让它在最终修正回来前先消失再出现。
    preview = text || undefined
    showText()
    sending = sending.then(async () => {
      if (!text || leaving) return
      const finalCalls: CallStat[] = []
      const verdict = await finalize(text, finalCalls)
      const sum = (pick: (call: CallStat) => number) =>
        finalCalls.reduce((total, call) => total + pick(call), 0)
      logUsage({
        ts: Date.now(),
        kind: "utterance",
        model: "total",
        ok: verdict.send,
        input_tokens: sum((call) => call.input),
        output_tokens: sum((call) => call.output),
        ms: sum((call) => call.ms),
        text_in: text,
        text_out: verdict.text,
        calls: finalCalls.length,
        polish_calls: 0,
        finalize_calls: finalCalls.length,
      })
      if (leaving) return
      // 只有最新一段语音才接管字幕与发送动画；后续批次或新语音已经接管显示时不覆盖。
      const latest = myBatch === batchID && segments.length === 0 && !partial
      if (!verdict.send) {
        if (!latest) return
        preview = undefined
        showText()
        flashSent("已忽略 · 继续聆听")
        return
      }
      if (latest) {
        // 最终修正文本原地逐字飞入，停一小会儿让人看清，再淡出并发送。
        preview = verdict.text
        showText(true)
        await new Promise((resolve) => window.setTimeout(resolve, FINAL_PREVIEW_MS))
        if (leaving) {
          preview = undefined
          return
        }
      }
      const fading = latest && myBatch === batchID && segments.length === 0 && !partial
      if (fading) {
        textEl.dataset.sending = "true"
        bar.classList.add("sent")
      }
      const fadeStart = performance.now()
      const sent = await sendText(ctx, verdict.text)
      if (sent) {
        if (!fading) return
        // 发送成功：等淡出动画结束再清空字幕，之后保持干净等下一句。
        const remaining = Math.max(0, SEND_OUT_MS - (performance.now() - fadeStart))
        window.setTimeout(() => {
          if (leaving || myBatch !== batchID) return
          preview = undefined
          textEl.dataset.sending = "false"
          bar.classList.remove("sent")
          showText()
        }, remaining)
        return
      }
      if (fading) {
        textEl.dataset.sending = "false"
        bar.classList.remove("sent")
      }
      segments.unshift({ text: verdict.text })
      if (!leaving) {
        showText()
        ctx.toast.show({ title: "语音已识别，但未能发送", description: verdict.text, variant: "error" })
      }
    })
    return sending
  }

  const onSocketMessage = (event: MessageEvent) => {
    if (typeof event.data !== "string") return
    const message = Option.getOrUndefined(decodeMessage(event.data))
    if (!message) return
    if (message.type === "partial") {
      const text = message.text?.trim() ?? ""
      if (!text) return
      preview = undefined
      textEl.dataset.sending = "false"
      bar.classList.remove("sent")
      partial = text
      showText()
      return
    }
    if (message.type === "final") {
      const text = message.text?.trim() ?? ""
      preview = undefined
      textEl.dataset.sending = "false"
      bar.classList.remove("sent")
      partial = ""
      // 识别结束（VAD 已确认静默）立刻排队准备发送；发送前统一修正一次。
      if (text) segments.push({ text })
      showText()
      if (!leaving) void flushPending()
      return
    }
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return
    event.preventDefault()
    event.stopPropagation()
    close()
  }
  window.addEventListener("keydown", onKeyDown, true)

  /** 跟随当前会话的 composer：旧输入框恢复文字输入，新输入框直接就位为语音态，不重播溶解动画。 */
  const follow = (nextForm: HTMLElement) => {
    const nextCard = nextForm.closest<HTMLElement>('[data-ui="composer"]') ?? nextForm
    if (nextCard !== card) {
      card.classList.remove("speaker-card", "speaker-dissolve")
      card = nextCard
      card.classList.add("speaker-instant", "speaker-card", "speaker-dissolve")
      void card.offsetWidth
      card.classList.remove("speaker-instant")
    }
    form = nextForm
    const nextButton = form.querySelector<HTMLElement>('[data-action="speaker-mic"]')
    if (nextButton && nextButton !== button) {
      button.dataset.busy = "false"
      button.removeAttribute("aria-busy")
      button = nextButton
      button.dataset.busy = "true"
      button.setAttribute("aria-busy", "true")
    }
  }

  /** 声波条跟着当前会话输入框的位置走；离开会话页就关闭，回来由 resumeVoice 自动恢复。 */
  const place = () => {
    if (!ctx.screen.current()) {
      resumeOnReturn = ctx
      close(true)
      return false
    }
    const nextForm = currentComposer()
    // 会话切换的过渡帧新 composer 还没挂载，先保持，不要中断语音。
    if (!nextForm) return true
    follow(nextForm)
    const rect = form.getBoundingClientRect()
    if (rect.width < 1) return true
    stage.style.left = `${rect.left}px`
    stage.style.top = `${rect.top + rect.height / 2 - BAR_HEIGHT / 2}px`
    stage.style.width = `${rect.width}px`
    return true
  }

  const placeLoop = () => {
    placeFrame = 0
    if (closed) return
    if (!place()) {
      close()
      return
    }
    placeFrame = requestAnimationFrame(placeLoop)
  }

  /** 结束本次聆听；keepResume 为 true 表示只是离开会话页，回来时自动恢复。 */
  const close = (keepResume = false) => {
    if (closed) return
    closed = true
    leaving = true
    if (!keepResume) resumeOnReturn = undefined
    if (active === session) active = undefined
    cancelAnimationFrame(placeFrame)
    placeFrame = 0
    window.removeEventListener("keydown", onKeyDown, true)
    capture?.stop()
    capture = undefined
    socket?.close()
    socket = undefined
    // 波形保留最后一帧随声波条一起淡出。
    view?.dispose()
    view = undefined
    for (const item of document.querySelectorAll<HTMLElement>(".speaker-card, .speaker-dissolve")) {
      item.classList.remove("speaker-card", "speaker-dissolve")
    }
    for (const item of document.querySelectorAll<HTMLElement>('[data-action="speaker-mic"][data-busy="true"]')) {
      item.dataset.busy = "false"
      item.removeAttribute("aria-busy")
    }
    bar.classList.remove("live")
    bar.classList.add("closing")
    textEl.dataset.empty = "true"
    sentEl.classList.remove("show")
    window.setTimeout(() => {
      stage.remove()
    }, EXIT_MS)
  }

  // 输入框卡片溶解，声波条从中间向两侧展开。
  document.body.append(stage)
  const session: VoiceSession = { form, close }
  active = session
  place()
  placeFrame = requestAnimationFrame(placeLoop)
  card.classList.add("speaker-card")
  void card.offsetWidth
  card.classList.add("speaker-dissolve")
  void bar.offsetWidth
  bar.classList.add("live")
  button.dataset.busy = "true"
  button.setAttribute("aria-busy", "true")
  form.querySelector<HTMLElement>('[contenteditable="true"]')?.blur()

  try {
    const status = await bridge.ensure()
    if (closed) return
    if (status.phase !== "ready" || !status.url) {
      throw new Error(status.error || "语音模型尚未就绪")
    }
    textEl.textContent = "正在连接…"
    textEl.dataset.empty = "false"

    const [captureResult, socketResult] = await Promise.allSettled([
      startCapture((frame) => {
        // worklet 每帧单独 slice 一份，buffer 恰好是这 512 个样本。
        if (socket?.readyState === WebSocket.OPEN) socket.send(frame.buffer as ArrayBuffer)
      }),
      openSocket(status.url),
    ])
    if (closed) {
      if (captureResult.status === "fulfilled") captureResult.value.stop()
      if (socketResult.status === "fulfilled") socketResult.value.close()
      return
    }
    if (captureResult.status === "fulfilled") capture = captureResult.value
    if (socketResult.status === "fulfilled") socket = socketResult.value
    if (!capture || !socket) {
      const reason =
        captureResult.status === "rejected"
          ? captureResult.reason
          : socketResult.status === "rejected"
            ? socketResult.reason
            : new Error("无法开启语音输入")
      throw reason
    }

    socket.onmessage = onSocketMessage
    view = createStreamView(stage, capture.analyser)
    view.setStage("listening")
    view.setText(merged())
  } catch (cause) {
    if (!closed) {
      close()
      ctx.toast.show({ title: "语音输入不可用", description: errorMessage(cause), variant: "error" })
    }
  }
}
