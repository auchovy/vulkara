/**
 * 引擎与所有操作共用的最小类型：事件、失败码、浏览器句柄、需要人介入的异常。
 * 这里不放任何浏览器或页面逻辑，避免操作类反向依赖引擎。
 */
import type { BrowserRuntime } from "@vulkara/core/tool/plugin/webright/browser"

export type Event =
  | { t: "run.start"; template: string }
  | { t: "run.enter"; via: "reuse" | "sso" | "page" }
  | { t: "step.start"; id: string }
  | { t: "step.done"; id: string; ms: number; detail?: unknown }
  | { t: "step.skip"; id: string; why: string }
  | { t: "run.reset"; reason: string; count: number }
  | { t: "needs_human"; id: string; code: Code; detail: unknown }
  | { t: "stopped" }
  | { t: "done"; elapsed: number }

export type Code =
  | "LOCATOR_MISMATCH"
  | "FIELD_AMBIGUOUS"
  | "UNKNOWN_DIALOG"
  | "PAGE_UNAVAILABLE"
  | "NEED_LOGIN"
  | "SUBMIT_REJECTED"

export type Drive = ReturnType<typeof BrowserRuntime.create>

/** 三种硬信号之外的一切都由引擎自己吃掉。 */
export class NeedsHuman extends Error {
  constructor(
    readonly code: Code,
    readonly step: string,
    readonly detail: unknown = {},
  ) {
    super(`${code}@${step}`)
  }
}
