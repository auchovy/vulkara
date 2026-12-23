const STEP_OPEN = "<|STEP|>"
const STEP_CLOSE = "</|STEP|>"

export type ParsedStepTitle = {
  readonly title?: string
  readonly text: string
}

/**
 * 解析 assistant 正文第一行的 `<|STEP|>短标题</|STEP|>`。流式阶段遇到尚未闭合的标记先隐藏，
 * 拿到标题后再一并返回标题与正文；完整文本里没有闭合标记时保持原样，避免吞掉内容。
 */
export function parseStepTitle(raw: string, streaming: boolean): ParsedStepTitle {
  const start = raw.trimStart()

  if (start === "") return { text: streaming ? "" : raw }

  if (start.startsWith(STEP_OPEN)) {
    const close = start.indexOf(STEP_CLOSE, STEP_OPEN.length)
    if (close < 0) return streaming ? { text: "" } : { text: raw }

    const title = start.slice(STEP_OPEN.length, close).trim().replace(/\s+/g, " ")
    const text = start.slice(close + STEP_CLOSE.length).trimStart()

    return title === "" ? { text } : { title, text }
  }

  if (streaming && STEP_OPEN.startsWith(start)) return { text: "" }

  return { text: raw }
}
