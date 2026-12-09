/**
 * 通用执行引擎：读模板 + 档案 + 本次请求，按步骤交给登记的操作执行。
 * 这里不做任何页面判断——判断全在 YAML 和操作模块里；只有三种硬信号会打断执行并上报。
 */
import { BrowserRuntime } from "@vulkara/core/tool/plugin/webright/browser"

import { guarded, quiet } from "./browser.js"
import { NeedsHuman, type Event } from "./model.js"
import { execute } from "./operations/index.js"
import { ensurePage } from "./session.js"

export { NeedsHuman } from "./model.js"
export type { Code, Drive, Event } from "./model.js"

type Scope = Record<string, unknown>

function resolve(value: unknown, scope: Scope): unknown {
  if (typeof value !== "string") return value
  const match = /^\$\{([^}]+)\}$/u.exec(value)
  if (!match) return value
  return match[1]!.split(".").reduce<unknown>((node, key) => (node as Scope | undefined)?.[key], scope)
}

function scopeOf(template: Scope, profile: Scope, request: Scope) {
  return { profile, request, template }
}

/** 模板步骤上的 `ask`：这个值从哪来、怎么问人。没写标签时退回步骤名。 */
type AskSpec = {
  name?: string
  label?: string
  kind?: string
  placeholder?: string
}

/** 引擎向人提的一个问题；服务端把它放进快照，页面弹框。 */
export type AskRequest = {
  step: string
  name: string
  label: string
  kind: "text" | "keywords"
  placeholder?: string
}

/**
 * 一个步骤实际要填的值。
 * 顺序：已填答案 → 模板解析出的值 → 问人。问了人还空着就直接停，
 * 因为空关键词会让 `relate` 把整张资源表都勾上，比停下来更糟。
 */
async function preparedValue(
  step: Record<string, any>,
  stepID: string,
  scope: Scope,
  input: {
    profile: Record<string, any>
    answers?: Map<string, string>
    ask?: (question: AskRequest) => Promise<string | undefined>
  },
): Promise<{ found: true; value: unknown } | { found: false }> {
  const declared = step.ask as AskSpec | undefined
  const saved = input.answers?.get(stepID)
  const resolved = resolve(step.value, scope)
  if (saved !== undefined && saved.trim() !== "")
    return { found: true, value: answerValue(declared, saved, input.profile) }
  if (declared === undefined || !absent(resolved)) return { found: true, value: resolved }
  if (input.ask === undefined) return { found: true, value: resolved }
  const text = await input.ask({
    step: stepID,
    name: String(declared.name ?? stepID),
    label: String(declared.label ?? step.name ?? stepID),
    kind: declared.kind === "keywords" ? "keywords" : "text",
    placeholder: typeof declared.placeholder === "string" ? declared.placeholder : undefined,
  })
  if (text === undefined) return { found: false }
  return { found: true, value: answerValue(declared, text, input.profile) }
}

/** 关键词答案和页面请求里的 resources 结构保持一致，`relate` 两种来源都能吃。 */
function answerValue(declared: AskSpec | undefined, text: string, profile: Record<string, any>) {
  if (declared?.kind !== "keywords") return text
  return {
    matchLogic: typeof profile.resources?.matchLogic === "string" ? profile.resources.matchLogic : "or",
    match: splitKeywords(text).map((keyword) => ({ column: "资源名称", op: "包含", keyword })),
  }
}

export function splitKeywords(text: string): string[] {
  return text
    .split(/[、,，\n]/u)
    .map((keyword) => keyword.trim())
    .filter((keyword) => keyword.length > 0)
}

/** 空值判定：页面没给、档案没填、关键词解析出空数组，都算缺。 */
function absent(value: unknown): boolean {
  if (value === undefined || value === null) return true
  if (typeof value === "string") return value.trim() === ""
  if (Array.isArray(value)) return value.length === 0
  return false
}

const RETRY_BUDGET_MS = 15_000
const RETRY_INTERVAL_MS = 300

/**
 * 页面控件是异步渲染的，同一个步骤可能在第一次执行时还找不到锚点。
 * 只重试「还没动过页面」的定位失败：弹窗已经开了、行已经开始删了，
 * 再跑一遍只会叠出第二份，所以按控制类型和失败明细判断能不能重来。
 */
function retryable(control: string | undefined, error: NeedsHuman) {
  const detail = (error.detail ?? {}) as Record<string, unknown>
  switch (control) {
    case "input":
    case "radio":
    case "checkbox":
    case "richText":
    case "treeSelect":
    case "pageSize":
    case "button":
      return true
    case "openTodo":
      // 只有列表还没出来可以重来；已经点进详情页后再导航会多开一张单。
      return "tab" in detail || "list" in detail || detail["title"] === false
    case "tableForm":
      // 弹窗打开前的缺控件可以重来；已经开始筛选/回填后重跑会多选一份。
      return "tableForm" in detail || "button" in detail || "modal" in detail
    default:
      return false
  }
}

async function attempt<T>(run: () => Promise<T>, allow: (error: unknown) => boolean, signal?: AbortSignal): Promise<T> {
  const deadline = Date.now() + RETRY_BUDGET_MS
  for (;;) {
    try {
      return await run()
    } catch (error) {
      if (signal?.aborted || !allow(error) || Date.now() >= deadline) throw error
      await new Promise((done) => setTimeout(done, RETRY_INTERVAL_MS))
    }
  }
}

export async function run(input: {
  template: Record<string, any>
  profile: Record<string, any>
  request: Record<string, any>
  options?: Record<string, unknown>
  /** 用户按下停止。只能在两个步骤之间生效：正在执行的 Playwright 动作会跑完。 */
  signal?: AbortSignal
  emit?: (event: Event) => void
  /** 用户之前填过的值，按步骤 id 取；固化流程把它带回来。 */
  answers?: Map<string, string>
  /** 缺参数时问人。返回 undefined 表示用户停止，引擎按 stopped 退出。 */
  ask?: (question: AskRequest) => Promise<string | undefined>
}): Promise<Event[]> {
  const events: Event[] = []
  const emit = (event: Event) => {
    events.push(event)
    input.emit?.(event)
  }
  const started = Date.now()
  const scope = scopeOf(input.template, input.profile, input.request)
  const template = input.template
  emit({ t: "run.start", template: String(template.id) })

  // 浏览器归 webright 管：怎么找、要不要起、用哪个 profile，都由它决定。
  const browser = BrowserRuntime.create({ ...input.options } as never)
  const drive = guarded(browser, input.signal)
  try {
    const target = await ensurePage(template, input.profile, drive, emit).catch((error: unknown) => {
      // 进页面的过程中被叫停：这不是页面打不开。
      if (input.signal?.aborted) {
        emit({ t: "stopped" })
        return undefined
      }
      emit({
        t: "needs_human",
        id: "page",
        code: "PAGE_UNAVAILABLE",
        detail: { message: error instanceof Error ? error.message : String(error) },
      })
      return undefined
    })
    if (target === undefined) return events
    const tab = target

    // 上一次运行留下的停止标记会立刻掐断这一次的等待，进页面前先清掉。
    await browser.evaluate(tab, "window.__itsmStop = false").catch(() => {})
    // 停止时要能打断页面里正在轮询的 waitFor，而不只是两个步骤之间。这个 evaluate 排在正在等待的
    // 脚本后面执行——它在等定时器，主线程是空的——150ms 一轮的 check 很快就能看到标记。
    input.signal?.addEventListener(
      "abort",
      () => void browser.evaluate(tab, "window.__itsmStop = true").catch(() => {}),
      { once: true },
    )

    // 阶段 1 只填基本信息；guard.stopBeforeSubmit 为真时停在提交前。
    // only 用于单独重跑某个阶段（例如已经提交过，只补阶段 2）。
    const only = typeof input.options?.only === "string" ? input.options.only : undefined
    const stopBeforeSubmit = template.guard?.stopBeforeSubmit === true
    for (const stage of template.stages as Array<Record<string, any>>) {
      if (only ? stage.id !== only : stopBeforeSubmit && stage.id !== "create") continue
      for (const step of stage.steps as Array<Record<string, any>>) {
        if (input.signal?.aborted) {
          emit({ t: "stopped" })
          return events
        }
        emit({ t: "step.start", id: String(step.id) })
        const at = Date.now()
        try {
          const prepared = await preparedValue(step, String(step.id), scope, input)
          if (!prepared.found) {
            emit({ t: "stopped" })
            return events
          }
          const control = String(step.control ?? step.anchor?.control ?? "")
          const detail = await attempt(
            async () => {
              // 上一步的整表重渲染还没跑完就动手，会把页面和脚本一起拖死；重试前也再等一次。
              await quiet(drive, tab)
              if (input.signal?.aborted) throw new Error("run stopped")
              return execute(drive, tab, String(step.id), step, prepared.value)
            },
            (error) =>
              error instanceof NeedsHuman && error.code === "LOCATOR_MISMATCH" && retryable(control, error),
            input.signal,
          )
          emit({ t: "step.done", id: String(step.id), ms: Date.now() - at, detail })
        } catch (error) {
          // 停止标记让 waitFor 提前返回，脚本随后抛的错不是定位问题，按停止上报。
          if (input.signal?.aborted) {
            emit({ t: "stopped" })
            return events
          }
          if (error instanceof NeedsHuman) {
            emit({ t: "needs_human", id: error.step, code: error.code, detail: error.detail })
            return events
          }
          emit({
            t: "needs_human",
            id: String(step.id),
            code: "LOCATOR_MISMATCH",
            detail: { message: error instanceof Error ? error.message : String(error) },
          })
          return events
        }
      }
    }
    emit({ t: "done", elapsed: Date.now() - started })
    return events
  } finally {
    await browser.dispose()
  }
}
