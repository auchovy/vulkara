const STEP_TITLE_LIMIT = 32

const STEP_TITLE_OPEN = "<step>"

const STEP_TITLE_CLOSE = "</step>"

export type ParsedStepTitle =
  | { readonly pending: true; readonly text: "" }
  | { readonly pending?: false; readonly title?: string; readonly text: string }

/**
 * Reads the model-written step title that opens an assistant message's visible text. The title must be a
 * single short line inside `<step>…</step>`: a streaming tag stays pending so the markup never flashes,
 * and a malformed title drops its tags while keeping the rest of the text visible.
 */
export function parseStepTitle(text: string, streaming = false): ParsedStepTitle {
  const trimmed = text.trimStart()

  if (!trimmed.startsWith(STEP_TITLE_OPEN)) {
    if (streaming && trimmed.length > 0 && STEP_TITLE_OPEN.startsWith(trimmed)) return { pending: true, text: "" }

    return { text }
  }

  const close = trimmed.indexOf(STEP_TITLE_CLOSE, STEP_TITLE_OPEN.length)

  if (close < 0) {
    if (streaming) return { pending: true, text: "" }

    return { text: trimmed.slice(STEP_TITLE_OPEN.length).trim() }
  }

  const title = trimmed.slice(STEP_TITLE_OPEN.length, close).trim()
  const body = trimmed.slice(close + STEP_TITLE_CLOSE.length).trim()

  if (!title || title.includes("\n") || [...title].length > STEP_TITLE_LIMIT)
    return { text: [title, body].filter(Boolean).join("\n") }

  return { title, text: body }
}
