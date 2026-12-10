import type { ModelInfo, SessionMessageAssistant, SessionMessageInfo } from "../promise"

// Mirrors `SessionModelRequest.outputLimit`, which client code cannot import.
const WINDOW_HEADROOM = 0.01
const OUTPUT_TOKEN_MAX = 256_000
const OUTPUT_TOKEN_FALLBACK = 32_000
const OUTPUT_TOKEN_MIN = 1_024

/**
 * The assistant step whose tokens fill the context window now: the latest one after the last completed
 * compaction and before the revert boundary. Every client shows context usage from this step, so the TUI
 * and the desktop app agree on it.
 */
export function lastAssistantWithUsage(messages: ReadonlyArray<SessionMessageInfo>, boundary?: string) {
  const boundaryIndex = boundary ? messages.findIndex((message) => message.id === boundary) : -1

  if (boundary && boundaryIndex === -1) return undefined
  const end = boundaryIndex === -1 ? messages.length : boundaryIndex

  const compactionIndex = messages.findLastIndex(
    (message, index) => message.type === "compaction" && message.status === "completed" && index < end,
  )

  return messages.findLast(
    (message, index): message is SessionMessageAssistant & { tokens: NonNullable<SessionMessageAssistant["tokens"]> } =>
      message.type === "assistant" && message.tokens !== undefined && index > compactionIndex && index < end,
  )
}

/**
 * The context window every client draws: the latest measured step's prompt, against the limit of the model that
 * measured it.
 *
 * The limit belongs to the step, not to the Session's currently selected model: after a model switch the previous
 * prompt must not be divided by a window it was never measured against, which is how occupancy used to pass 100%.
 * Compaction and revert boundaries come from the same step, and the reply reserve is fitted the way the runner fits
 * it, so the ring, the composer card and the context panel cannot disagree.
 */
export function contextUsage(
  messages: ReadonlyArray<SessionMessageInfo>,
  models: ReadonlyArray<ModelInfo> | undefined,
  boundary?: string,
) {
  const message = lastAssistantWithUsage(messages, boundary)

  if (!message) return
  const measured = message.tokens.input + message.tokens.cache.read + message.tokens.cache.write

  if (measured <= 0) return
  const model = models?.findLast(
    (item) =>
      item.providerID === message.model.providerID && item.id === message.model.id && item.status !== "deprecated",
  )
  const limit = model?.limit.context

  if (!model || !limit || limit <= 0) return

  // A provider that bills several message iterations (server-side compaction) reports more input than the window
  // held; the excess is spend, not occupancy.
  const used = Math.min(measured, limit)
  const requested = Math.min(model.limit.output > 0 ? model.limit.output : OUTPUT_TOKEN_FALLBACK, OUTPUT_TOKEN_MAX)
  const room = Math.floor(limit * (1 - WINDOW_HEADROOM)) - measured
  // The reply keeps the model's allowance, fitted to the room the prompt leaves, as the runner fits it.
  const output = Math.min(Math.min(requested, limit), Math.max(limit - used, 0), Math.max(OUTPUT_TOKEN_MIN, room))

  return {
    message,
    used,
    limit,
    percent: Math.round((used / limit) * 100),
    output,
    safety: limit - used - output,
  }
}
