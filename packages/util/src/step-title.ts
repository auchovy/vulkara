const STEP_OPEN = "<|STEP|>"
const STEP_CLOSE = "</|STEP|>"
const FULLWIDTH_BAR = "｜"

/** 模型有时会把标签写成 Markdown 行内代码或强调，如 `` `<|STEP|>标题</|STEP|>` ``。 */
const WRAPPER = /^(?:`+|\*{1,2}|_{1,2})/

export type ParsedStepTitle = {
  readonly title?: string
  readonly text: string
}

const isOpenPrefix = (value: string) => value !== "" && STEP_OPEN.startsWith(value)

/** 末尾可能是尚未写完的开始标签时，流式阶段先不输出它。 */
function holdPartialOpen(value: string) {
  // PMT ISSUE [261227]: match partial opening tags after normalizing full-width bars so `<｜ST` is hidden too.
  const normalized = value.replaceAll(FULLWIDTH_BAR, "|")
  for (let length = Math.min(STEP_OPEN.length - 1, value.length); length > 0; length--)
    if (normalized.endsWith(STEP_OPEN.slice(0, length))) return value.slice(0, value.length - length)

  return value
}

/**
 * 解析 assistant 正文里的 `<|STEP|>短标题</|STEP|>` 或 `<｜STEP｜>短标题</｜STEP｜>`，不限制标签位于第一行：
 * 正文任意位置出现的标签都会从可见文本里剥掉，第一个带标题的标签成为本条消息的步骤标题。流式阶段遇到
 * 尚未闭合的标记先隐藏，拿到标题后再一并返回标题与正文；完整文本里没有闭合标记时保持原样，避免吞掉内容。
 * 位于正文开头的标签外允许包一层 Markdown 行内代码或强调，解析后一并剥掉。
 */
export function parseStepTitle(raw: string, streaming: boolean): ParsedStepTitle {
  // PMT ISSUE [261227]: accept full-width bars in `<｜STEP｜>…</｜STEP｜>` tags by normalizing them to ASCII bars
  // only for tag matching; positions stay aligned and visible text keeps its original characters.
  const normalized = raw.replaceAll(FULLWIDTH_BAR, "|")
  const start = normalized.trimStart()

  if (start === "") return { text: streaming ? "" : raw }

  // 归一化只替换字符、不改长度，这里的下标在 raw 与 normalized 上都成立。
  const leading = raw.length - raw.trimStart().length
  const leadingWrapper = WRAPPER.exec(start)?.[0] ?? ""
  const leadingOpen = leading + leadingWrapper.length
  const leadingInner = start.slice(leadingWrapper.length)

  // 流式阶段开头可能正写成包装符或标签的半个前缀，先不输出，避免标签内容先闪现再被吞掉。
  if (streaming && (leadingInner === "" || isOpenPrefix(leadingInner))) return { text: "" }

  let text = ""
  let title: string | undefined
  let cursor = 0

  while (cursor < raw.length) {
    // PMT ISSUE [261225]: step titles were only parsed at the start of assistant text, so a tag the model wrote
    // mid-message leaked into visible text and left the timeline group untitled.
    const open = normalized.indexOf(STEP_OPEN, cursor)

    if (open < 0) {
      const tail = raw.slice(cursor)
      text += streaming ? holdPartialOpen(tail) : tail
      break
    }

    const wrapped = open === leadingOpen
    const tagStart = wrapped ? leading : open
    const prefix = wrapped && text === "" ? "" : raw.slice(cursor, tagStart)
    const openingEnd = open + STEP_OPEN.length
    const lineStart = raw.lastIndexOf("\n", open - 1) + 1
    const atLineStart = open === lineStart
    const lineEnd = raw.indexOf("\n", openingEnd)
    const close = normalized.indexOf(STEP_CLOSE, openingEnd)
    // PMT ISSUE [261230]: 未闭合恢复只认行首 column 0 的标签；文中的 `<|STEP|>` 可能是正文里的示例文字，行尾截断会静默吃掉后续正文
    const unclosed = close < 0
    const recoverable = unclosed && atLineStart && lineEnd >= 0

    if (unclosed && !recoverable) {
      // 文中的未闭合标签原样保留（流式阶段先隐藏），不做行尾截断，避免把正文当标题吃掉。
      text += streaming ? prefix : raw.slice(cursor)
      break
    }

    text += prefix

    const titleEnd = unclosed ? lineEnd : close
    const candidate = raw.slice(openingEnd, titleEnd).trim().replace(/\s+/g, " ")
    if (title === undefined && candidate !== "") title = candidate

    let next = unclosed ? lineEnd + 1 : close + STEP_CLOSE.length

    if (wrapped && leadingWrapper !== "") {
      if (raw.startsWith(leadingWrapper, next)) next += leadingWrapper.length
      else if (streaming) {
        const partial = raw.slice(next)
        // 结尾的半个包装符先隐藏，等下一段确认它是否与开头配对。
        if (partial !== "" && leadingWrapper.startsWith(partial)) break
      }
    }

    const rest = raw.slice(next)
    cursor = next + (rest.length - rest.trimStart().length)
  }

  return title === undefined ? { text } : { title, text }
}
