// PMT ISSUE [261227]: 把请求装配规则（输出预算、冻结系统段组装、运行时通知追加、来源元数据读取）从 core/session/model-request 收进统一上下文模块。
export * as Request from "./request.js"

import { Option, Schema } from "effect"
import { frozenSourceKey, joinRendered, rendered, renderNotices, type VolatilePart } from "./assemble.js"
import { Rendered } from "./report.js"
import type { ContextLimit, ContextSystemPart } from "./types.js"

// Used when the catalog has no output limit for the model.
const OUTPUT_TOKEN_FALLBACK = 32_000
// No reply needs more, however much the model allows.
const OUTPUT_TOKEN_MAX = 256_000
// Prompt text is estimated at about 4 characters per token, which can run low on dense text such as code.
const ESTIMATE_ERROR = 0.15
// Share of the window a turn leaves unused when its output limit is fitted to the room left. Providers count a few
// tokens more than we do (chat template, tool schemas), and strict ones reject input plus output past the window.
// Compaction sizes its summary against its own reserve instead.
export const WINDOW_HEADROOM = 0.01
// Never ask for less; only reachable with automatic compaction off, since it keeps the window from filling this far.
const OUTPUT_TOKEN_MIN = 1_024

/** The default output limit: the catalog limit, fitted to the room the prompt leaves in the context window. */
export const outputLimit = (
  limit: ContextLimit,
  inputTokens?: { readonly measured: number; readonly estimated: number },
  headroom = 0,
) => {
  const requested = Math.min(limit.output > 0 ? limit.output : OUTPUT_TOKEN_FALLBACK, OUTPUT_TOKEN_MAX)
  if (inputTokens === undefined || limit.context <= 0) return requested
  const room =
    Math.floor(limit.context * (1 - headroom)) - inputTokens.measured - Math.ceil(inputTokens.estimated * (1 + ESTIMATE_ERROR))
  return Math.min(requested, Math.max(OUTPUT_TOKEN_MIN, room))
}

export interface RenderedSource {
  readonly key: string
  readonly text: string
  readonly parts?: ReadonlyArray<{ readonly name: string; readonly text: string }>
}

export type ContextSystemPartial = ContextSystemPart & {
  readonly metadata?: Readonly<Record<string, unknown>>
}

const ContextMetadata = Schema.Struct({
  context: Schema.Struct({ sources: Schema.Array(Rendered) }),
})

const withContext = (part: ContextSystemPartial, sources: ReadonlyArray<Rendered>): ContextSystemPartial => ({
  ...part,
  metadata: {
    ...part.metadata,
    context: { sources },
  },
})

/**
 * The frozen volatile parts followed by the epoch-frozen baseline, in cache order.
 *
 * Nothing that changes while an epoch runs may enter this array: the provider caches the longest common
 * prefix, so a runtime change here invalidates every cached token behind it. Runtime changes reach the
 * model as appended notices (`withNotices`), never as a new system part.
 */
export const assembleSystem = (
  parts: ReadonlyArray<VolatilePart>,
  initial: ReadonlyArray<RenderedSource>,
): Array<ContextSystemPartial> =>
  [
    // The Project's and Session's instructions sit before the baseline: both are stable, while the baseline carries
    // the date and environment that change and would otherwise invalidate the cached prefix behind them.
    ...parts.map((part) =>
      withContext(
        { type: "text", text: part.text },
        [rendered({ key: frozenSourceKey(part.kind), text: part.text })],
      ),
    ),
    withContext(
      {
        type: "text",
        text: joinRendered(initial),
        metadata: { experimental: { instructions: initial } },
      },
      initial.map((source) => rendered({ key: source.key, text: source.text, items: source.parts })),
    ),
  ].filter((part) => part.text.length > 0)

/**
 * Appends runtime instruction notices to the conversation tail instead of the system prefix.
 *
 * The prefix is the provider's cache key, so a notice inside it invalidates every cached token behind the
 * point it was spliced in. A notice states that a frozen source changed; appending it keeps the prefix
 * byte-identical while still telling the model the new value. Each notice is self-contained under its key,
 * so the model reads the newest statement for that key rather than reconstructing a diff.
 */
export const withNotices = <M>(
  messages: ReadonlyArray<M>,
  notices: ReadonlyArray<{ readonly key: string; readonly text: string; readonly seq?: number }>,
  createUser: (text: string) => M,
): ReadonlyArray<M> => {
  if (notices.length === 0) return messages
  // Append only. A notice must never edit a message the provider may already have cached: rewriting one
  // byte inside an earlier message invalidates every cached token behind it. The runner writes the same
  // text durably at this same position, so the next Step reads an identical tail and its prefix still matches.
  return [...messages, createUser(renderNotices(notices))]
}

/** What the finished request injected ahead of the conversation, for the transcript. */
export const contextSources = (system: ReadonlyArray<{ readonly metadata?: unknown }>): Array<Rendered> =>
  system.flatMap((part) => {
    const sources = Option.getOrUndefined(Schema.decodeUnknownOption(ContextMetadata)(part.metadata))?.context.sources
    return sources ? [...sources] : []
  })

/** Context a hook injected outside the system prefix, reported by the hook event for the transcript. */
export const hookContextSources = (
  injected:
    | ReadonlyArray<{
        readonly key: string
        readonly text: string
        readonly items?: ReadonlyArray<{ readonly name: string; readonly text: string }>
      }>
    | undefined,
): Array<Rendered> => (injected ?? []).map(rendered)
