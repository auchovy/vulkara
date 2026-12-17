const STEP_TITLE_LIMIT = 32

const STEP_TITLE_OPEN = "<step>"

const STEP_TITLE_CLOSE = "</step>"

export type ParsedStepTitle = {
  readonly title?: string
  readonly text: string
}

const isMultiline = (title: string) => /[\r\n]/.test(title)

const isOverlong = (title: string) => [...title].length > STEP_TITLE_LIMIT

/**
 * Reads the model-written step title that opens an assistant step's first visible text. A valid title is a
 * single short line inside `<step>…</step>`; malformed markup drops its tags while keeping the title and body
 * visible, and ordinary text passes through untouched.
 */
export function parseStepTitle(text: string): ParsedStepTitle {
  const trimmed = text.trimStart()

  if (!trimmed.startsWith(STEP_TITLE_OPEN)) return { text }

  const close = trimmed.indexOf(STEP_TITLE_CLOSE, STEP_TITLE_OPEN.length)

  if (close < 0) return { text: trimmed.slice(STEP_TITLE_OPEN.length).trimStart() }

  const title = trimmed.slice(STEP_TITLE_OPEN.length, close).trim()
  const body = trimmed.slice(close + STEP_TITLE_CLOSE.length).trimStart()

  if (!title || isMultiline(title) || isOverlong(title))
    return { text: [title, body].filter(Boolean).join("\n") }

  return { title, text: body }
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
  const raw: string[] = []

  // After the closing tag, leading whitespace before the body is markup separation, and once the body starts the
  // rest of the block passes through unchanged.
  const body = (chunk: string, separator = "") => {
    const start = chunk.search(/\S/)

    if (start < 0) return ""

    phase = "pass"

    return `${separator}${chunk.slice(start)}`
  }

  const passUntilClose = (chunk: string) => {
    buffer += chunk
    const close = buffer.indexOf(STEP_TITLE_CLOSE)

    if (close >= 0) {
      const text = buffer.slice(0, close) + buffer.slice(close + STEP_TITLE_CLOSE.length)
      buffer = ""
      phase = "pass"

      return text
    }

    const keep = partialCloseLength(buffer)
    const text = buffer.slice(0, buffer.length - keep)
    buffer = buffer.slice(buffer.length - keep)

    return text
  }

  const pushTitle = (): StepTitleChunk => {
    const close = buffer.indexOf(STEP_TITLE_CLOSE)

    if (close >= 0) {
      const rawTitle = buffer.slice(0, close)
      const rest = buffer.slice(close + STEP_TITLE_CLOSE.length)
      const title = rawTitle.trim()
      buffer = ""

      if (!title) {
        phase = "body"

        return { text: body(rest) }
      }

      if (!isMultiline(title) && !isOverlong(title)) {
        phase = "body"

        return { text: body(rest), title }
      }

      // A malformed title drops its tags and keeps both lines, matching the settled parse.
      const start = rest.search(/\S/)

      if (start < 0) {
        phase = "malformed-body"

        return { text: title }
      }

      phase = "pass"

      return { text: `${title}\n${rest.slice(start)}` }
    }

    const keep = partialCloseLength(buffer)
    const safe = buffer.slice(0, buffer.length - keep)
    const title = safe.trim()

    if (isMultiline(title) || isOverlong(title)) {
      const text = safe.trimStart()
      buffer = buffer.slice(buffer.length - keep)
      phase = "malformed-open"

      return { text }
    }

    return { text: "" }
  }

  const push = (chunk: string): StepTitleChunk => {
    if (!chunk) return { text: "" }

    raw.push(chunk)

    switch (phase) {
      case "pass":
        return { text: chunk }
      case "malformed-open":
        return { text: passUntilClose(chunk) }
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

        return pushTitle()
      case "prefix": {
        buffer += chunk
        const trimmed = buffer.trimStart()

        if (!trimmed) return { text: "" }

        if (STEP_TITLE_OPEN.startsWith(trimmed)) return { text: "" }

        if (trimmed.startsWith(STEP_TITLE_OPEN)) {
          buffer = trimmed.slice(STEP_TITLE_OPEN.length)
          phase = "title"

          return pushTitle()
        }

        phase = "pass"
        const text = buffer
        buffer = ""

        return { text }
      }
    }
  }

  const finish = (fullText?: string) => parseStepTitle(fullText ?? raw.join(""))

  return { push, finish }
}
