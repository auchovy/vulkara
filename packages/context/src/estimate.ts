// PMT ISSUE [261227]: 把 token 估算与请求规模估算规则从 core/util/token 和核心压缩逻辑收进统一上下文模块，作为预算与压缩的共用口径。
export * as Estimate from "./estimate.js"

import type {
  ContextContentPart,
  ContextMessage,
  ContextSystemPart,
  ContextToolEntry,
  TokenEstimate,
} from "./types.js"

export const CHARS_PER_TOKEN = 4
export const IMAGE_TOKEN_ESTIMATE = 1_500
export const PDF_TOKEN_ESTIMATE = 2_000

// PMT ISSUE [261227]: 原 core/util/token 的字符转 token 近似口径保持不变。
export const estimate = (input: string) => Math.max(0, Math.round(input.length / CHARS_PER_TOKEN))

export const estimateMedia = (mime: string) => {
  const type = mime.toLowerCase()
  if (type.startsWith("image/")) return IMAGE_TOKEN_ESTIMATE
  if (type === "application/pdf") return PDF_TOKEN_ESTIMATE
  return 0
}

// PMT ISSUE [261227]: 累计口径集中在此，压缩与上下文报告不再各自相加 measured/estimated。
export const total = (value: TokenEstimate) => value.measured + value.estimated

export const promptTokens = (tokens: {
  readonly input: number
  readonly cache: { readonly read: number; readonly write: number }
}) => tokens.input + tokens.cache.read + tokens.cache.write

const estimateContent = (part: ContextContentPart): number => {
  if (part.type === "compaction") return estimate(part.text ?? "")
  if (part.type === "effort") return 0
  if (part.type === "text" || part.type === "reasoning") return estimate(part.text)
  if (part.type === "media") return estimateMedia(part.media.mediaType)
  if (part.type === "tool-call") return estimate(part.name + (JSON.stringify(part.input) ?? ""))
  if (part.result.type === "content" && Array.isArray(part.result.value))
    return (part.result.value as ReadonlyArray<{ readonly type: string; readonly text?: string; readonly mime?: string }>).reduce(
      (sum, content) => sum + (content.type === "text" ? estimate(content.text ?? "") : estimateMedia(content.mime ?? "")),
      0,
    )
  const value = part.result.value
  return estimate(typeof value === "string" ? value : (JSON.stringify(value) ?? ""))
}

export const estimateMessage = (message: ContextMessage) =>
  message.content.reduce((sum, part) => sum + estimateContent(part), 0)

export const estimateTool = (tool: ContextToolEntry): number => {
  if (tool.type === "tool") return estimate(tool.name + (tool.description ?? "") + JSON.stringify(tool.inputSchema))
  return (
    estimate(tool.name + (tool.description ?? "")) +
    (tool.tools ?? []).reduce((sum, entry) => sum + estimateTool(entry), 0)
  )
}

// PMT ISSUE [261227]: 请求规模估算只看模型实际收到的 system/tools/messages，metadata 与本地记录不参与。
export const estimateRequest = (request: {
  readonly system: ReadonlyArray<Pick<ContextSystemPart, "text">>
  readonly tools: ReadonlyArray<ContextToolEntry>
  readonly messages: ReadonlyArray<ContextMessage>
}) =>
  request.system.reduce((sum, part) => sum + estimate(part.text), 0) +
  request.tools.reduce((sum, tool) => sum + estimateTool(tool), 0) +
  request.messages.reduce((sum, message) => sum + estimateMessage(message), 0)
