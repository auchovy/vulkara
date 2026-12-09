/**
 * 内核的统一内容单元。core 侧 adapter 负责把领域对象翻译到这里；source 进审计。
 *
 * 段由写入通道决定，不由条目自己声明：进 `system` 的走冻结，进 `messages` 的只追加。
 */
export interface ContextEntry {
  readonly id: string
  readonly text: string
  readonly source: string
}

/** 能力声明。schema 以序列化文本驻留，便于字节级漂移检测。 */
export interface ToolDecl {
  readonly name: string
  readonly source: string
  readonly schemaJson: string
}

/** 状态声明：替换式语义，同一 key 至多一条生效。 */
export interface StateClaim {
  readonly key: string
  readonly text: string
  readonly source: string
}

/** 动态描述（日期、环境变化）：热变更，不进历史快照。 */
export type DynamicFacts = ReadonlyArray<ContextEntry>

/** 记忆注入：memory 子系统检索产出，命中即携带、transient。 */
export type MemoryInjection = ReadonlyArray<ContextEntry>

/** 本轮问答输入。轮末由 core 转为 durable 条目进历史，内核不负责。 */
export interface TurnInput {
  readonly role: "user" | "synthetic"
  readonly content: ReadonlyArray<ContextEntry>
}

/** 账本条目：冻结段源变化的观测记录，absorb 时结算。 */
export interface JournalEntry {
  readonly key: string
  readonly observedAt: number
  readonly render: string
  /** 观测时刻的值身份；undefined 表示该源此刻不存在（卸载/删除）。折叠靠它判净变化。 */
  readonly value: string | undefined
}

/** compaction 版本推进时的历史折叠参数（epoch 时钟拨动的唯一载体）。 */
export interface HistoryFold {
  readonly summary: ContextEntry
  readonly keepFromSeq: number
  readonly kept: ReadonlyArray<ContextEntry>
}
