import { codeToTokens, isSupportedLanguage, type ThemedToken } from "@pierre/highlights"
import { VulkaraTheme } from "@vulkara/ui/context/highlight-theme"

/**
 * Renders code in the composer draft: a single pair of backticks becomes an inline chip and a fenced
 * triple-backtick block becomes its own layer. Every other markdown character stays literal, so the draft
 * shows the source the user typed with only code drawn as code.
 *
 * Decoration is presentation only. The draft text is never rewritten, so the caret, selection, IME, undo,
 * paste and the mention parser keep working on plain text.
 */
type Segment = {
  kind: "fence" | "tick" | "block" | "code"
  start: number
  end: number
  content?: { start: number; end: number }
}

/** A rendered code range that later edits must not re-parse. */
type Guard = { start: number; end: number }

/** Everything the DOM already renders as code: full ranges are opaque to the parser, segments restore them. */
type FrozenPlan = { fixed: Guard[]; segments: Segment[] }

type Caret = { start: number; end: number; direction: "forward" | "backward" }

type CaretPoint = { node: Node; offset: number }

type BoundaryRange = { range: Range; beforeMarker?: HTMLElement }

/** One source-level undo step: the draft and caret as they were before an edit. */
type Snapshot = { text: string; caret: Caret | undefined }

/** The CSS Custom Highlight name for inline code. It paints only what the chip cannot wrap, for example a
 *  range that crosses a mention chip: a highlight rect is square and covers the element background, so
 *  painting a range the chip holds would erase the chip's rounded ends. */
const CODE_HIGHLIGHT = "composer-md-code"

/** Token highlights share one name per syntax colour so each unique palette entry is a single highlight. */
const TOKEN_HIGHLIGHT_PREFIX = "composer-md-"

const TOKEN_CACHE_LIMIT = 16

/** A typing pause renders the draft. Short enough to read as immediate, long enough not to churn the
 *  editable DOM on every keystroke. */
const IDLE = 150

/** Viewport-confined caret boxes come from a zero-width text node; it never belongs to the draft. */
const PLACEHOLDER = "\u200B"

export function createCodeDecoration(editor: HTMLElement) {
  let frame: number | undefined
  let idle: ReturnType<typeof setTimeout> | undefined
  let immediate: number | undefined
  let decorating = false
  let disposed = false
  let composing = false
  // Set by select-all and cleared by anything that moves the caret; a delete right after it clears the draft
  // including hidden fences.
  let selectedAll = false

  const tokenHighlights = new Set<string>()
  const tokenCache = new Map<string, ThemedToken[][]>()

  const clearPaint = () => {
    if (typeof CSS === "undefined" || !CSS.highlights) return

    CSS.highlights.delete(CODE_HIGHLIGHT)

    for (const name of tokenHighlights) CSS.highlights.delete(name)
    tokenHighlights.clear()
  }

  const paint = (text: string, segments: Segment[]) => {
    clearPaint()

    if (!text.trim()) return

    if (typeof CSS === "undefined" || !CSS.highlights) return

    const nodes = textNodes(editor)
    const ranges: Range[] = []
    const tokens = new Map<string, Range[]>()

    for (const segment of segments) {
      if (segment.kind === "code" && segment.content) {
        const range = toRange(nodes, segment.content.start, segment.content.end)

        // A chip already paints this range. A highlight paints a square rect over the element background and
        // takes no radius, so registering both refills the chip's rounded notch and splits its tint in two.
        if (range && !inChip(range)) ranges.push(range)
        continue
      }

      if (segment.kind === "block" && segment.end > segment.start)
        paintBlockTokens(text, segment, segments, nodes, tokens)
    }

    if (ranges.length > 0) CSS.highlights.set(CODE_HIGHLIGHT, new Highlight(...ranges))

    for (const [name, group] of tokens) {
      if (group.length === 0) continue

      const highlight = new Highlight()

      for (const range of group) highlight.add(range)
      CSS.highlights.set(name, highlight)
      tokenHighlights.add(name)
    }
  }

  const paintBlockTokens = (
    text: string,
    block: Segment,
    segments: Segment[],
    nodes: ReturnType<typeof textNodes>,
    groups: Map<string, Range[]>,
  ) => {
    const language = fenceLanguage(text, block, segments)

    if (!language || !isSupportedLanguage(language)) return

    const source = text.slice(block.start, block.end).replaceAll(PLACEHOLDER, "")

    if (!source.trim()) return

    const key = `${language}\u0000${source}`
    let lines = tokenCache.get(key)

    if (!lines) {
      lines = codeToTokens(source, { lang: language, theme: VulkaraTheme }).tokens

      if (tokenCache.size >= TOKEN_CACHE_LIMIT) tokenCache.delete(tokenCache.keys().next().value!)
      tokenCache.set(key, lines)
    }

    let offset = block.start

    for (const [lineIndex, line] of lines.entries()) {
      for (const token of line) {
        const end = Math.min(offset + token.content.length, block.end)
        const name = tokenHighlightName(token.color)

        if (name && end > offset) {
          const range = toRange(nodes, offset, end)

          if (range) {
            const group = groups.get(name)

            if (group) group.push(range)
            else groups.set(name, [range])
          }
        }

        offset = end
      }

      if (lineIndex < lines.length - 1) offset += 1
    }
  }

  const refreshPaint = () => {
    if (disposed) return

    const text = editor.textContent ?? ""
    paint(text, view(text))
  }

  // The text of the last rendered draft without the zero-width caret placeholders. Mutation records arrive
  // after `decorating` is clear, so this is what stops a render from scheduling the next one forever.
  let decoratedText: string | undefined

  const cleanText = () => (editor.textContent ?? "").replaceAll(PLACEHOLDER, "")

  const replaceText = (node: Text, next: string, mapOffset: (offset: number) => number) => {
    const selection = window.getSelection()
    const anchorNode = selection?.anchorNode
    const focusNode = selection?.focusNode
    const anchor = anchorNode === node ? mapOffset(selection!.anchorOffset) : undefined
    const focus = focusNode === node ? mapOffset(selection!.focusOffset) : undefined

    node.data = next

    if (anchor !== undefined && focus !== undefined) selection?.setBaseAndExtent(node, anchor, node, focus)
    else if (anchor !== undefined && focusNode) selection?.setBaseAndExtent(node, anchor, focusNode, selection.focusOffset)
    else if (focus !== undefined && anchorNode)
      selection?.setBaseAndExtent(anchorNode, selection.anchorOffset, node, focus)
  }

  const stripPlaceholders = () => {
    let stripped = false

    for (const entry of textNodes(editor)) {
      const node = entry.node

      if (!node.data.includes(PLACEHOLDER)) continue
      const previous = node.data
      replaceText(node, previous.replaceAll(PLACEHOLDER, ""), (offset) =>
        previous.slice(0, offset).replaceAll(PLACEHOLDER, "").length,
      )
      stripped = true
    }

    return stripped
  }

  // A block's opening fence line cannot take text on the same line: when an edit leaves text right
  // before its line start, finish that line so the fence stays a fence.
  const separateOpeningFence = () => {
    for (const marker of Array.from(editor.querySelectorAll<HTMLElement>("[data-md-marker-block]"))) {
      const next = nextElementSibling(marker)

      if (next?.dataset.mdCodeBlock === undefined) continue
      let previous = marker.previousSibling

      while (previous && previous.nodeType === Node.TEXT_NODE && !(previous.textContent ?? ""))
        previous = previous.previousSibling

      if (!(previous instanceof Text)) continue
      const node = previous

      if (node.data.endsWith("\n")) continue
      replaceText(node, `${node.data}\n`, (offset) => offset)
    }
  }

  // A rendered unit is frozen as a whole, markers included. Parsing only the gaps between them keeps a newly
  // typed tick or fence from pairing with an already rendered one, and keeps an old chip or block intact when
  // syntax outside it changes.
  const view = (text: string, caret?: number) => collect(text, domFrozenPlan(editor, text), caret)

  const undecorate = (restoreCaret = true) => {
    const decorated = Array.from(
      editor.querySelectorAll("[data-md-marker], [data-md-marker-block], [data-md-code-block], [data-md-code]"),
    )

    if (decorated.length === 0) return

    decoratedText = undefined
    const caret = restoreCaret ? capture(editor, true) : undefined
    decorating = true

    // Unwrap instead of replacing with a fresh text node: the text nodes keep their identity, which keeps
    // native selection and undo anchored to the same characters.
    for (const element of decorated) element.replaceWith(...Array.from(element.childNodes))
    editor.normalize()

    decorating = false

    if (caret) restore(editor, caret)
    refreshPaint()
  }

  // Rendering rewrites the editor's child nodes, which drops the browser's undo entry for the edit that came
  // before it, so Cmd/Ctrl+Z stopped working once the draft was decorated. Keep a source-level history
  // instead: each undo restores plain text, which the next render decorates again.
  let lastEditAt = 0
  const past: Snapshot[] = []
  let future: Snapshot[] = []

  // Continuous typing is one undo step, the way the browser merges it; a caret move or another kind of edit
  // starts a new one.
  const record = (mergeable: boolean) => {
    const now = performance.now()
    const continues = mergeable && past.length > 0 && now - lastEditAt < 700
    lastEditAt = now

    if (continues) return

    past.push({ text: cleanText(), caret: capture(editor, true) })

    if (past.length > 40) past.shift()
    future = []
  }

  const applySnapshot = (snapshot: Snapshot) => {
    undecorate(false)
    editor.textContent = snapshot.text
    lastEditAt = 0

    if (snapshot.caret) restore(editor, snapshot.caret)
    else {
      const at = placePoint(0, true)
      window.getSelection()?.setBaseAndExtent(at.node, at.offset, at.node, at.offset)
    }

    // The draft lives outside this element, so the controller only learns about the restore from an input event.
    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "historyUndo" }))
  }

  const undoStep = () => {
    const snapshot = past.pop()

    if (!snapshot) return

    future.push({ text: cleanText(), caret: capture(editor, true) })
    applySnapshot(snapshot)
  }

  const redoStep = () => {
    const snapshot = future.pop()

    if (!snapshot) return

    past.push({ text: cleanText(), caret: capture(editor, true) })
    applySnapshot(snapshot)
  }

  // Render from the end of the draft, so wrapping one fragment cannot move the offsets of the next one.
  const firstToLast = (a: Segment, b: Segment) => b.start - a.start

  const currentCaret = () => {
    const selection = window.getSelection()

    if (!selection?.rangeCount || !selection.isCollapsed) return
    const node = selection.anchorNode

    if (!node || !editor.contains(node)) return

    return textOffset(editor, node, selection.anchorOffset)
  }

  const decorate = () => {
    if (disposed || composing) return

    const clean = cleanText()

    // A no-op render must not strip and re-insert placeholders: that mutation would schedule the next render.
    if (decoratedText === clean) {
      if (hasDecoration()) return

      const needsDecoration =
        clean.includes("`") &&
        collect(clean, { fixed: [], segments: [] }, currentCaret()).some(
          (segment) => segment.kind === "fence" || segment.kind === "tick",
        )

      if (!needsDecoration) return
    }

    const caret = capture(editor, true)
    stripPlaceholders()
    const text = editor.textContent ?? ""
    const segments = view(text, caret?.start)
    const fences = segments.filter((segment) => segment.kind === "fence")
    const ticks = segments.filter((segment) => segment.kind === "tick")
    const blocks = segments.filter((segment) => segment.kind === "block")
    const codes = segments.filter((segment) => segment.kind === "code" && segment.content)

    if (fences.length === 0 && ticks.length === 0) {
      if (hasDecoration()) {
        undecorate(false)

        if (caret) restore(editor, caret)
        refreshPaint()
      } else if (caret) restore(editor, caret)
      decoratedText = text

      return
    }

    undecorate(false)
    decorating = true

    try {
      for (const segment of blocks.sort(firstToLast)) wrapBlock(segment)

      // Markers must collapse before the code chip is resolved: hiding a tick rewrites the text nodes,
      // and a chip range read after that can swallow the following character.
      for (const segment of fences.sort(firstToLast)) hideFence(segment)

      // Only the ticks of an inline chip are locked: they are syntax with no content, so a caret inside
      // them would type into hidden text. A fence line stays editable, or a block could never be deleted.
      for (const segment of ticks.sort(firstToLast)) hideTick(segment)

      for (const segment of codes.sort(firstToLast)) chip(segment)

      editor.normalize()

      if (caret) restore(editor, caret)
    } finally {
      decorating = false
    }

    decoratedText = text
    refreshPaint()

    function hasDecoration() {
      return editor.querySelector(
        "[data-md-marker], [data-md-marker-block], [data-md-code-block], [data-md-code]",
      ) !== null
    }

    function wrapBlock(segment: Segment) {
      const entry = locate(textNodes(editor), segment.start, segment.end)

      if (!entry) return

      const span = document.createElement("span")
      span.dataset.mdCodeBlock = ""

      // An empty block has no content to surround, so the span is inserted as a zero-width placeholder
      // that still paints the layer and keeps the caret on the body line.
      if (segment.start === segment.end) {
        const range = document.createRange()
        range.setStart(entry.from.node, entry.from.offset)
        range.collapse(true)
        range.insertNode(span)

        return
      }

      wrapRange(entry, span, text.slice(segment.start, segment.end))
    }

    function hideFence(segment: Segment) {
      const entry = locate(textNodes(editor), segment.start, segment.end)

      if (!entry) return

      const span = document.createElement("span")
      span.dataset.mdMarkerBlock = ""
      wrapRange(entry, span, text.slice(segment.start, segment.end))
    }

    function hideTick(segment: Segment) {
      const entry = locate(textNodes(editor), segment.start, segment.end)

      if (!entry) return

      const span = document.createElement("span")
      span.dataset.mdMarker = ""
      span.contentEditable = "false"
      wrapRange(entry, span, text.slice(segment.start, segment.end))
    }

    function chip(segment: Segment) {
      if (!segment.content) return

      const span = document.createElement("span")
      span.dataset.mdCode = ""

      if (segment.content.start === segment.content.end) {
        boundaryRange(segment.content.start).range.insertNode(span)

        return
      }

      const entry = locate(textNodes(editor), segment.content.start, segment.content.end)

      if (!entry) return

      wrapRange(entry, span, text.slice(segment.content.start, segment.content.end))
    }
  }

  // Moving past the first or last line of a fenced block leaves the block. When there is nothing outside it
  // in that direction, a new line is added so the caret lands somewhere visible instead of on the fence.
  const leaveBlockVertically = (direction: "up" | "down") => {
    const selection = window.getSelection()

    if (!selection?.rangeCount || !selection.isCollapsed) return false

    const node = selection.anchorNode

    if (!node || !editor.contains(node)) return false

    const caret = textOffset(editor, node, selection.anchorOffset)

    if (caret === undefined) return false

    const source = editor.textContent ?? ""

    const infos = Array.from(editor.querySelectorAll<HTMLElement>("[data-md-code-block]")).map((block) => {
      const start = elementStart(editor, block)
      const end = elementEnd(editor, block)
      const open = adjacent(block, "previous", "[data-md-marker-block]")
      let close = adjacent(block, "next", "[data-md-marker-block]")

      if (close && isOpeningFence(close)) close = undefined

      return {
        block,
        start,
        end,
        open,
        close,
        fullStart: elementStart(editor, open ?? block),
        fullEnd: elementEnd(editor, close ?? block),
      }
    })

    const found = infos.find(
      (item) => item.start !== undefined && item.end !== undefined && caret >= item.start && caret <= item.end,
    )

    if (!found) {
      // Outside a block: up on the line right below one returns to its last line, down on the line right
      // above one returns to its first line. Leave the browser to everything else.
      const candidates = infos.filter((item) => item.fullStart !== undefined && item.fullEnd !== undefined)

      const hit =
        direction === "up"
          ? candidates
              .filter((item) => item.fullEnd! <= caret && lineGap(source, item.fullEnd!, caret) <= 2)
              .sort((a, b) => (b.fullEnd ?? 0) - (a.fullEnd ?? 0))[0]
          : candidates
              .filter((item) => item.fullStart! >= caret && lineGap(source, caret, item.fullStart!) <= 2)
              .sort((a, b) => (a.fullStart ?? 0) - (b.fullStart ?? 0))[0]

      if (!hit) return false

      const target = direction === "up" ? hit.end : hit.start

      if (target === undefined) return false
      const at = placePoint(target, true)
      selection.setBaseAndExtent(at.node, at.offset, at.node, at.offset)

      return true
    }

    const start = found.start
    const end = found.end

    if (start === undefined || end === undefined) return false
    const body = found.block.textContent ?? ""
    const relative = caret - start

    if (direction === "up") {
      if (relative > 0 && body.slice(0, relative).includes("\n")) return false

      const fenceStart = found.open ? elementStart(editor, found.open) : start
      const before = fenceStart ?? start
      const outside = source.slice(0, before)

      if (isBlank(outside)) {
        const anchor = document.createTextNode(`${PLACEHOLDER}\n`)
        const range = document.createRange()
        range.setStartBefore(found.open ?? found.block)
        range.collapse(true)
        range.insertNode(anchor)
        selection.setBaseAndExtent(anchor, 0, anchor, 0)
        editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertLineBreak" }))
        // Rebuild in the same task: leaving it to the idle render first lays the raw newline out and then
        // shrinks it back, which reads as the field jumping in height.
        decorate()

        return true
      }

      const target = before > 0 && source[before - 1] === "\n" ? before - 1 : before
      const at = placePoint(target, true)
      selection.setBaseAndExtent(at.node, at.offset, at.node, at.offset)

      return true
    }

    if (relative < body.length && body.slice(relative).includes("\n")) return false

    const close = found.close

    if (!close) {
      // An open block has no closing line yet: close it so the caret lands on a line after the block.
      const opener = /^[ \t]*(`{3,})/.exec(found.open?.textContent ?? "")
      const fence = opener?.[1] ?? "```"
      const rest = source.slice(end)
      const needsLeadingNewline = end > 0 && source[end - 1] !== "\n"
      const fenceLine = `${needsLeadingNewline ? "\n" : ""}${fence}`
      const range = document.createRange()
      range.setStartAfter(found.block)
      range.collapse(true)

      if (!rest) {
        const insert = `${fenceLine}\n${PLACEHOLDER}`
        const line = document.createTextNode(insert)
        range.insertNode(line)
        selection.setBaseAndExtent(line, insert.length - 1, line, insert.length - 1)
      } else {
        const lead = /^\s*/.exec(rest)?.[0] ?? ""
        const after = rest.slice(lead.length)

        if (after) {
          // Another rendered unit follows: close this block before it and leave a caret line between.
          range.insertNode(document.createTextNode(fenceLine))

          const anchor = document.createTextNode(
            lead.includes("\n") ? `${PLACEHOLDER}\n` : `\n${PLACEHOLDER}\n`,
          )

          const next = nextElementSibling(found.block)

          if (next?.parentElement) next.parentElement.insertBefore(anchor, next)
          else editor.appendChild(anchor)
          const offset = lead.includes("\n") ? 0 : 1
          selection.setBaseAndExtent(anchor, offset, anchor, offset)
        } else {
          // Trailing whitespace after the block stays: an existing newline ends the closing fence line
          // instead of becoming an extra blank line after it.
          range.insertNode(document.createTextNode(fenceLine))
          const anchor = document.createTextNode(rest.includes("\n") ? PLACEHOLDER : `\n${PLACEHOLDER}`)
          editor.appendChild(anchor)
          const offset = rest.includes("\n") ? 0 : 1
          selection.setBaseAndExtent(anchor, offset, anchor, offset)
        }
      }

      editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertLineBreak" }))
      decorate()

      return true
    }

    const fenceEnd = elementEnd(editor, close)

    if (fenceEnd === undefined) return false

    if (isBlank(source.slice(fenceEnd))) {
      const needsNewline = !(close.textContent ?? "").endsWith("\n")
      const line = document.createTextNode(needsNewline ? `\n${PLACEHOLDER}` : PLACEHOLDER)
      const range = document.createRange()
      range.setStartAfter(close)
      range.collapse(true)
      range.insertNode(line)
      const offset = needsNewline ? 1 : 0
      selection.setBaseAndExtent(line, offset, line, offset)
      editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertLineBreak" }))
      decorate()

      return true
    }

    const at = placePoint(fenceEnd, true)
    selection.setBaseAndExtent(at.node, at.offset, at.node, at.offset)

    return true
  }

  const leaveMarker = () => {
    const selection = window.getSelection()

    if (!selection?.rangeCount || !selection.isCollapsed) return

    const node = selection.anchorNode

    if (!node || !editor.contains(node)) return

    const marker = (node instanceof Element ? node : node.parentElement)?.closest(
      "[data-md-marker], [data-md-marker-block]",
    )

    if (!marker) return

    const range = document.createRange()

    if (
      marker instanceof HTMLElement &&
      marker.dataset.mdMarkerBlock !== undefined &&
      nextElementSibling(marker)?.dataset.mdCodeBlock !== undefined
    ) {
      // Typing on an opening fence line belongs on a line above the block, not in its body.
      const anchor = document.createTextNode(`${PLACEHOLDER}\n`)
      range.setStartBefore(marker)
      range.collapse(true)
      range.insertNode(anchor)
      selection.setBaseAndExtent(anchor, 0, anchor, 0)

      return
    }

    range.setStartAfter(marker)
    range.collapse(true)
    selection.removeAllRanges()
    selection.addRange(range)
  }

  // A caret at the boundary of a hidden fence or tick would let the browser insert the next character
  // inside the hidden node. Move it to the source-equivalent visible position first.
  const stabilizeCaret = () => {
    const selection = window.getSelection()

    if (!selection?.rangeCount || !selection.isCollapsed) return

    const node = selection.anchorNode

    if (!node || !editor.contains(node)) return

    const marker = (node instanceof Element ? node : node.parentElement)?.closest(
      "[data-md-marker], [data-md-marker-block]",
    )

    // A caret in ordinary text already has the right box and insertion point.
    if (!marker && !(node instanceof Element)) return
    const position = textOffset(editor, node, selection.anchorOffset)

    if (position === undefined) return

    const at = placePoint(position, true)

    if (selection.anchorNode === at.node && selection.anchorOffset === at.offset) return
    selection.setBaseAndExtent(at.node, at.offset, at.node, at.offset)
  }

  const schedule = () => {
    if (disposed) return

    if (frame === undefined) {
      frame = requestAnimationFrame(() => {
        frame = undefined

        if (disposed || decorating) return
        refreshPaint()
      })
    }

    if (idle !== undefined) clearTimeout(idle)
    // Only a real pause renders. A steady typist keeps the current rendered form instead of watching the whole
    // draft rebuilt every few hundred milliseconds.
    idle = setTimeout(() => {
      idle = undefined

      if (disposed || decorating) return
      decorate()
    }, IDLE)
  }

  // Chrome remembers the style at the caret and re-wraps newly typed text in it. After a marker with
  // `font-size: 0` has been deleted, that leaves the draft transparent. Unwrap those copies so typed text
  // always inherits the editor's own style.
  const stripFormats = () => {
    // A mention carries an inline style of its own (bidi isolation), so it must survive this sweep.
    const wrappers = Array.from(editor.querySelectorAll("font, span[style]")).filter(
      (wrapper) => !(wrapper instanceof HTMLElement && wrapper.dataset.mention),
    )

    if (wrappers.length === 0) return

    const caret = capture(editor)
    decorating = true

    for (const wrapper of wrappers) wrapper.replaceWith(...Array.from(wrapper.childNodes))
    editor.normalize()
    decorating = false

    if (caret) restore(editor, caret)
  }

  // Delete at the end of a chip or a block can remove the zero-width caret anchor itself, leaving the
  // selection in an empty text node with no box. Give that boundary a fresh anchor.
  const ensureCaretBox = () => {
    const selection = window.getSelection()

    if (!selection?.rangeCount || !selection.isCollapsed) return

    const node = selection.anchorNode

    if (!node || !editor.contains(node)) return

    if (node instanceof Text && node.data.length > 0) return

    if (node instanceof Element && selection.getRangeAt(0).getBoundingClientRect().height > 0) return
    const position = textOffset(editor, node, selection.anchorOffset)

    if (position === undefined) return

    const at = placePoint(position, true)

    if (selection.anchorNode === at.node && selection.anchorOffset === at.offset) return
    selection.setBaseAndExtent(at.node, at.offset, at.node, at.offset)
  }

  // A typed backtick renders at once instead of waiting for the typing pause: the draft reads as code
  // from the first tick, which is what makes the transition feel immediate.
  const onInput = (event: Event) => {
    selectedAll = false

    if (!composing) {
      stripPlaceholders()
      separateClosingFence()
      separateOpeningFence()
      ensureCaretBox()
    }

    stripFormats()

    const data = event instanceof InputEvent ? event.data : null
    const tickTyped = data !== null ? data.includes("`") : cleanText().endsWith("`")

    if (!tickTyped) return

    if (idle !== undefined) clearTimeout(idle)
    idle = undefined

    // Render on the next frame instead of inside the input event: rebuilding the draft synchronously here
    // forces a layout in the same task as the browser's own edit, which reads as a flash.
    if (immediate !== undefined) return
    immediate = requestAnimationFrame(() => {
      immediate = undefined

      if (disposed || decorating) return
      decorate()
    })
  }

  const removeSourceRange = (event: KeyboardEvent, source: string, start: number, end: number) => {
    event.preventDefault()
    record(false)
    const next = `${source.slice(0, start)}${source.slice(end)}`.replaceAll(PLACEHOLDER, "")
    decoratedText = undefined
    editor.textContent = next
    const at = next === "" ? { node: editor, offset: 0 } : placePoint(Math.min(start, next.length), true)
    window.getSelection()?.setBaseAndExtent(at.node, at.offset, at.node, at.offset)
    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }))
    schedule()
  }

  // Backspace or Delete on a hidden tick, fence or the edge of a chip must never remove the syntax that
  // draws the code. Move the caret one step into the visible code instead, so the default deletion removes
  // a code character; an empty chip is removed whole.
  const relocateDeletion = (event: KeyboardEvent) => {
    const selection = window.getSelection()

    if (!selection?.rangeCount || !selection.isCollapsed) return false

    const node = selection.anchorNode

    if (!node || !editor.contains(node)) return false
    const source = editor.textContent ?? ""
    const caret = textOffset(editor, node, selection.anchorOffset)

    if (caret === undefined) return false

    const segments = view(source)
    const hiddenIndex = event.key === "Backspace" ? caret - 1 : caret

    if (hiddenIndex < 0 || hiddenIndex >= source.length) return false

    const codes = segments.filter((segment) => segment.kind === "code" && segment.content)

    const inContent = codes.find(
      (segment) => segment.content && hiddenIndex >= segment.content.start && hiddenIndex < segment.content.end,
    )

    if (inContent?.content) {
      const content = source.slice(inContent.content.start, inContent.content.end).replaceAll(PLACEHOLDER, "")

      if (Array.from(content).length <= 1) {
        removeSourceRange(event, source, inContent.start, inContent.end)

        return true
      }
    }

    const targetBlock = segments.find(
      (segment) =>
        segment.kind === "block" &&
        segment.end > segment.start &&
        hiddenIndex >= segment.start &&
        hiddenIndex < segment.end,
    )

    if (targetBlock && targetBlock.end > targetBlock.start) {
      const content = source.slice(targetBlock.start, targetBlock.end).replaceAll(PLACEHOLDER, "")

      if (Array.from(content).length <= 1) {
        removeSourceRange(event, source, targetBlock.start, targetBlock.end)

        return true
      }
    }

    const hidden = segments.some(
      (segment) =>
        (segment.kind === "tick" || segment.kind === "fence") &&
        hiddenIndex >= segment.start &&
        hiddenIndex < segment.end,
    )

    if (!hidden) return false

    const code = codes.find((segment) => caret >= segment.start && caret <= segment.end)

    if (code?.content) {
      const content = source.slice(code.content.start, code.content.end).replaceAll(PLACEHOLDER, "")

      if (Array.from(content).length <= 1) {
        removeSourceRange(event, source, code.start, code.end)

        return true
      }

      const target = event.key === "Backspace" ? code.content.end : code.content.start
      const at = placePoint(target, false)
      selection.setBaseAndExtent(at.node, at.offset, at.node, at.offset)

      return true
    }

    const fence = segments.find(
      (segment) =>
        segment.kind === "fence" && hiddenIndex >= segment.start && hiddenIndex < segment.end,
    )

    if (!fence) {
      event.preventDefault()

      return true
    }

    const block =
      event.key === "Backspace"
        ? segments.find((segment) => segment.kind === "block" && segment.end === fence.start)
        : segments.find((segment) => segment.kind === "block" && segment.start === fence.end)

    if (!block) {
      event.preventDefault()

      return true
    }

    if (isEmptyBlock(source, block)) {
      event.preventDefault()

      return true
    }

    const content = source.slice(block.start, block.end).replaceAll(PLACEHOLDER, "")

    if (Array.from(content).length <= 1) {
      removeSourceRange(event, source, block.start, block.end)

      return true
    }

    const target = event.key === "Backspace" ? block.end : block.start
    const at = placePoint(target, false)
    selection.setBaseAndExtent(at.node, at.offset, at.node, at.offset)

    return true
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.isComposing) return

    if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "z") {
      const redo = event.shiftKey

      // Nothing recorded yet: leave the key to the browser, which still owns earlier history.
      if (redo ? future.length === 0 : past.length === 0) return

      event.preventDefault()
      event.stopPropagation()

      if (redo) redoStep()
      else undoStep()

      return
    }

    // Windows and Linux redo.
    if (event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "y") {
      if (future.length === 0) return

      event.preventDefault()
      event.stopPropagation()
      redoStep()

      return
    }

    // Moving the caret ends the run that continuous typing shares one undo step with.
    if (
      event.key === "ArrowLeft" ||
      event.key === "ArrowRight" ||
      event.key === "ArrowUp" ||
      event.key === "ArrowDown" ||
      event.key === "Home" ||
      event.key === "End" ||
      event.key === "PageUp" ||
      event.key === "PageDown"
    )
      lastEditAt = 0

    // An empty fenced block has no text of its own, so backspace would step through its ticks one at a
    // time. Delete the whole block in one go instead, restoring the source first so the range is plain
    // text and the caret lands where the block started.
    if ((event.key === "Backspace" || event.key === "Delete") && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const selection = window.getSelection()

      if (selection?.rangeCount && selection.isCollapsed) {
        const source = editor.textContent ?? ""

        if (source.includes("```")) {
          const removed = emptyFenceRange(view(source), source)

          if (removed) {
            const caretRange = document.createRange()
            caretRange.selectNodeContents(editor)
            caretRange.setEnd(selection.anchorNode!, selection.anchorOffset)
            const caret = caretRange.toString().length

            if (caret >= removed.start && caret <= removed.end) {
              event.preventDefault()
              undecorate(false)
              const nodes = textNodes(editor)
              const start = point(nodes, removed.start)
              const end = endPoint(nodes, removed.end)

              if (start && end) {
                const range = document.createRange()
                range.setStart(start.node, start.offset)
                range.setEnd(end.node, end.offset)
                range.deleteContents()

                const at = point(textNodes(editor), removed.start)

                if (at) selection.setBaseAndExtent(at.node, at.offset, at.node, at.offset)
              } else {
                const at = placePoint(removed.start, true)
                selection.setBaseAndExtent(at.node, at.offset, at.node, at.offset)
              }

              editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }))
            }
          }
        }
      }
    }

    if (
      !event.defaultPrevented &&
      (event.key === "Backspace" || event.key === "Delete") &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey
    ) {
      if (relocateDeletion(event)) return
    }

    // Deleting across a block's edge would remove the hidden fence line and release the block's own text.
    // Stop at the edge: a block is edited inside, and its fence is only removed by deleting the block itself.
    if ((event.key === "Backspace" || event.key === "Delete") && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const selection = window.getSelection()

      if (selection?.rangeCount && selection.isCollapsed && selection.anchorNode) {
        const source = editor.textContent ?? ""
        const caret = offsetOf(editor, selection.anchorNode, selection.anchorOffset)
        const blocks = view(source).filter((segment) => segment.kind === "block")

        if (caret !== undefined && blocks.length > 0) {
          const guarded = blocks.some(
            (block) =>
              !isEmptyBlock(source, block) &&
              ((event.key === "Backspace" && caret === block.start) || (event.key === "Delete" && caret === block.end)),
          )

          if (guarded) event.preventDefault()
        }
      }
    }

    // A fenced block is its own box, so the browser's select-all stops inside it. Select the whole draft.
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") {
      event.preventDefault()
      selectedAll = true
      const range = document.createRange()
      range.selectNodeContents(editor)
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const again = document.createRange()
          again.selectNodeContents(editor)
          window.getSelection()?.removeAllRanges()
          window.getSelection()?.addRange(again)
        }),
      )

      return
    }

    // A selection that includes a hidden fence deletes through the source, otherwise the browser removes the
    // wrong visible characters and leaves the fence behind.
    if ((event.key === "Backspace" || event.key === "Delete") && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const selection = window.getSelection()

      if (selection?.rangeCount && !selection.isCollapsed) {
        const range = selection.getRangeAt(0)
        const source = editor.textContent ?? ""
        const start = offsetOf(editor, range.startContainer, range.startOffset)
        const fragment = range.cloneContents()
        const removed = fragment.textContent ?? ""

        const ancestor = (
          range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement
        )?.closest("[data-md-marker], [data-md-marker-block], [data-md-code], [data-md-code-block]")

        const hidden =
          removed !== selection.toString() ||
          ancestor !== null && ancestor !== undefined ||
          fragment.querySelector(
            "[data-md-marker], [data-md-marker-block], [data-md-code], [data-md-code-block]",
          ) !== null

        if (hidden && start !== undefined) {
          event.preventDefault()
          record(false)

          const next = `${source.slice(0, start)}${source.slice(start + removed.length)}`.replaceAll(
            PLACEHOLDER,
            "",
          )

          decoratedText = undefined
          editor.textContent = next
          const at = next === "" ? { node: editor, offset: 0 } : placePoint(Math.min(start, next.length), true)
          window.getSelection()?.setBaseAndExtent(at.node, at.offset, at.node, at.offset)
          editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }))
          schedule()

          return
        }
      }
    }

    // Deleting a whole selection through the browser would leave a fenced block's hidden fences behind.
    if ((event.key === "Backspace" || event.key === "Delete") && !event.metaKey && !event.ctrlKey && !event.altKey) {
      if (selectedAll) {
        event.preventDefault()
        selectedAll = false
        record(false)
        editor.textContent = ""
        editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }))

        return
      }
    }

    // A line break inside a zero-size marker would split the hidden span. Move the caret past the marker
    // first, so the new line lands in the draft itself.
    if (event.key === "Enter") leaveMarker()

    // Up on the block's first line and down on its last line leave the block, the way the caret leaves any
    // other nested box.
    if (
      (event.key === "ArrowUp" || event.key === "ArrowDown") &&
      leaveBlockVertically(event.key === "ArrowUp" ? "up" : "down")
    )
      event.preventDefault()

    // Typing on a fence line would turn the closing fence into body text. Leave the block first.
    if (event.key.length === 1) {
      leaveMarker()

      if (!event.metaKey && !event.ctrlKey && !event.altKey) stabilizeCaret()
    }

    // Tab belongs to the draft here: two spaces read as code indentation, and focus stays in the editor.
    if (event.key === "Tab" && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault()
      document.execCommand("insertText", false, "  ")
    }
  }

  // A fenced block's own lines are hidden with absolute positioning, so the browser's selection text omits
  // them. Copy the selected DOM instead, which still holds the fences, so pasting elsewhere restores the
  // source.
  const onCopy = (event: ClipboardEvent) => {
    const selection = window.getSelection()

    if (!selection?.rangeCount || selection.isCollapsed) return
    const range = selection.getRangeAt(0)

    if (!editor.contains(range.commonAncestorContainer)) return

    const selected = (range.cloneContents().textContent ?? "").replaceAll(PLACEHOLDER, "")

    if (selected === selection.toString().replaceAll(PLACEHOLDER, "")) return

    event.clipboardData?.setData("text/plain", selected)
    event.preventDefault()
  }

  // Draft restore, history recall and mention parsing all rewrite the editor without an input event.
  const observer = new MutationObserver(() => {
    if (decorating) return

    const text = cleanText()

    // Typing plain words changes the text under an already rendered form without changing its structure, so
    // the decoration stays as it is. Only code syntax and line breaks need a rebuild; rebuilding on every
    // keystroke is what made a long draft stutter.
    if (decoratedText !== undefined && text !== decoratedText && !touchesSyntax(decoratedText, text)) {
      decoratedText = text
      refreshPaint()

      return
    }

    schedule()
  })

  observer.observe(editor, { childList: true, characterData: true, subtree: true })

  const onCompositionStart = () => {
    composing = true
  }

  const onCompositionEnd = () => {
    composing = false
    stripPlaceholders()
    schedule()
  }

  const onFocus = () => schedule()

  const onPointerDown = () => {
    selectedAll = false
    // A click moves the caret, so the next edit starts its own undo step.
    lastEditAt = 0
  }

  const onBlur = () => decorate()

  // The browser announces the edit before it lands, which is where the undo step's starting point is saved.
  // Paste, drops and line breaks keep their own step; continuous typing merges into the previous one.
  const onBeforeInput = (event: InputEvent) => {
    if (event.isComposing) return

    if (event.inputType === "historyUndo" || event.inputType === "historyRedo") return

    record(
      event.inputType === "insertText" ||
        event.inputType === "insertCompositionText" ||
        event.inputType === "deleteContentBackward" ||
        event.inputType === "deleteContentForward",
    )
  }

  editor.addEventListener("input", onInput)
  editor.addEventListener("beforeinput", onBeforeInput)
  // Capture phase: select-all has to run before the editor's own handler and the browser's block-scoped
  // behaviour.
  editor.addEventListener("keydown", onKeyDown, true)
  editor.addEventListener("compositionstart", onCompositionStart)
  editor.addEventListener("compositionend", onCompositionEnd)
  editor.addEventListener("focus", onFocus)
  editor.addEventListener("pointerdown", onPointerDown)
  editor.addEventListener("blur", onBlur)
  editor.addEventListener("copy", onCopy)
  schedule()

  return {
    beforePaste(event: ClipboardEvent) {
      const clipboard = event.clipboardData

      if (!clipboard) return

      if (Array.from(clipboard.items ?? []).some((item) => item.kind === "file")) return

      if (!clipboard.getData("text/plain")) return

      stabilizeCaret()
    },
    dispose() {
      disposed = true
      observer.disconnect()
      editor.removeEventListener("input", onInput)
      editor.removeEventListener("beforeinput", onBeforeInput)
      editor.removeEventListener("keydown", onKeyDown, true)
      editor.removeEventListener("compositionstart", onCompositionStart)
      editor.removeEventListener("compositionend", onCompositionEnd)
      editor.removeEventListener("focus", onFocus)
      editor.removeEventListener("pointerdown", onPointerDown)
      editor.removeEventListener("blur", onBlur)
      editor.removeEventListener("copy", onCopy)

      if (frame !== undefined) cancelAnimationFrame(frame)

      if (immediate !== undefined) cancelAnimationFrame(immediate)

      if (idle !== undefined) clearTimeout(idle)
      tokenCache.clear()
      clearPaint()
    },
  }

  // Where a collapsed caret at a source offset can sit with a visible line box. Hidden markers count as
  // syntax, not text, so a caret never lands inside one; when nothing visible exists at that offset a
  // zero-width text node gives it a box and typing still starts at the exact source position.
  function placePoint(position: number, anchors: boolean): CaretPoint {
    const nodes = textNodes(editor)
    const visible = visiblePointsAt(nodes, position)

    for (const candidate of visible) {
      const probe = document.createRange()
      probe.setStart(candidate.node, candidate.offset)
      probe.collapse(true)

      if (probe.getBoundingClientRect().height > 0) return candidate
    }

    if (!anchors) {
      if (visible.length > 0) return visible[0]!
      const boundary = boundaryRange(position)

      return { node: boundary.range.startContainer, offset: boundary.range.startOffset }
    }

    const boundary = boundaryRange(position)

    if ((editor.textContent ?? "") === "") {
      return { node: boundary.range.startContainer, offset: boundary.range.startOffset }
    }

    return insertAnchor(boundary.range, boundary)
  }

  function insertAnchor(range: Range, boundary?: BoundaryRange): CaretPoint {
    let text = PLACEHOLDER
    let offset = 0

    if (boundary?.beforeMarker?.dataset.mdMarkerBlock !== undefined) {
      const next = nextElementSibling(boundary.beforeMarker)

      if (next?.dataset.mdCodeBlock !== undefined) {
        // Text typed on the opening fence line would push the fence off its line start.
        text = `${PLACEHOLDER}\n`
      }
    }

    const anchor = document.createTextNode(text)
    range.insertNode(anchor)

    return { node: anchor, offset }
  }

  function boundaryRange(position: number): BoundaryRange {
    const range = document.createRange()

    // A rendered element owns its boundaries: the caret at the start or end of a block's body (even an
    // empty one) belongs inside it, not between its fences or after a trailing line break.
    for (const element of Array.from(editor.querySelectorAll<HTMLElement>("[data-md-code-block], [data-md-code]"))) {
      const start = elementStart(editor, element)
      const end = elementEnd(editor, element)

      if (start === undefined || end === undefined) continue

      if (position < start || position > end) continue

      if (start === end) range.setStart(element, 0)
      else if (position === end) range.setStart(element, element.childNodes.length)
      else if (position === start) range.setStart(element, 0)
      else continue
      range.collapse(true)

      return { range }
    }

    const markers = Array.from(editor.querySelectorAll<HTMLElement>("[data-md-marker], [data-md-marker-block]"))
      .map((element) => ({
        element,
        start: elementStart(editor, element),
        end: elementEnd(editor, element),
      }))
      .filter(
        (marker): marker is { element: HTMLElement; start: number; end: number } =>
          marker.start !== undefined && marker.end !== undefined,
      )

    const inside = markers.find((marker) => position > marker.start && position < marker.end)

    if (inside) {
      if ((position - inside.start) * 2 >= inside.end - inside.start) {
        range.setStartAfter(inside.element)
        range.collapse(true)

        return { range }
      }

      range.setStartBefore(inside.element)
      range.collapse(true)

      return { range, beforeMarker: inside.element }
    }

    const ending = markers
      .filter((marker) => marker.end === position)
      .sort((a, b) => b.start - a.start)[0]

    if (ending) {
      range.setStartAfter(ending.element)
      range.collapse(true)

      return { range }
    }

    const starting = markers
      .filter((marker) => marker.start === position)
      .sort((a, b) => a.end - b.end)[0]

    if (starting) {
      range.setStartBefore(starting.element)
      range.collapse(true)

      return { range, beforeMarker: starting.element }
    }

    const nodes = textNodes(editor)
    const at = endPoint(nodes, position) ?? point(nodes, position)

    if (at) {
      range.setStart(at.node, at.offset)
      range.collapse(true)

      return { range }
    }

    if (nodes.length > 0) {
      const last = nodes[nodes.length - 1]!
      range.setStart(last.node, last.end - last.start)
      range.collapse(true)

      return { range }
    }

    range.setStart(editor, 0)
    range.collapse(true)

    return { range }
  }

  // A block's closing fence line without a newline cannot take text on the same line: when the first
  // character lands after it, put the closing fence back on a line of its own.
  function separateClosingFence() {
    for (const marker of Array.from(editor.querySelectorAll<HTMLElement>("[data-md-marker-block]"))) {
      if ((marker.textContent ?? "").endsWith("\n")) continue

      if (previousElementSibling(marker)?.dataset.mdCodeBlock === undefined) continue

      let next = marker.nextSibling

      while (next && next.nodeType === Node.TEXT_NODE && !(next.textContent ?? "")) next = next.nextSibling

      if (!(next instanceof Text)) continue
      const node = next

      if (node.data.startsWith("\n")) continue
      replaceText(node, `\n${node.data}`, (offset) => offset + 1)

      return
    }
  }

  function restore(editor: HTMLElement, caret: Caret) {
    const selection = window.getSelection()

    if (!selection) return

    if (caret.start === caret.end) {
      const at = placePoint(caret.start, true)
      selection.setBaseAndExtent(at.node, at.offset, at.node, at.offset)
      keepCaretOutsideMention(editor)

      return
    }

    const start = placePoint(caret.start, false)
    const end = placePoint(caret.end, false)

    if (caret.direction === "forward")
      selection.setBaseAndExtent(start.node, start.offset, end.node, end.offset)
    else selection.setBaseAndExtent(end.node, end.offset, start.node, start.offset)
    keepCaretOutsideMention(editor)
  }
}

/**
 * Segments for the whole draft: every already-rendered unit stays frozen as one opaque range (markers and
 * contents together), while each gap between them is parsed from scratch.
 */
function fenceLanguage(text: string, block: Segment, segments: Segment[]) {
  const open = segments.find(
    (segment) => segment.kind === "fence" && segment.start < segment.end && segment.end === block.start,
  )

  if (!open) return

  return /^[ \t]*(?:`{3,}|~{3,})[ \t]*([^\s`~]+)/.exec(text.slice(open.start, open.end))?.[1]
}

function tokenHighlightName(color: string | undefined) {
  const name = color && /^var\(--([A-Za-z0-9_-]+)/.exec(color)?.[1]

  return name ? `${TOKEN_HIGHLIGHT_PREFIX}${name}` : undefined
}

function collect(text: string, plan: FrozenPlan, caret?: number): Segment[] {
  const segments = [...plan.segments]
  let offset = 0

  for (const guard of [...plan.fixed].sort((a, b) => a.start - b.start)) {
    const start = Math.max(guard.start, offset)
    const end = Math.min(guard.end, text.length)

    if (end <= start) continue

    if (offset < start) collectGap(text, offset, start, segments, caret)
    offset = end
  }

  if (offset < text.length) collectGap(text, offset, text.length, segments, caret)

  return segments
}

function collectGap(text: string, from: number, to: number, segments: Segment[], caret?: number) {
  let position = from
  let fence: number | undefined
  let bodyStart: number | undefined

  while (position <= to) {
    const newline = text.indexOf("\n", position)
    const hasNewline = newline >= 0 && newline < to
    const lineEnd = hasNewline ? newline : to
    const lineStart = position
    const after = hasNewline ? lineEnd + 1 : lineEnd
    const atStart = lineStart === 0 || text[lineStart - 1] === "\n"
    const atEnd = hasNewline || lineEnd === text.length
    const line = text.slice(lineStart, lineEnd)

    if (fence === undefined) {
      const open = /^[ \t]*(`{3,})/.exec(line)
      // A run with no line break after it is still the line the user is typing on: keep it as plain text
      // until the line is committed, so a language tag or a longer nested run reaches the draft intact.
      // The caret still standing on that line means the user is not done with it either, even when a
      // following line already exists.
      const caretOnLine = caret !== undefined && caret >= lineStart && caret <= lineEnd

      if (open && atStart && atEnd && hasNewline && !caretOnLine) {
        fence = open[1]!.length
        bodyStart = after
        // The fence line's own line break belongs to the marker too, so hiding it removes the whole line box
        // instead of leaving an empty line above the block.
        segments.push({ kind: "fence", start: lineStart, end: after })
      } else {
        collectInline(line, lineStart, segments)
      }
    } else {
      const close = /^[ \t]*(`{3,})[ \t\u200B]*$/.exec(line)

      if (close && close[1]!.length >= fence && atStart && atEnd) {
        // The line break in front of the closing fence belongs to the marker, so the body stops before it.
        const boundary = Math.max(bodyStart!, lineStart - 1)
        segments.push({ kind: "block", start: bodyStart!, end: boundary })
        segments.push({ kind: "fence", start: boundary, end: after })
        fence = undefined
        bodyStart = undefined
      }
    }

    if (!hasNewline) break
    position = newline + 1
  }

  if (fence !== undefined && bodyStart !== undefined) {
    // An open fence runs to the end of the draft (or to the next frozen unit); trailing whitespace adds
    // no body line of its own.
    const end = Math.max(bodyStart, text.slice(0, to).replace(/\s+$/, "").length)
    segments.push({ kind: "block", start: bodyStart, end })
  }
}

/** Single-backtick pairs on one line. A run of two or more backticks stays literal. */
function collectInline(line: string, lineStart: number, segments: Segment[]) {
  let open: number | undefined

  for (let index = 0; index < line.length; index++) {
    if (line[index] !== "`") continue

    let run = 1

    while (line[index + run] === "`") run++

    if (run === 1) {
      if (open === undefined) open = index
      else {
        segments.push({ kind: "tick", start: lineStart + open, end: lineStart + open + 1 })
        segments.push({
          kind: "code",
          start: lineStart + open,
          end: lineStart + index + 1,
          content: { start: lineStart + open + 1, end: lineStart + index },
        })
        segments.push({ kind: "tick", start: lineStart + index, end: lineStart + index + 1 })
        open = undefined
      }
    }

    index += run - 1
  }
}

/** Whether an edit added or removed code syntax or a line break, which is the only thing a render must
 *  react to. */
function touchesSyntax(previous: string, next: string) {
  let start = 0
  const shortest = Math.min(previous.length, next.length)

  while (start < shortest && previous[start] === next[start]) start++

  let end = 0

  while (end < shortest - start && previous[previous.length - 1 - end] === next[next.length - 1 - end]) end++

  const changed = previous.slice(start, previous.length - end) + next.slice(start, next.length - end)

  return /[`\n]/.test(changed)
}

/** The source range of an empty fenced block: both fence lines and the blank body between them. */
function emptyFenceRange(segments: Segment[], source: string) {
  const block = segments.find((segment) => segment.kind === "block" && isEmptyBlock(source, segment))

  if (!block) return

  const open = segments.find((segment) => segment.kind === "fence" && segment.end === block.start)

  if (!open) return

  const close = segments.find((segment) => segment.kind === "fence" && segment.start === block.end)

  if (close) return { start: open.start, end: close.end }

  // An open block has no closing fence yet; removing its empty body also removes the fence line and
  // any blank lines after it, up to the next rendered unit or the end of the draft.
  let end = block.end

  while (end < source.length && /[\s\u200B]/.test(source[end]!)) end++

  return { start: open.start, end }
}

function isEmptyBlock(source: string, segment: Segment) {
  return source.slice(segment.start, segment.end).replaceAll(PLACEHOLDER, "") === ""
}

function isBlank(text: string) {
  return text.replace(/[\s\u200B]/g, "") === ""
}

function lineGap(source: string, from: number, to: number) {
  return source.slice(from, to).split("\n").length
}

function capture(editor: HTMLElement, ignorePlaceholders = false): Caret | undefined {
  const selection = window.getSelection()

  if (!selection?.rangeCount) return

  if (!selection.anchorNode || !selection.focusNode) return

  if (!editor.contains(selection.anchorNode) || !editor.contains(selection.focusNode)) return

  const anchor = sourceOffset(editor, selection.anchorNode, selection.anchorOffset, ignorePlaceholders)
  const focus = sourceOffset(editor, selection.focusNode, selection.focusOffset, ignorePlaceholders)

  if (anchor === undefined || focus === undefined) return

  const forward = anchor < focus || (anchor === focus && selection.anchorOffset <= selection.focusOffset)

  return forward
    ? { start: anchor, end: focus, direction: "forward" }
    : { start: focus, end: anchor, direction: "backward" }
}

function sourceOffset(editor: HTMLElement, node: Node, offset: number, ignorePlaceholders: boolean) {
  if (!editor.contains(node)) return

  if (node instanceof Text) {
    const text = node
    const clean = (value: string) => (ignorePlaceholders ? value.replaceAll(PLACEHOLDER, "") : value)
    let total = 0

    for (const entry of textNodes(editor)) {
      if (entry.node === text) return total + clean(text.data.slice(0, offset)).length
      total += clean(entry.node.data).length
    }
  }

  const range = document.createRange()
  range.setStart(editor, 0)
  range.setEnd(node, offset)
  const value = range.toString()

  return (ignorePlaceholders ? value.replaceAll(PLACEHOLDER, "") : value).length
}

/** Offset of a DOM position in the editor's text order, counting hidden markers. */
function textOffset(editor: HTMLElement, node: Node, offset: number) {
  if (!editor.contains(node)) return

  const entry = textNodes(editor).find((item) => item.node === node)

  if (entry) return entry.start + offset

  // An element position (an empty block's placeholder, or a boundary between rendered segments) has no
  // text node of its own; measure it the way a selection would.
  return offsetOf(editor, node, offset)
}

function offsetOf(editor: HTMLElement, node: Node, offset: number) {
  if (!editor.contains(node)) return

  const range = document.createRange()
  range.setStart(editor, 0)
  range.setEnd(node, offset)

  return range.toString().length
}

/**
 * A mention is one atomic chip, but text offsets count its label, so a caret restored to that range
 * lands inside the chip. Typing or backspacing there edits the label and drops the chip's colour, so
 * the caret moves just past the whole mention instead.
 */
function keepCaretOutsideMention(editor: HTMLElement) {
  const selection = window.getSelection()
  const node = selection?.anchorNode

  if (!node || !selection?.isCollapsed) return
  const mention = (node instanceof Element ? node : node.parentElement)?.closest("[data-mention]")

  if (!mention || !editor.contains(mention)) return

  const range = document.createRange()
  range.setStartAfter(mention)
  range.collapse(true)
  selection.removeAllRanges()
  selection.addRange(range)
}

/** Offset of the first character inside an element, in the editor's text order. */
function elementStart(editor: HTMLElement, element: Element): number | undefined {
  const nodes = textNodes(editor)
  const inside = nodes.filter((entry) => element.contains(entry.node))

  if (inside.length > 0) return inside[0]!.start

  // An empty element (an empty fenced block) has no text of its own: its position is where the text before
  // it ends. Accumulate past every node that precedes it, and stop at the first node that follows it.
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT)
  let offset = 0

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node instanceof Text)) continue

    if (element.contains(node)) return offset

    if (element.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) return offset
    offset += node.data.length
  }

  return offset
}

/** Offset just past the last character inside an element, in the editor's text order. */
function elementEnd(editor: HTMLElement, element: Element): number | undefined {
  const nodes = textNodes(editor)
  const inside = nodes.filter((entry) => element.contains(entry.node))

  if (inside.length > 0) return inside.at(-1)!.end

  return elementStart(editor, element)
}

function textNodes(root: HTMLElement) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const nodes: { node: Text; start: number; end: number }[] = []
  let offset = 0

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node instanceof Text)) continue

    const text = node
    nodes.push({ node: text, start: offset, end: offset + text.data.length })
    offset += text.data.length
  }

  return nodes
}

function locate(nodes: ReturnType<typeof textNodes>, start: number, end: number) {
  const from = point(nodes, start)

  if (!from) return
  // Wrapping a marker or a code chip succeeds when the range stays inside one text node; an end that
  // resolves to the next node's first character makes `surroundContents` split two nodes and throw.
  const to = start === end ? from : endPoint(nodes, end)

  if (!to) return

  return { from, to }
}

function endPoint(nodes: ReturnType<typeof textNodes>, position: number) {
  for (const entry of nodes) {
    // Skip empty text nodes: a caret placed in one has no line box.
    if (entry.start === entry.end) continue

    if (entry.end === position) return { node: entry.node, offset: entry.end - entry.start }

    if (position > entry.start && position < entry.end) return { node: entry.node, offset: position - entry.start }
  }
}

function point(nodes: ReturnType<typeof textNodes>, position: number) {
  // Prefer a node boundary that starts at the position, so an empty range lands after a line
  // break instead of at the previous node's end.
  for (const entry of nodes) {
    if (entry.start === entry.end) continue

    if (entry.start === position) return { node: entry.node, offset: 0 }

    if (position > entry.start && position < entry.end) return { node: entry.node, offset: position - entry.start }
  }

  for (const entry of nodes) {
    if (position === entry.end) return { node: entry.node, offset: entry.end - entry.start }
  }
}

function toRange(nodes: ReturnType<typeof textNodes>, start: number, end: number) {
  const entry = locate(nodes, start, end)

  if (!entry) return

  const range = document.createRange()
  range.setStart(entry.from.node, entry.from.offset)
  range.setEnd(entry.to.node, entry.to.offset)

  return range
}

/** Whether the range already sits inside an inline-code chip. Only the text the chip could not wrap — a run
 *  broken by a mention — still needs the highlight to carry its tint. */
function inChip(range: Range) {
  const owner = (node: Node) => (node instanceof Element ? node : node.parentElement)?.closest("[data-md-code]")
  const start = owner(range.startContainer)

  return !!start && start === owner(range.endContainer)
}

/** Wraps exactly the located range. Partial text nodes are split by hand: `surroundContents` can pull the
 *  rest of the node into the wrapper when the range starts or ends inside one. */
function wrapRange(entry: ReturnType<typeof locate>, span: HTMLElement, expected: string) {
  if (!entry) return

  const range = document.createRange()
  range.setStart(entry.from.node, entry.from.offset)
  range.setEnd(entry.to.node, entry.to.offset)

  // Never let a misplaced range pull neighbouring text into the wrapper: skip instead, leaving it as source.
  if (range.toString() !== expected) return

  const fragment = range.extractContents()
  span.appendChild(fragment)
  range.insertNode(span)
}

function visibleNodePoint(node: Node) {
  const element = node instanceof Element ? node : node.parentElement

  return !element?.closest("[data-md-marker], [data-md-marker-block]")
}

function visiblePointsAt(nodes: ReturnType<typeof textNodes>, position: number) {
  const visible = nodes.filter((entry) => entry.node.data.length > 0 && visibleNodePoint(entry.node))
  const points: { node: Node; offset: number }[] = []

  for (const entry of visible) {
    if (position > entry.start && position < entry.end)
      points.push({ node: entry.node, offset: position - entry.start })
  }

  for (const entry of visible) {
    if (entry.start === position) points.push({ node: entry.node, offset: 0 })
  }

  for (const entry of visible) {
    if (entry.end === position) points.push({ node: entry.node, offset: entry.end - entry.start })
  }

  return points
}

function adjacent(node: Node, direction: "previous" | "next", selector: string): HTMLElement | undefined {
  let current = direction === "previous" ? node.previousSibling : node.nextSibling

  while (current) {
    if (current.nodeType === Node.TEXT_NODE && !(current.textContent ?? "")) {
      current = direction === "previous" ? current.previousSibling : current.nextSibling
      continue
    }

    if (current instanceof HTMLElement && current.matches(selector)) return current

    return undefined
  }
}

function nextElementSibling(node: Node): HTMLElement | undefined {
  let current = node.nextSibling

  while (current) {
    if (current instanceof HTMLElement) return current
    current = current.nextSibling
  }
}

function previousElementSibling(node: Node): HTMLElement | undefined {
  let current = node.previousSibling

  while (current) {
    if (current instanceof HTMLElement) return current
    current = current.previousSibling
  }
}

function elementRange(editor: HTMLElement, element: Element) {
  const start = elementStart(editor, element)
  const end = elementEnd(editor, element)

  if (start === undefined || end === undefined) return

  return { start, end }
}

/**
 * Rendered units from the DOM, with every fence and tick included in the fixed range so an unrelated edit
 * can never pair with their syntax. A block without a closing fence is rescanned for one line, because
 * typing a closing fence turns an open block into a closed one.
 */
function domFrozenPlan(editor: HTMLElement, text: string): FrozenPlan {
  const fixed: Guard[] = []
  const segments: Segment[] = []

  for (const block of Array.from(editor.querySelectorAll<HTMLElement>("[data-md-code-block]"))) {
    if (block.parentElement?.closest("[data-md-code-block]")) continue

    const open = adjacent(block, "previous", "[data-md-marker-block]")
    const openRange = open ? elementRange(editor, open) : undefined
    const contentRange = elementRange(editor, block)

    if (!open || !openRange || !contentRange || openRange.end !== contentRange.start) continue

    const opener = /^[ \t]*(`{3,})/.exec(text.slice(openRange.start, openRange.end))

    if (!opener) continue

    let close = adjacent(block, "next", "[data-md-marker-block]")

    if (close && isOpeningFence(close)) close = undefined

    if (close) {
      const closeRange = elementRange(editor, close)

      if (!closeRange || contentRange.end !== closeRange.start) continue

      fixed.push({ start: openRange.start, end: closeRange.end })
      segments.push(
        { kind: "fence", start: openRange.start, end: openRange.end },
        { kind: "block", start: contentRange.start, end: contentRange.end },
        { kind: "fence", start: closeRange.start, end: closeRange.end },
      )
      continue
    }

    // An open block ends where the next rendered unit begins, never inside it.
    let limit = text.length

    for (let sibling = block.nextSibling; sibling; sibling = sibling.nextSibling) {
      if (!(sibling instanceof HTMLElement)) continue

      if (!isDecoration(sibling)) continue
      limit = elementStart(editor, sibling) ?? text.length
      break
    }

    const closed = scanOpenBlock(text, contentRange.start, opener[1]!.length, limit)

    if (closed) {
      fixed.push({ start: openRange.start, end: closed.closeEnd })
      segments.push(
        { kind: "fence", start: openRange.start, end: openRange.end },
        { kind: "block", start: contentRange.start, end: closed.blockEnd },
        { kind: "fence", start: closed.closeStart, end: closed.closeEnd },
      )
    } else {
      const end = Math.max(contentRange.start, Math.min(limit, text.slice(0, limit).replace(/\s+$/, "").length))
      fixed.push({ start: openRange.start, end })
      segments.push(
        { kind: "fence", start: openRange.start, end: openRange.end },
        { kind: "block", start: contentRange.start, end },
      )
    }
  }

  for (const chip of Array.from(editor.querySelectorAll<HTMLElement>("[data-md-code]"))) {
    if (chip.parentElement?.closest("[data-md-code-block]")) continue

    const open = adjacent(chip, "previous", "[data-md-marker]")
    const close = adjacent(chip, "next", "[data-md-marker]")

    if (!open || !close) continue

    const openRange = elementRange(editor, open)
    const closeRange = elementRange(editor, close)
    const contentRange = elementRange(editor, chip)

    if (!openRange || !closeRange || !contentRange) continue

    if (openRange.end !== contentRange.start || contentRange.end !== closeRange.start) continue

    if (text.slice(openRange.start, openRange.end) !== "`" || text.slice(closeRange.start, closeRange.end) !== "`") continue

    fixed.push({ start: openRange.start, end: closeRange.end })
    segments.push(
      { kind: "tick", start: openRange.start, end: openRange.end },
      {
        kind: "code",
        start: openRange.start,
        end: closeRange.end,
        content: { start: contentRange.start, end: contentRange.end },
      },
      { kind: "tick", start: closeRange.start, end: closeRange.end },
    )
  }

  fixed.sort((a, b) => a.start - b.start)

  return { fixed, segments }
}

function scanOpenBlock(text: string, contentStart: number, fenceLength: number, limit: number) {
  let position = contentStart

  while (position <= limit) {
    const newline = text.indexOf("\n", position)
    const hasNewline = newline >= 0 && newline < limit
    const lineEnd = hasNewline ? newline : limit
    const line = text.slice(position, lineEnd)
    const close = /^[ \t]*(`{3,})[ \t\u200B]*$/.exec(line)

    if (close && close[1]!.length >= fenceLength) {
      const boundary = Math.max(contentStart, position - 1)

      return { blockEnd: boundary, closeStart: boundary, closeEnd: hasNewline ? lineEnd + 1 : lineEnd }
    }

    if (!hasNewline) break
    position = newline + 1
  }
}

function isDecoration(element: HTMLElement) {
  return (
    element.dataset.mdMarker !== undefined ||
    element.dataset.mdMarkerBlock !== undefined ||
    element.dataset.mdCode !== undefined ||
    element.dataset.mdCodeBlock !== undefined
  )
}

function isOpeningFence(element: HTMLElement) {
  return nextElementSibling(element)?.dataset.mdCodeBlock !== undefined
}
