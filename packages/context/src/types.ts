// PMT ISSUE [261227]: 上下文模块只依赖结构化窄类型描述消息、内容、工具与模型窗口；core/ai 传入真实对象即可结构兼容，避免 context 反向依赖 ai 的重运行时。

/** The model's token window, matching `Model.Info["limit"]` structurally. */
export interface ContextLimit {
  readonly context: number
  readonly input?: number
  readonly output: number
}

/** The shape `Media.Asset` exposes to the context budget rules. */
export interface ContextMediaAsset {
  readonly mediaType: string
  readonly source:
    | { readonly type: "base64"; readonly data: string }
    | { readonly type: "bytes"; readonly data: Uint8Array }
    | { readonly type: "url" }
    | { readonly type: "ref" }
}

export interface ContextMediaPart {
  readonly type: "media"
  readonly media: ContextMediaAsset
  readonly filename?: string
}

export interface ContextToolResultPart {
  readonly type: "tool-result"
  readonly result: { readonly type: string; readonly value: unknown }
}

export interface ContextTextPart {
  readonly type: "text"
  readonly text: string
}

export interface ContextReasoningPart {
  readonly type: "reasoning"
  readonly text: string
}

export interface ContextToolCallPart {
  readonly type: "tool-call"
  readonly name: string
  readonly input: unknown
}

export interface ContextCompactionPart {
  readonly type: "compaction"
  readonly text?: string | null
}

export interface ContextEffortPart {
  readonly type: "effort"
}

/** The subset of AI content parts the context rules read. */
export type ContextContentPart =
  | ContextTextPart
  | ContextMediaPart
  | ContextToolResultPart
  | ContextReasoningPart
  | ContextToolCallPart
  | ContextCompactionPart
  | ContextEffortPart

/** The role/content shape shared by every AI message; `id` stays optional for structural compatibility. */
export interface ContextMessage {
  readonly id?: string
  readonly role: string
  readonly content: ReadonlyArray<ContextContentPart>
}

/** A tool declaration as the request and estimator see it. */
export interface ContextToolEntry {
  readonly type: "tool" | "namespace"
  readonly name: string
  readonly description?: string
  readonly inputSchema?: unknown
  readonly tools?: ReadonlyArray<ContextToolEntry>
}

export interface ContextSystemPart {
  readonly type: "text"
  readonly text: string
  readonly metadata?: Readonly<Record<string, unknown>>
}

/** The prompt size shape: measured by the provider at the latest response, estimated for text since. */
export interface TokenEstimate {
  readonly measured: number
  readonly estimated: number
}
