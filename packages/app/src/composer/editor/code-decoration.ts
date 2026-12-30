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

type BoundaryRange = { range: Range }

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

    const source = text.slice(block.start, block.end)

    if (!source.replaceAll(PLACEHOLDER, "").trim()) return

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

  // Chrome keeps a trailing line break as a line box placeholder at the end of a block body or the draft.
  // textNodes() drops it from logical offsets, so reading the draft through the same entries keeps source
  // offsets aligned with the DOM positions placePoint() resolves.
  const sourceText = () => {
    let text = ""

    for (const entry of textNodes(editor)) text += entry.node.data.slice(0, entry.end - entry.start)

    return text
  }

  const writeSource = (text: string) => {
    // A draft ending in a line break needs one extra break in the DOM for the empty last line to have a box.
    editor.textContent = text.endsWith("\n") ? `${text}\n` : text
  }

  const refreshPaint = () => {
    if (disposed) return

    const text = sourceText()
    paint(text, view(text))
  }

  // The text of the last rendered draft without the zero-width caret placeholders. Mutation records arrive
  // after `decorating` is clear, so this is what stops a render from scheduling the next one forever.
  let decoratedText: string | undefined

  const cleanText = () => sourceText().replaceAll(PLACEHOLDER, "")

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
      const visible = node.data.replaceAll(PLACEHOLDER, "")

      if (!visible.trim() || visible.endsWith("\n")) continue
      replaceText(node, `${node.data}\n`, (offset) => offset)
    }
  }

  // A rendered unit is frozen as a whole, markers included. Parsing only the gaps between them keeps a newly
  // typed tick or fence from pairing with an already rendered one, and keeps an old chip or block intact when
  // syntax outside it changes.
  const view = (text: string) => collect(text, domFrozenPlan(editor, text))

  const undecorate = (restoreCaret = true) => {
    const decorated = Array.from(
      editor.querySelectorAll("[data-md-marker], [data-md-marker-block], [data-md-code-block], [data-md-code]"),
    )

    if (decorated.length === 0) return

    decoratedText = undefined
    const caret = restoreCaret ? capture(editor, true) : undefined
    decorating = true

    // A block's trailing placeholder line break is rendering state, not source. Drop it before the span is
    // unwrapped so the flat text nodes still describe the same draft.
    for (const node of linePlaceholderTextNodes(editor)) {
      if (!node.parentElement?.closest("[data-md-code-block]")) continue
      node.data = node.data.slice(0, -1)
    }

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
    writeSource(snapshot.text)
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

  // Typing an opening fence above existing content commits the block with the caret still on the hidden
  // fence line. Move it to the end of the body so the user keeps editing the code they just enclosed.
  const placeCaretInsideBlock = (caret: Caret | undefined, blocks: Segment[], fences: Segment[]) => {
    if (!caret || caret.start !== caret.end) return caret

    const position = caret.start

    for (const fence of fences) {
      if (position < fence.start || position >= fence.end) continue

      const block = blocks.find((segment) => segment.start === fence.end && fence.start < segment.start)

      if (!block) continue

      return { ...caret, start: block.end, end: block.end }
    }

    return caret
  }

  const decorate = () => {
    if (disposed || composing) return

    const clean = cleanText()

    // A no-op render must not strip and re-insert placeholders: that mutation would schedule the next render.
    if (decoratedText === clean) {
      if (hasDecoration()) return

      const needsDecoration =
        clean.includes("`") &&
        collect(clean, { fixed: [], segments: [] }).some(
          (segment) => segment.kind === "fence" || segment.kind === "tick",
        )

      if (!needsDecoration) return
    }

    const caret = capture(editor, true)
    stripPlaceholders()
    const text = sourceText()
    const segments = view(text)
    const fences = segments.filter((segment) => segment.kind === "fence")
    const ticks = segments.filter((segment) => segment.kind === "tick")
    const blocks = segments.filter((segment) => segment.kind === "block")
    const codes = segments.filter((segment) => segment.kind === "code" && segment.content)
    const targetCaret = placeCaretInsideBlock(caret, blocks, fences)

    if (fences.length === 0 && ticks.length === 0) {
      if (hasDecoration()) {
        undecorate(false)

        if (targetCaret) restore(editor, targetCaret)
        refreshPaint()
      } else if (targetCaret) restore(editor, targetCaret)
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

      if (targetCaret) restore(editor, targetCaret)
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

      const content = text.slice(segment.start, segment.end)
      wrapRange(entry, span, content)

      // Chromium renders the empty line after a trailing newline only when the DOM carries one more line
      // break; textNodes() ignores that placeholder, keeping source offsets on the logical content.
      if (content.endsWith("\n")) span.appendChild(document.createTextNode("\n"))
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

  // Moving past the first or last visible line of a fenced block leaves the block. The decision is made
  // from the block element and the visible lines around it, so the block behaves as one component instead
  // of navigation knowing about the Markdown fences behind it.
  const leaveBlockVertically = (direction: "up" | "down") => {
    const selection = window.getSelection()

    if (!selection?.rangeCount || !selection.isCollapsed) return false

    const active = selection
    const node = active.anchorNode

    if (!node || !editor.contains(node)) return false

    const blocks = Array.from(editor.querySelectorAll<HTMLElement>("[data-md-code-block]"))
    const owner = (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>("[data-md-code-block]")

    if (owner && editor.contains(owner)) {
      const start = elementStart(editor, owner)
      const end = elementEnd(editor, owner)
      const offset = textOffset(editor, node, active.anchorOffset)

      if (start === undefined || end === undefined || offset === undefined) return false

      const content = sourceText().slice(start, end)
      const relative = Math.max(0, Math.min(content.length, offset - start))

      if (direction === "up" && content.slice(0, relative).includes("\n")) return false

      if (direction === "down" && content.slice(relative).includes("\n")) return false

      return direction === "up" ? leaveBlockUp(owner) : leaveBlockDown(owner)
    }

    if (direction === "up") {
      // Only a caret on the visible line right after a block returns into its last line.
      let hit: HTMLElement | undefined

      for (const block of blocks) {
        const end = closingMarker(block) ?? block

        if (end === node || end.contains(node)) continue

        if (!(end.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)) continue

        const range = document.createRange()
        range.setStartAfter(end)
        range.setEnd(node, active.anchorOffset)

        if (range.toString().replaceAll(PLACEHOLDER, "").includes("\n")) continue

        hit = block
      }

      return hit ? placeInsideBlock(hit, "end") : false
    }

    // Down on the visible line right above a block enters its first line.
    for (const block of blocks) {
      const start = openingMarker(block) ?? block

      if (start === node || start.contains(node)) continue

      if (!(node.compareDocumentPosition(start) & Node.DOCUMENT_POSITION_FOLLOWING)) continue

      const range = document.createRange()
      range.setStart(node, active.anchorOffset)
      range.setEndBefore(start)

      if (range.toString().replaceAll(PLACEHOLDER, "").replace(/\n$/, "").includes("\n")) continue

      return placeInsideBlock(block, "start")
    }

    return false

    function openingMarker(block: HTMLElement) {
      const previous = previousElementSibling(block)

      return previous && previous.dataset.mdMarkerBlock !== undefined && isOpeningFence(previous)
        ? previous
        : undefined
    }

    function closingMarker(block: HTMLElement) {
      const next = nextElementSibling(block)

      return next && next.dataset.mdMarkerBlock !== undefined && !isOpeningFence(next) ? next : undefined
    }

    function placeInsideBlock(block: HTMLElement, edge: "start" | "end") {
      const position = edge === "start" ? elementStart(editor, block) : elementEnd(editor, block)

      if (position === undefined) return false
      const at = placePoint(position, true)
      active.setBaseAndExtent(at.node, at.offset, at.node, at.offset)

      return true
    }

    function leaveBlockUp(block: HTMLElement) {
      const before = openingMarker(block) ?? block
      let target: { node: Text; offset: number } | undefined

      for (const entry of [...textNodes(editor)].reverse()) {
        if (!(entry.node.compareDocumentPosition(before) & Node.DOCUMENT_POSITION_FOLLOWING)) continue

        if (!visibleNodePoint(entry.node)) continue

        const visible = entry.node.data.replaceAll(PLACEHOLDER, "")

        if (!visible) continue

        // The newline that separates the block's fence line from the line above stays hidden.
        target = {
          node: entry.node,
          offset: visible.endsWith("\n") ? entry.node.data.lastIndexOf("\n") : entry.node.data.length,
        }
        break
      }

      if (target) {
        active.setBaseAndExtent(target.node, target.offset, target.node, target.offset)

        return true
      }

      // No line above the block: stay on the first line instead of adding a line to the draft.
      return true
    }

    function leaveBlockDown(block: HTMLElement) {
      const close = closingMarker(block)

      if (!close) return false

      let target: { node: Text; offset: number } | undefined

      for (const entry of textNodes(editor)) {
        if (!(close.compareDocumentPosition(entry.node) & Node.DOCUMENT_POSITION_FOLLOWING)) continue

        if (!visibleNodePoint(entry.node)) continue

        const visible = entry.node.data.replaceAll(PLACEHOLDER, "")

        if (!visible) {
          // Reuse the line anchor an earlier arrow-down already created instead of stacking another.
          if (entry.node.previousSibling === close && entry.node.data.includes(PLACEHOLDER)) {
            active.setBaseAndExtent(entry.node, 0, entry.node, 0)

            return true
          }

          continue
        }

        const newline = entry.node.data.indexOf("\n")

        if (newline >= 0) {
          target = { node: entry.node, offset: newline }
          break
        }

        target = { node: entry.node, offset: entry.node.data.length }
      }

      if (target) {
        active.setBaseAndExtent(target.node, target.offset, target.node, target.offset)

        return true
      }

      // Nothing visible follows the block: give the caret a line below it without adding source text.
      const anchor = document.createTextNode(PLACEHOLDER)
      const range = document.createRange()
      range.setStartAfter(close)
      range.collapse(true)
      range.insertNode(anchor)
      active.setBaseAndExtent(anchor, 0, anchor, 0)

      return true
    }
  }

  // Chromium treats a shifted Home/End inside a block's plain-text body as the edge of the whole editor,
  // selecting the remaining lines and the closing fence. Select the visual line inside the block instead.
  const selectBlockLine = (key: "Home" | "End") => {
    const selection = window.getSelection()

    if (!selection?.rangeCount || !selection.isCollapsed) return false

    const node = selection.anchorNode

    if (!node || !editor.contains(node)) return false

    const block = (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>(
      "[data-md-code-block]",
    )

    if (!block || !editor.contains(block)) return false

    const start = elementStart(editor, block)
    const end = elementEnd(editor, block)
    const offset = textOffset(editor, node, selection.anchorOffset)

    if (start === undefined || end === undefined || offset === undefined) return false

    const source = sourceText()
    const lineStart = Math.max(start, source.lastIndexOf("\n", offset - 1) + 1)
    const upcoming = source.indexOf("\n", offset)
    const lineEnd = upcoming === -1 || upcoming > end ? end : upcoming
    const at = placePoint(key === "Home" ? lineStart : lineEnd, false)
    const anchorNode = selection.anchorNode
    const anchorOffset = selection.anchorOffset

    selection.setBaseAndExtent(anchorNode, anchorOffset, at.node, at.offset)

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
      // The opening fence is hidden: typing on it belongs at the start of the block, never on a
      // synthetic line above it. Adding a line here rewrote the draft on Enter and on every keypress.
      const block = nextElementSibling(marker)

      if (block?.dataset.mdCodeBlock !== undefined) {
        selection.setBaseAndExtent(block, 0, block, 0)

        return
      }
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

    // Only a caret inside a hidden marker would let the next character land in hidden syntax. Moving any
    // other caret here runs in the keydown that starts an IME composition; the input method sees the
    // selection change and lets the first key through as plain text before composing the rest.
    if (!marker) return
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

    const marker = (node instanceof Element ? node : node.parentElement)?.closest(
      "[data-md-marker], [data-md-marker-block]",
    )

    if (!marker && node instanceof Text && node.data.length > 0) return

    if (!marker && node instanceof Element && selection.getRangeAt(0).getBoundingClientRect().height > 0) return
    const position = textOffset(editor, node, selection.anchorOffset)

    if (position === undefined) return

    const at = placePoint(position, true)

    if (selection.anchorNode === at.node && selection.anchorOffset === at.offset) return
    selection.setBaseAndExtent(at.node, at.offset, at.node, at.offset)
  }

  // PMT ISSUE [261230]: 删空末行后 Chromium 留下「换行文本 + <br>」，光标被挤到上一行、再敲字就插进上一行。正常空行是「换行文本 + 换行文本」两个换行，缺的是空行自己的行盒换行；把这个 <br> 换成换行、光标移到新换行末尾，空行才可输入
  const restoreEmptyLastLineBreak = () => {
    const last = editor.lastChild
    const box = last instanceof Text && last.data.replaceAll(PLACEHOLDER, "") === "" ? last.previousSibling : last

    if (!(box instanceof HTMLElement) || box.tagName !== "BR") return

    const prev = box.previousSibling

    if (!(prev instanceof Text) || !prev.data.endsWith("\n")) return

    box.remove()

    const newline = document.createTextNode("\n")
    prev.after(newline)

    const selection = window.getSelection()

    if (selection?.rangeCount && selection.isCollapsed) {
      selection.setBaseAndExtent(newline, newline.data.length, newline, newline.data.length)
    }
  }

  // A typed backtick renders at once instead of waiting for the typing pause: the draft reads as code
  // from the first tick, which is what makes the transition feel immediate.
  const onInput = (event: Event) => {
    selectedAll = false
    const data = event instanceof InputEvent ? event.data : null

    // While the IME owns the draft, stripping placeholders, unwrapping formatted spans or rebuilding the
    // decoration here would edit the DOM under an active composition.
    if (composing) return

    stripPlaceholders()
    stripRedundantBreaks()

    // Deletion must never repair fences by inserting newlines: a Backspace that removes text next
    // to a block would otherwise grow the draft by a line on every press.
    const deleting = event instanceof InputEvent && event.inputType.startsWith("delete")

    if (!deleting) {
      separateClosingFence()
      separateOpeningFence()
    }

    // PMT ISSUE [261230]: 删空末行后 Chromium 留下「换行文本 + <br>」，光标被挤到上一行、再敲字就插进上一行。把 <br> 换成空行自己的换行，恢复到可输入的空行结构
    if (deleting) restoreEmptyLastLineBreak()

    ensureCaretBox()
    stripFormats()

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

  // A line that holds only an opening fence becomes a complete block as soon as the user starts a new line:
  // insert the closing fence two lines down and leave the caret on the empty body line in between, so the
  // next typed text is the block's content without having to type a second fence.
  const completeOpeningFence = () => {
    // DOM ranges count placeholders, so strip them before measuring either the caret or the view.
    stripPlaceholders()
    const caret = capture(editor)

    if (!caret || caret.start !== caret.end) return false

    const source = sourceText()
    const position = caret.start
    const lineStart = source.lastIndexOf("\n", position - 1) + 1
    const newline = source.indexOf("\n", position)
    const lineEnd = newline < 0 ? source.length : newline

    if (position !== lineEnd) return false

    const open = /^[ \t]*(`{3,})(?:[ \t]*[^\s`~]+)?[ \t]*$/.exec(source.slice(lineStart, lineEnd))

    if (!open) return false

    const segments = view(source)

    if (
      segments.some(
        (segment) =>
          (segment.kind === "block" && position >= segment.start && position <= segment.end) ||
          ((segment.kind === "fence" || segment.kind === "block") &&
            lineStart >= segment.start &&
            lineStart < segment.end),
      )
    )
      return false

    record(false)
    decoratedText = undefined
    const next = `${source.slice(0, position)}\n\n${open[1]}${source.slice(position)}`
    writeSource(next)
    const at = placePoint(position + 1, true)
    window.getSelection()?.setBaseAndExtent(at.node, at.offset, at.node, at.offset)
    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertLineBreak" }))
    decorate()

    return true
  }

  const removeSourceRange = (event: KeyboardEvent, source: string, start: number, end: number) => {
    event.preventDefault()
    record(false)
    const before = source.slice(0, start).replaceAll(PLACEHOLDER, "")
    const next = `${before}${source.slice(end)}`.replaceAll(PLACEHOLDER, "")
    decoratedText = undefined
    writeSource(next)
    const at = next === "" ? { node: editor, offset: 0 } : placePoint(Math.min(before.length, next.length), true)
    window.getSelection()?.setBaseAndExtent(at.node, at.offset, at.node, at.offset)
    editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }))
    decorate()
  }

  // Backspace on the empty line directly below a block removes that line break in one step. Letting
  // the deletion reach the hidden closing fence either eats a code character or leaves the empty
  // line behind.
  const collapseEmptyLineAfterBlock = (event: KeyboardEvent) => {
    const selection = window.getSelection()

    if (!selection?.rangeCount || !selection.isCollapsed) return false
    const node = selection.anchorNode

    if (!node || !editor.contains(node)) return false
    const source = sourceText()

    if (!source.includes("```")) return false
    const caret = textOffset(editor, node, selection.anchorOffset)

    if (caret === undefined) return false
    const segments = view(source)

    for (const block of segments) {
      if (block.kind !== "block") continue

      const close = segments.find(
        (segment) => segment.kind === "fence" && segment.start === block.end && segment.end > block.end,
      )

      if (!close || caret < close.end) continue

      if (source.slice(close.end).replaceAll(PLACEHOLDER, "") !== "") continue

      const separator = source[close.end - 1] === "\n" ? 1 : 0
      const next = `${source.slice(0, close.end - separator)}${source.slice(close.end)}`.replaceAll(PLACEHOLDER, "")
      const target = source.slice(0, block.end).replaceAll(PLACEHOLDER, "").length

      event.preventDefault()
      record(false)
      decoratedText = undefined
      writeSource(next)
      const at = next === "" ? { node: editor, offset: 0 } : placePoint(Math.min(target, next.length), true)
      selection.setBaseAndExtent(at.node, at.offset, at.node, at.offset)
      editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }))
      decorate()

      return true
    }

    return false
  }

  // Backspace or Delete on a hidden tick, fence or the edge of a chip must never remove the syntax that
  // draws the code. Move the caret one step into the visible code instead, so the default deletion removes
  // a code character; an empty chip is removed whole.
  const relocateDeletion = (event: KeyboardEvent) => {
    const selection = window.getSelection()

    if (!selection?.rangeCount || !selection.isCollapsed) return false

    const node = selection.anchorNode

    if (!node || !editor.contains(node)) return false
    const source = sourceText()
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
        const source = sourceText()

        if (source.includes("```")) {
          const caretRange = document.createRange()
          caretRange.selectNodeContents(editor)
          caretRange.setEnd(selection.anchorNode!, selection.anchorOffset)
          const caret = caretRange.toString().length
          const removed = emptyFenceRange(view(source), source, caret)

          if (removed) {
            event.preventDefault()
            // Backspace on an empty block at the end of the draft also takes the line break before
            // it, otherwise the block disappears and leaves an empty line behind.
            const atEnd = source.slice(removed.end).replaceAll(PLACEHOLDER, "") === ""

            const startOffset =
              event.key === "Backspace" && atEnd && removed.start > 0 && source[removed.start - 1] === "\n"
                ? removed.start - 1
                : removed.start

            undecorate(false)
            const nodes = textNodes(editor)
            const start = point(nodes, startOffset)
            const end = endPoint(nodes, removed.end)

            if (start && end) {
              const range = document.createRange()
              range.setStart(start.node, start.offset)
              range.setEnd(end.node, end.offset)
              range.deleteContents()

              const at = point(textNodes(editor), startOffset)

              if (at) selection.setBaseAndExtent(at.node, at.offset, at.node, at.offset)
            } else {
              const at = placePoint(startOffset, true)
              selection.setBaseAndExtent(at.node, at.offset, at.node, at.offset)
            }

            editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }))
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
      if (event.key === "Backspace" && collapseEmptyLineAfterBlock(event)) return

      if (relocateDeletion(event)) return
    }

    // Deleting across a block's edge would remove the hidden fence line and release the block's own text.
    // Stop at the edge: a block is edited inside, and its fence is only removed by deleting the block itself.
    if ((event.key === "Backspace" || event.key === "Delete") && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const selection = window.getSelection()

      if (selection?.rangeCount && selection.isCollapsed && selection.anchorNode) {
        const source = sourceText()
        const caret = textOffset(editor, selection.anchorNode, selection.anchorOffset)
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
        const source = sourceText()
        const start = textOffset(editor, range.startContainer, range.startOffset)
        const end = textOffset(editor, range.endContainer, range.endOffset)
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

        if (hidden && start !== undefined && end !== undefined) {
          event.preventDefault()
          record(false)

          const before = source.slice(0, start).replaceAll(PLACEHOLDER, "")
          const next = `${before}${source.slice(end)}`.replaceAll(PLACEHOLDER, "")

          decoratedText = undefined
          writeSource(next)
          const at = next === "" ? { node: editor, offset: 0 } : placePoint(Math.min(before.length, next.length), true)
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

    if (
      event.shiftKey &&
      (event.key === "Home" || event.key === "End") &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      selectBlockLine(event.key)
    ) {
      event.preventDefault()

      return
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

    // The IME changes the draft's text while it composes; the decoration waits for the commit.
    if (composing) return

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
    stripFormats()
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

    if (event.inputType === "historyUndo" || event.inputType === "historyRedo" || event.defaultPrevented) return

    if (
      (event.inputType === "insertLineBreak" || event.inputType === "insertParagraph") &&
      completeOpeningFence()
    ) {
      event.preventDefault()

      return
    }

    record(
      event.inputType === "insertText" ||
        event.inputType === "insertCompositionText" ||
        event.inputType === "deleteContentBackward" ||
        event.inputType === "deleteContentForward",
    )
  }

  // Moving the caret onto the editor boundary before a leading hidden tick has no line box; give it a
  // visible zero-width anchor once the browser finishes the navigation.
  const onKeyUp = (event: KeyboardEvent) => {
    if (composing) return

    if (
      event.key !== "ArrowLeft" &&
      event.key !== "ArrowRight" &&
      event.key !== "ArrowUp" &&
      event.key !== "ArrowDown" &&
      event.key !== "Home" &&
      event.key !== "End"
    )
      return

    ensureCaretBox()
  }

  editor.addEventListener("input", onInput)
  editor.addEventListener("keyup", onKeyUp)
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
      editor.removeEventListener("keyup", onKeyUp)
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

    // An empty line already has a native caret position in its line-break text node. Inserting a zero-width
    // anchor beside it splits that node from the caret, so the browser stops replacing the placeholder line
    // break on the next keystroke and leaves an extra newline in the draft.
    if (visible.length > 0) return visible[0]!

    const boundary = boundaryRange(position)

    if (!anchors) return { node: boundary.range.startContainer, offset: boundary.range.startOffset }

    if ((editor.textContent ?? "") === "") {
      return { node: boundary.range.startContainer, offset: boundary.range.startOffset }
    }

    return insertAnchor(boundary.range)
  }

  function insertAnchor(range: Range): CaretPoint {
    const anchor = document.createTextNode(PLACEHOLDER)
    range.insertNode(anchor)

    return { node: anchor, offset: 0 }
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

      return { range }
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

      return { range }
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

  // Chromium leaves a <br> behind when the last character on a line after a block is deleted. The
  // closing fence already carries the separating newline, so that <br> would add a second line (and
  // parseComposerEditor would count it as another newline when syncing the draft).
  function stripRedundantBreaks() {
    for (const marker of Array.from(editor.querySelectorAll<HTMLElement>("[data-md-marker-block]"))) {
      if (!(marker.textContent ?? "").endsWith("\n")) continue

      if (previousElementSibling(marker)?.dataset.mdCodeBlock === undefined) continue
      let next = marker.nextSibling

      while (next) {
        if (next instanceof HTMLElement && next.tagName === "BR") {
          const following = next.nextSibling
          next.remove()
          next = following
          continue
        }

        if (next.nodeType === Node.TEXT_NODE && !(next.textContent ?? "").replaceAll(PLACEHOLDER, "")) {
          next = next.nextSibling
          continue
        }

        break
      }
    }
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

      if (next.data.startsWith("\n")) continue

      // Keep the separator inside the hidden fence: a newline in the visible text after a block element lays
      // out as an empty line above the typed line.
      marker.appendChild(document.createTextNode("\n"))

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

/**
 * Segments for the whole draft: every already-rendered unit stays frozen as one opaque range (markers and
 * contents together), while each gap between them is parsed from scratch.
 */
function collect(text: string, plan: FrozenPlan): Segment[] {
  const segments = [...plan.segments]
  let offset = 0

  for (const guard of [...plan.fixed].sort((a, b) => a.start - b.start)) {
    const start = Math.max(guard.start, offset)
    const end = Math.min(guard.end, text.length)

    if (end <= start) continue

    if (offset < start) collectGap(text, offset, start, segments)
    offset = end
  }

  if (offset < text.length) collectGap(text, offset, text.length, segments)

  return segments
}

function collectGap(text: string, from: number, to: number, segments: Segment[]) {
  let position = from

  while (position < to) {
    const newline = text.indexOf("\n", position)
    const hasNewline = newline >= 0 && newline < to
    const lineEnd = hasNewline ? newline : to
    const lineStart = position
    const atStart = lineStart === 0 || text[lineStart - 1] === "\n"
    const line = text.slice(lineStart, lineEnd)
    const open = atStart ? /^[ \t]*(`{3,})/.exec(line) : null

    if (open && hasNewline) {
      const bodyStart = lineEnd + 1
      const close = findClosingFence(text, bodyStart, to, open[1]!.length)

      if (close) {
        const boundary = Math.max(bodyStart, close.lineStart - 1)
        segments.push({ kind: "fence", start: lineStart, end: bodyStart })
        segments.push({ kind: "block", start: bodyStart, end: boundary })
        segments.push({ kind: "fence", start: boundary, end: close.after })
        position = close.after
        continue
      }

      // An unclosed opening fence stays literal text; a shorter fence line inside its would-be body
      // must not open a separate block.
      return
    }

    collectInline(line, lineStart, segments)

    if (!hasNewline) break
    position = newline + 1
  }
}

function findClosingFence(text: string, from: number, to: number, fenceLength: number) {
  let position = from

  while (position <= to) {
    const newline = text.indexOf("\n", position)
    const hasNewline = newline >= 0 && newline < to
    const lineEnd = hasNewline ? newline : to
    const atEnd = hasNewline || lineEnd === text.length

    if (atEnd) {
      const close = /^[ \t]*(`{3,})[ \t\u200B]*$/.exec(text.slice(position, lineEnd))

      if (close && close[1]!.length >= fenceLength)
        return { lineStart: position, after: hasNewline ? lineEnd + 1 : lineEnd }
    }

    if (!hasNewline) break
    position = newline + 1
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

/** The source range of an empty closed fenced block that contains the caret, or undefined. */
function emptyFenceRange(segments: Segment[], source: string, caret: number) {
  for (const block of segments) {
    if (block.kind !== "block" || !isEmptyBlock(source, block)) continue

    const open = segments.find(
      (segment) => segment.kind === "fence" && segment.start < segment.end && segment.end === block.start,
    )

    const close = segments.find(
      (segment) => segment.kind === "fence" && segment.start === block.end && segment.end > block.end,
    )

    if (!open || !close) continue

    const range = { start: open.start, end: close.end }

    if (caret >= range.start && caret <= range.end) return range
  }
}

function isEmptyBlock(source: string, segment: Segment) {
  return source.slice(segment.start, segment.end).replaceAll(PLACEHOLDER, "") === ""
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

  const clean = (value: string) => (ignorePlaceholders ? value.replaceAll(PLACEHOLDER, "") : value)
  const entries = textNodes(editor)

  if (node instanceof Text) {
    let total = 0

    for (const entry of entries) {
      const length = entry.end - entry.start

      if (entry.node === node) return total + clean(node.data.slice(0, Math.min(offset, length))).length
      total += clean(entry.node.data.slice(0, length)).length
    }
  }

  // An element position has no text node of its own; count the logical text nodes that precede it.
  const prefix = document.createRange()
  prefix.setStart(editor, 0)
  prefix.setEnd(node, offset)
  let total = 0

  for (const entry of entries) {
    if (prefix.comparePoint(entry.node, 0) !== 0) break
    total += clean(entry.node.data.slice(0, entry.end - entry.start)).length
  }

  return total
}

/** Offset of a DOM position in the editor's text order, counting hidden markers. */
function textOffset(editor: HTMLElement, node: Node, offset: number) {
  if (!editor.contains(node)) return

  if (node instanceof Text) {
    for (const entry of textNodes(editor)) {
      if (entry.node === node) return entry.start + Math.min(offset, entry.end - entry.start)
    }
  }

  return offsetOf(editor, node, offset)
}

function offsetOf(editor: HTMLElement, node: Node, offset: number) {
  return sourceOffset(editor, node, offset, false)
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
  let offset = 0

  for (const entry of nodes) {
    if (element.contains(entry.node)) return offset

    if (element.compareDocumentPosition(entry.node) & Node.DOCUMENT_POSITION_FOLLOWING) return offset
    offset = entry.end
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

/**
 * Text nodes whose final character is Chromium's line box placeholder newline: the last line break of a
 * code block body or of the draft itself. The break gives an empty trailing line a box but is not source.
 */
export function linePlaceholderTextNodes(editor: HTMLElement) {
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT)
  const all: Text[] = []

  for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node instanceof Text) all.push(node)

  const meaningful = (node: Text) => node.data.replaceAll(PLACEHOLDER, "").length > 0
  const lastByBlock = new Map<Element, Text>()
  let lastContent: Text | undefined
  let lastVisible: Text | undefined

  for (const node of all) {
    if (!meaningful(node)) continue

    const parent = node.parentElement
    const block = parent?.closest("[data-md-code-block]")
    const hidden = parent?.closest("[data-md-marker], [data-md-marker-block]")

    lastContent = node

    if (block) lastByBlock.set(block, node)
    else if (!hidden) lastVisible = node
  }

  const placeholders = new Set<Text>()

  for (const node of lastByBlock.values()) if (node.data.endsWith("\n")) placeholders.add(node)

  if (lastVisible && lastContent === lastVisible && lastContent.data.endsWith("\n")) placeholders.add(lastContent)

  return placeholders
}

function textNodes(root: HTMLElement) {
  const placeholders = linePlaceholderTextNodes(root)
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const nodes: { node: Text; start: number; end: number }[] = []
  let offset = 0

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node instanceof Text)) continue

    const length = node.data.length - (placeholders.has(node) ? 1 : 0)
    nodes.push({ node, start: offset, end: offset + length })
    offset += length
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
 * can never pair with their syntax. Only closed blocks with both fences are frozen.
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

    const close = adjacent(block, "next", "[data-md-marker-block]")

    if (!close || isOpeningFence(close)) continue

    const closeRange = elementRange(editor, close)

    if (!closeRange || contentRange.end !== closeRange.start) continue

    fixed.push({ start: openRange.start, end: closeRange.end })
    segments.push(
      { kind: "fence", start: openRange.start, end: openRange.end },
      { kind: "block", start: contentRange.start, end: contentRange.end },
      { kind: "fence", start: closeRange.start, end: closeRange.end },
    )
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

function isOpeningFence(element: HTMLElement) {
  return nextElementSibling(element)?.dataset.mdCodeBlock !== undefined
}
