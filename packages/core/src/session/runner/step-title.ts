const STEP_TITLE_LIMIT = 32

const STEP_TITLE_OPEN = "<step>"

const STEP_TITLE_CLOSE = "</step>"

export type ParsedStepTitle = {
  readonly title?: string
  readonly text: string
}

const isMultiline = (title: string) => /[\r\n]/.test(title)

const isOverlong = (title: string) => [...title].length > STEP_TITLE_LIMIT

const isInvalidTitle = (title: string) => isMultiline(title) || isOverlong(title)

/**
 * 读取模型写在 assistant 首段可见文本开头的步骤标题。合法标题是 `<step>…</step>` 内的单行短标题；
 * 畸形标记只去掉标签并保留可见文本，普通文本原样返回。解析规则与流式状态机完全一致。
 */
export function parseStepTitle(text: string): ParsedStepTitle {
  const stream = createStepTitleStream()
  stream.push(text)
  return stream.finish()
}

export type StepTitleChunk = {
  /** Newly visible text, with step markup removed. */
  readonly text: string
  /** Present once, on the chunk that completes a valid title. */
  readonly title?: string
}

export type StepTitleStream = {
  /** Consumes the next raw provider delta and returns only what became safe to show. */
  readonly push: (chunk: string) => StepTitleChunk
  /** Finalizes the block; `fullText` overrides the deltas when the provider reports its own full value. */
  readonly finish: (fullText?: string) => ParsedStepTitle
  /** 有效标题被剥离时模型写下的原始前缀：前导空白、`<step>…</step>` 标记以及正文前的分隔空白。 */
  readonly prefix: () => string | undefined
}

/** Length of the longest non-empty suffix of `text` that could still be the start of `</step>`. */
function partialCloseLength(text: string) {
  for (let length = Math.min(STEP_TITLE_CLOSE.length - 1, text.length); length > 0; length--)
    if (text.endsWith(STEP_TITLE_CLOSE.slice(0, length))) return length

  return 0
}

/**
 * Incremental parser for streaming visible text. Ordinary text is forwarded with zero delay; while the opening
 * could still be a partial `<step>` tag or a title still needs its closing tag, only the ambiguous delta is held.
 */
export function createStepTitleStream(): StepTitleStream {
  type Phase = "prefix" | "title" | "body" | "pass" | "malformed-open" | "malformed-body"
  let phase: Phase = "prefix"
  let buffer = ""
  let text = ""
  let title: string | undefined
  let prefixHead = ""
  let rawPrefix: string | undefined

  // After the closing tag, leading whitespace before the body is markup separation, and once the body starts the
  // rest of the block passes through unchanged. For a valid title that separation is kept in the replay prefix.
  const body = (chunk: string) => {
    const start = chunk.search(/\S/)

    if (start < 0) {
      if (rawPrefix !== undefined) rawPrefix += chunk

      return ""
    }

    if (rawPrefix !== undefined) rawPrefix += chunk.slice(0, start)
    phase = "pass"

    return chunk.slice(start)
  }

  const malformed = (value: string, rest: string): StepTitleChunk => {
    const start = rest.search(/\S/)

    if (start < 0) {
      phase = "malformed-body"

      return { text: value }
    }

    phase = "pass"

    return { text: `${value}\n${rest.slice(start)}` }
  }

  const readTitle = (): StepTitleChunk => {
    const close = buffer.indexOf(STEP_TITLE_CLOSE)

    if (close >= 0) {
      const rawTitle = buffer.slice(0, close)
      const rest = buffer.slice(close + STEP_TITLE_CLOSE.length)
      buffer = ""
      const value = rawTitle.trim()

      if (!value) {
        phase = "body"

        return { text: body(rest) }
      }

      if (!isInvalidTitle(value)) {
        rawPrefix = `${prefixHead}${rawTitle}${STEP_TITLE_CLOSE}`
        phase = "body"

        return { text: body(rest), title: value }
      }

      return malformed(value, rest)
    }

    const keep = partialCloseLength(buffer)
    const safe = buffer.slice(0, buffer.length - keep)
    const value = safe.trim()

    if (!isInvalidTitle(value)) return { text: "" }

    // 标题已确定畸形：先输出确定属于标题的部分，尾部空白留给结束标签确认后再决定是否保留。
    const start = safe.length - safe.trimStart().length
    buffer = safe.slice(start + value.length) + buffer.slice(buffer.length - keep)
    phase = "malformed-open"

    return { text: value }
  }

  const readMalformed = (): StepTitleChunk => {
    const close = buffer.indexOf(STEP_TITLE_CLOSE)

    if (close >= 0) {
      const remainder = buffer.slice(0, close).trimEnd()
      const rest = buffer.slice(close + STEP_TITLE_CLOSE.length)
      buffer = ""
      const start = rest.search(/\S/)

      if (start < 0) {
        phase = "malformed-body"

        return { text: remainder }
      }

      phase = "pass"

      return { text: `${remainder}\n${rest.slice(start)}` }
    }

    const keep = partialCloseLength(buffer)
    const safe = buffer.slice(0, buffer.length - keep)
    const emitted = safe.trimEnd()
    buffer = safe.slice(emitted.length) + buffer.slice(buffer.length - keep)

    return { text: emitted }
  }

  const advance = (chunk: string): StepTitleChunk => {
    if (!chunk) return { text: "" }

    switch (phase) {
      case "pass":
        return { text: chunk }
      case "malformed-open":
        buffer += chunk

        return readMalformed()
      case "malformed-body": {
        const start = chunk.search(/\S/)

        if (start < 0) return { text: "" }

        phase = "pass"

        return { text: `\n${chunk.slice(start)}` }
      }
      case "body":
        return { text: body(chunk) }
      case "title":
        buffer += chunk

        return readTitle()
      case "prefix": {
        buffer += chunk
        const trimmed = buffer.trimStart()

        if (!trimmed) return { text: "" }

        if (STEP_TITLE_OPEN.startsWith(trimmed)) return { text: "" }

        if (trimmed.startsWith(STEP_TITLE_OPEN)) {
          prefixHead = `${buffer.slice(0, buffer.length - trimmed.length)}${STEP_TITLE_OPEN}`
          buffer = trimmed.slice(STEP_TITLE_OPEN.length)
          phase = "title"

          return readTitle()
        }

        phase = "pass"
        const output = buffer
        buffer = ""

        return { text: output }
      }
    }
  }

  const push = (chunk: string): StepTitleChunk => {
    const update = advance(chunk)
    text += update.text
    if (update.title !== undefined) title = update.title

    return update
  }

  const finish = (fullText?: string): ParsedStepTitle => {
    if (fullText !== undefined) {
      const fresh = createStepTitleStream()
      fresh.push(fullText)
      const parsed = fresh.finish()
      rawPrefix = fresh.prefix()

      return parsed
    }

    if (phase === "prefix" || phase === "malformed-open") {
      text += buffer
      buffer = ""
    } else if (phase === "title") {
      text += buffer.trimStart()
      buffer = ""
    }
    phase = "pass"

    return {
      ...(title === undefined ? {} : { title }),
      text,
    }
  }

  return { push, finish, prefix: () => rawPrefix }
}
