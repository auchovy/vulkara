// PMT [261231]: 导出标签常量，供流式增量解析避免重复扫描整段文本。
export const STEP_OPEN = "<|STEP|>"
export const STEP_CLOSE = "</|STEP|>"

export type ParsedStepTitle = {
  readonly title?: string
  readonly text: string
}

/**
 * PMT [261231]: 只解析消息首行开头的 `<|STEP|>短标题</|STEP|>`；正文其他位置的标签字面量
 * 一律当普通文本，不再做行内代码/强调包裹、全角竖线、中段标签剥离或未闭合行尾截断等容错。
 */
export function parseStepTitle(raw: string, streaming: boolean): ParsedStepTitle {
  // 流式阶段首行可能还在写开始标签的前缀，先不输出，避免半截标签闪现。
  if (streaming && STEP_OPEN.startsWith(raw)) return { text: "" }

  if (!raw.startsWith(STEP_OPEN)) return { text: raw }

  const lineEnd = raw.indexOf("\n")
  const close = raw.indexOf(STEP_CLOSE, STEP_OPEN.length)

  // 标签必须完整落在首行；还没换行且未闭合时流式阶段先隐藏，其余情况按普通正文原样保留。
  if (close < 0 || (lineEnd >= 0 && close + STEP_CLOSE.length > lineEnd))
    return { text: streaming && lineEnd < 0 ? "" : raw }

  const title = raw.slice(STEP_OPEN.length, close).replace(/\s+/g, " ").trim()
  const rest = raw.slice(close + STEP_CLOSE.length)
  const text = rest.startsWith("\n") ? rest.slice(1) : rest

  return title === "" ? { text } : { title, text }
}
