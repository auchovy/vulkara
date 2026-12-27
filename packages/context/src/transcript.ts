// PMT ISSUE [261227]: 把历史重放里的工具输出截断与序列化规则从 core/session/recent-text 收进统一上下文模块。
export * as Transcript from "./transcript.js"

const TOOL_OUTPUT_MAX_CHARS = 1_250

export const truncateToolOutput = (value: string) => {
  if (value.length <= TOOL_OUTPUT_MAX_CHARS) return value

  // Count code points so a surrogate pair is never split.
  let end = 0
  let kept = 0
  for (const char of value) {
    if (kept === TOOL_OUTPUT_MAX_CHARS) break
    end += char.length
    kept++
  }
  if (end === value.length) return value
  return `${value.slice(0, end)}\n[truncated]`
}

export interface ToolContentItem {
  readonly type: string
  readonly text?: string
  readonly mime?: string
  readonly name?: string
}

export const serializeToolContent = (content: ReadonlyArray<ToolContentItem>) =>
  content
    .map((item) => {
      if (item.type === "text") return item.text ?? ""
      return `[Attached ${item.mime ?? ""}${item.name === undefined ? "" : `: ${item.name}`}]`
    })
    .join("\n")
