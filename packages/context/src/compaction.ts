// PMT ISSUE [261227]: 把压缩窗口预算、转录缩短级别、token 估算与缓存寿命规则从 core/session/compaction 收进统一上下文模块，数据库与模型调用留在 core。
export * as Compaction from "./compaction.js"

import {
  estimate,
  estimateMedia,
  estimateMessage,
  estimateRequest,
  promptTokens,
  total,
} from "./estimate.js"
import { serializeToolContent } from "./transcript.js"
import type { ContextLimit, ContextMessage, ContextToolEntry, TokenEstimate } from "./types.js"
import { outputLimit } from "./request.js"

// PMT ISSUE [261227]: 压缩预算与历史估算共用同一套 token/请求估算入口，避免 core 再保留一份实现。
export { estimate, estimateMedia, estimateMessage, estimateRequest, promptTokens, total }

/** After each "too long" rejection, the next attempt aims at this share of the first rejected request's size. */
export const SHRINK_STEPS = [0.85, 0.7, 0.5, 0.35]
// The least of the window kept free for the last reply before compaction and for the summary itself.
export const RESERVE_MIN = 16_000
/**
 * Share of the window kept free before automatic compaction. Above `RESERVE_MIN`, the margin between it and
 * `summaryRoom` absorbs a large step past the trigger, so the whole conversation still goes out unchanged and reuses
 * the cache.
 */
export const RESERVE_SHARE = 0.15
/** A common window size, assumed for the compaction request when the model's window is unknown. */
export const UNKNOWN_WINDOW = 200_000
/** A summary gets at least this much output, or the room left if less, even when the estimate margin leaves less. */
export const SUMMARY_OUTPUT_FLOOR = 32_000
/**
 * How far one exchange of a summary transcript is shortened, in the order the levels apply: whole; tool outputs cut;
 * tool outputs left out and tool inputs cut; only the user's text, cut; omitted.
 */
export const OUTPUTS_CLIPPED = 1
export const OUTPUTS_REMOVED = 2
export const USER_ONLY = 3
export const OMITTED = 4
export const TRANSCRIPT_LEVELS = [0, OUTPUTS_CLIPPED, OUTPUTS_REMOVED, USER_ONLY, OMITTED]
/** Characters kept, from the start and end, of a cut tool input, tool output, or user message. */
export const TRANSCRIPT_CLIP = 2_000
/**
 * Tokens before the ceiling at which a background summary starts. Writing one takes 30–60 s, and how far ahead to
 * start depends on conversation growth, not the window, so the lead is fixed.
 */
export const PRECOMPUTE_LEAD = 60_000
/** Prompt caches expire this long after their last use unless the model sets `cache.ttl`. */
export const CACHE_LIFETIME = 5 * 60_000
/** A background summary starts only while this much of the latest response's cache lifetime is left. */
export const CACHE_MARGIN = 30_000
/**
 * The most text a swapped-in summary keeps verbatim beside it, and the tail at which a held summary is replaced,
 * as a share of the budget.
 */
export const PRECOMPUTED_TAIL_SHARE = 0.4
/** Failed background summaries after which no new one starts until the next compaction. */
export const PRECOMPUTE_MAX_FAILURES = 2

/** Estimated text a swapped-in summary keeps verbatim: every message from `index` on. */
export const tailTokens = <M>(
  messages: ReadonlyArray<M>,
  index: number,
  toText: (message: M) => string,
) => estimate(messages.slice(index).map(toText).filter(Boolean).join("\n\n"))

export const tailLimit = (budget: number) => Math.floor(budget * PRECOMPUTED_TAIL_SHARE)

const DURATION_UNITS = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 }

/** Milliseconds a prompt cache entry lives, from a `cache.ttl` such as "5m" or "1h". */
export const cacheLifetime = (ttl: string | undefined) => {
  const match = ttl?.match(/^(\d+)(ms|s|m|h|d)$/)
  return match ? Number(match[1]) * DURATION_UNITS[match[2] as keyof typeof DURATION_UNITS] : CACHE_LIFETIME
}

/**
 * The largest request the model takes while leaving room for its reply: `RESERVE_SHARE` of the window, or
 * `RESERVE_MIN` when that is more. A summary request that must be shrunk is aimed at the same size. A window too small
 * to give up `RESERVE_MIN` keeps `RESERVE_SHARE`.
 */
export const calculateCeiling = (limit: ContextLimit, buffer: number | string | undefined) => {
  // With no window at all, only a provider rejection can limit the request.
  const window = inputWindow(limit)
  if (window <= 0) return Number.POSITIVE_INFINITY
  const tokens = typeof buffer === "string" ? Math.round((window * Number.parseFloat(buffer)) / 100) : buffer
  // A buffer that leaves no room, such as one set for a larger model, is ignored.
  if (tokens !== undefined && tokens < window) return window - tokens
  return window - Math.max(Math.floor(window * RESERVE_SHARE), window >= 2 * RESERVE_MIN ? RESERVE_MIN : 0)
}

/**
 * The largest summary request that leaves `RESERVE_MIN` of the window for the summary, or less when the request
 * cannot generate that much. Zero for an unknown window.
 */
export const summaryRoom = (limit: ContextLimit, output = RESERVE_MIN) =>
  Math.max(0, inputWindow(limit) - Math.min(RESERVE_MIN, output))

/**
 * The largest prompt the model takes, or 0 when unknown. Unknown limits are reported as 0, and an unknown input limit
 * falls back to the context window. The context window also holds the reply, so an input limit above it, as some
 * catalogs and config overrides report, cannot be used in full.
 */
export const inputWindow = (limit: ContextLimit) =>
  limit.input && limit.context ? Math.min(limit.input, limit.context) : limit.input || limit.context

/** The newest messages within `keep` tokens, from `keepID` on, are kept verbatim beside the summary. */
export const oldestToDrop = <T>(items: ReadonlyArray<T>, size: (item: T) => number, budget: number) => {
  let total = 0
  let start = items.length
  while (start > 0) {
    const next = total + size(items[start - 1]!)
    if (next > budget) break
    total = next
    start--
  }
  return start
}

/**
 * Where the retained tail starts: a user boundary so an assistant's tool calls and results stay together, the
 * latest exchange when everything fits, or all/none when only one exchange exists.
 */
export const recentStart = <M extends { readonly type: string }>(
  entries: ReadonlyArray<{ readonly message: M; readonly text: string }>,
  keep: number,
  hasRecent: boolean,
) => {
  // Drop the oldest entries until the rest fit the allowance, but always keep the newest one.
  const dropped = Math.min(
    oldestToDrop(entries, (entry) => estimate(entry.text), keep),
    entries.length - 1,
  )

  // Start at a user message so an assistant's tool calls and results stay together.
  const userBoundary = entries.findLastIndex((entry, index) => index <= dropped && entry.message.type === "user")
  if (userBoundary > 0) return userBoundary

  // Everything fits. Keep only the latest exchange rather than duplicating the whole conversation beside the summary.
  const latestUser = entries.findLastIndex((entry) => entry.message.type === "user")
  if (latestUser > 0) return latestUser

  // One exchange, nothing older. Summarize it all and keep nothing, unless a previous summary already
  // kept recent text, in which case keep everything and summarize only the summary before it.
  return hasRecent ? 0 : entries.length
}

/** One request message as transcript lines at a shortening level. Empty for what that level leaves out. */
export const flattenMessage = (message: ContextMessage, level: number) => {
  if (message.role === "system" || level === OMITTED) return ""
  if (level >= USER_ONLY && message.role !== "user") return ""
  return message.content
    .flatMap((part) => {
      if (part.type === "text") {
        if (!part.text) return []
        const text = level >= USER_ONLY ? clip(part.text) : part.text
        return [`[${message.role === "user" ? "User" : "Assistant"}]: ${text}`]
      }
      if (level >= USER_ONLY) return []
      if (part.type === "media") return [`[${part.media.mediaType} omitted]`]
      if (part.type === "reasoning") {
        // Thinking travels in requests, so the transcript carries it the same way.
        if (!part.text) return []
        if (level >= OUTPUTS_REMOVED) return ["[Assistant thinking omitted]"]
        return [`[Assistant thinking]: ${level >= OUTPUTS_CLIPPED ? clip(part.text) : part.text}`]
      }
      if (part.type === "tool-call") {
        const input = JSON.stringify(part.input) ?? ""
        return [`[Assistant tool call]: ${part.name}(${level >= OUTPUTS_REMOVED ? clip(input) : input})`]
      }
      if (part.type !== "tool-result") return []
      const result = part.result
      const label = result.type === "error" ? "Tool error" : "Tool result"
      if (level >= OUTPUTS_REMOVED) return [`[${label} omitted]`]
      const output =
        result.type === "content" && Array.isArray(result.value)
          ? serializeToolContent(
              result.value as ReadonlyArray<{ readonly type: string; readonly text?: string; readonly mime?: string; readonly name?: string }>,
            )
          : typeof result.value === "string"
            ? result.value
            : (JSON.stringify(result.value) ?? "")
      return [`[${label}]: ${level >= OUTPUTS_CLIPPED ? clip(output) : output}`]
    })
    .join("\n")
}

/** `value` cut to `TRANSCRIPT_CLIP` characters from its start and end, never splitting a surrogate pair. */
export const clip = (value: string) => {
  if (value.length <= TRANSCRIPT_CLIP) return value
  const chars = Array.from(value)
  if (chars.length <= TRANSCRIPT_CLIP) return value
  const half = TRANSCRIPT_CLIP / 2
  const omitted = chars.length - TRANSCRIPT_CLIP
  return `${chars.slice(0, half).join("")}\n[… ${omitted} characters omitted …]\n${chars.slice(-half).join("")}`
}

export interface FitRequest {
  readonly maxTokens?: number
  readonly system: ReadonlyArray<{ readonly text: string }>
  readonly tools: ReadonlyArray<ContextToolEntry>
  readonly messages: ReadonlyArray<ContextMessage>
}

/**
 * `prepare` sizes the output limit for a request of `budget` tokens, but `deliver` can send a larger one when it
 * cannot shrink the conversation further. Lower the limit to the room the request being sent leaves in the window,
 * so the input and the requested output never exceed the window by our own estimate.
 */
export const fitOutput = <R extends FitRequest>(request: R, limit: ContextLimit, size?: TokenEstimate): R => {
  const current = request.maxTokens
  if (current === undefined) return request
  const input = size ?? { measured: 0, estimated: estimateRequest(request) }
  const maxTokens = Math.min(
    current,
    Math.max(
      outputLimit(limit, input),
      Math.min(SUMMARY_OUTPUT_FLOOR, outputLimit(limit, { measured: input.measured + input.estimated, estimated: 0 })),
    ),
  )
  if (maxTokens === current) return request
  // Only maxTokens changes; the rest of the caller's request keeps its type.
  return { ...request, maxTokens } as R
}

/**
 * Another provider's count may describe a native window this model cannot replay. History then holds the original
 * messages that window stood for, which the count leaves out, so only the current provider's counts are trusted.
 */
export interface MeasuredPromptCandidate {
  readonly type: string
  readonly model?: { readonly providerID: string }
  readonly error?: unknown
  readonly tokens?: { readonly input: number; readonly cache: { readonly read: number; readonly write: number } }
}

export const hasMeasuredPrompt = (
  message: MeasuredPromptCandidate,
  model: { readonly providerID: string },
) =>
  message.type === "assistant" &&
  message.model?.providerID === model.providerID &&
  !message.error &&
  message.tokens !== undefined &&
  promptTokens(message.tokens) > 0
