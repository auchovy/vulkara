// PMT ISSUE [261227]: 把上下文快照的失效判断、版本推进与结算键规则从 core/session/context-snapshot 收进统一上下文模块，数据库读写留在 core。
export * as Snapshot from "./snapshot.js"

import { changedKeys } from "./notices.js"

export type RebuildReason = "initial" | "advance" | "compaction"

export interface StoredSnapshot {
  readonly baselineEpoch: number
  readonly agentID: string
  readonly modelID: string
  readonly pendingAdvance: boolean
  readonly version: number
  readonly reason: RebuildReason
  readonly storedAgentText?: string
  readonly storedTools: number
}

export interface LiveKeys {
  readonly baselineEpoch: number
  readonly agentID: string
  readonly modelID: string
  readonly liveAgentText?: string
  readonly liveTools: number
}

export type Resolution =
  | { readonly rebuilt: false; readonly version: number; readonly reason: RebuildReason }
  | { readonly rebuilt: true; readonly version: number; readonly reason: RebuildReason }

export const initial = { version: 1, reason: "initial" as const } as const

/**
 * A snapshot is reusable while every invalidation key holds: the instruction epoch baseline, agent,
 * model, pending advance, the agent system prompt, and stored tool declarations. A pending advance is a
 * miss; the rebake deferred by `advance` happens on the next resolve, where live parts are in hand.
 */
export const resolve = (stored: StoredSnapshot, live: LiveKeys): Resolution => {
  const agentPromptChanged =
    live.liveAgentText !== undefined &&
    stored.storedAgentText !== undefined &&
    live.liveAgentText !== stored.storedAgentText
  if (
    stored.baselineEpoch === live.baselineEpoch &&
    stored.agentID === live.agentID &&
    stored.modelID === live.modelID &&
    !stored.pendingAdvance &&
    !agentPromptChanged &&
    // Rows migrated before tools were stored hold []; rebuilding once adopts the live set.
    (stored.storedTools > 0 || live.liveTools === 0)
  )
    return { rebuilt: false, version: stored.version, reason: stored.reason }
  // A pending advance keeps the epoch key, so it joins the agent and model switches in the "advance" bucket.
  return {
    rebuilt: true,
    version: stored.version + 1,
    reason: stored.baselineEpoch !== live.baselineEpoch ? "compaction" : "advance",
  }
}

export interface AdvancePreview {
  readonly version: number
  readonly reason: RebuildReason
  readonly rebuiltAt: "pending" | "not-needed"
}

export const advancePreview = (version: number | undefined): AdvancePreview =>
  // Without a snapshot there is nothing to flag: the next resolve builds v1 lazily anyway.
  version === undefined
    ? { version: initial.version, reason: initial.reason, rebuiltAt: "not-needed" }
    : { version: version + 1, reason: "advance", rebuiltAt: "pending" }

/** Net per-key diff between the epoch baseline and the current values — the keys an advance settles. */
export const settledKeys = (
  initialValues: Readonly<Record<string, string | undefined>>,
  currentValues: Readonly<Record<string, string | undefined>>,
) => changedKeys(initialValues, currentValues)
