const STEP_OPEN = "<|STEP|>"
const STEP_CLOSE = "</|STEP|>"

/** 模型有时会把标签写成 Markdown 行内代码或强调，如 `` `<|STEP|>标题</|STEP|>` ``。 */
const WRAPPER = /^(?:`+|\*{1,2}|_{1,2})/

export type ParsedStepTitle = {
  readonly title?: string
  readonly text: string
}

/**
 * 解析 assistant 正文第一行的 `<|STEP|>短标题</|STEP|>`。流式阶段遇到尚未闭合的标记先隐藏，
 * 拿到标题后再一并返回标题与正文；完整文本里没有闭合标记时保持原样，避免吞掉内容。
 * 标签外允许包一层 Markdown 行内代码或强调，解析后一并剥掉。
 */
export function parseStepTitle(raw: string, streaming: boolean): ParsedStepTitle {
  const start = raw.trimStart()

  if (start === "") return { text: streaming ? "" : raw }

  const wrapper = WRAPPER.exec(start)?.[0] ?? ""
  const inner = start.slice(wrapper.length)

  if (inner.startsWith(STEP_OPEN)) {
    const close = inner.indexOf(STEP_CLOSE, STEP_OPEN.length)
    if (close < 0) return streaming ? { text: "" } : { text: raw }

    const title = inner.slice(STEP_OPEN.length, close).trim().replace(/\s+/g, " ")
    const after = inner.slice(close + STEP_CLOSE.length)
    const body = (wrapper !== "" && after.startsWith(wrapper) ? after.slice(wrapper.length) : after).trimStart()

    return title === "" ? { text: body } : { title, text: body }
  }

  if (streaming) {
    if (STEP_OPEN.startsWith(start)) return { text: "" }
    if (wrapper !== "" && (inner === "" || STEP_OPEN.startsWith(inner))) return { text: "" }
  }

  return { text: raw }
}
