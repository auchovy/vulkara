import type { ContextEntry, ToolDecl } from "./entry.js"
import type { BumpReason } from "./snapshot.js"

/** provider 无关的中立消息；parts 携带来源标注，审计可按段归属。 */
export interface PlanMessage {
  readonly role: "system" | "user" | "assistant"
  readonly parts: ReadonlyArray<ContextEntry>
}

/** 段用量。段只有两个：冻结的 system 与只追加的 messages。 */
export interface ScopeUsage {
  readonly scope: "system" | "messages"
  readonly bytes: number
  readonly sources: ReadonlyArray<string>
}

/** 每次装配的审计输出：提示词实验的验证面。 */
export interface Audit {
  readonly scopes: ReadonlyArray<ScopeUsage>
  readonly epoch: number
  readonly prefixVersion: number
  readonly bumpReason: BumpReason
  /** 待结算账本条数：advance/compaction 的收益预览。 */
  readonly journalPending: number
}

export interface RequestPlan {
  readonly system: ReadonlyArray<ContextEntry>
  readonly tools: ReadonlyArray<ToolDecl>
  readonly messages: ReadonlyArray<PlanMessage>
  readonly audit: Audit
}
