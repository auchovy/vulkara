import { createEffect, createSignal, on, onCleanup, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { Portal } from "solid-js/web"
import { makeEventListener } from "@solid-primitives/event-listener"
import { createMediaQuery } from "@solid-primitives/media"
import { createResizeObserver } from "@solid-primitives/resize-observer"
import { Button } from "@vulkara/ui/button"
import { Keybind } from "@vulkara/ui/keybind"
import { Loader } from "@vulkara/ui/loader"
import { Tooltip } from "@vulkara/ui/tooltip"
import type { ComposerQuoteAnchor } from "@vulkara/vkx/gui"
import { useLanguage } from "@/runtime/i18n/language"
import { usePlatform } from "@/runtime/platform/platform"
import type { QuoteSource } from "@/composer/quote-source"
import { quotePosition } from "@/composer/quote-position"
import { captureQuoteSource } from "./quote-highlight"
import {
  characterRect,
  narrowSelection,
  quoteText,
  selectionRects,
  timelineSelection,
  type TimelineSelection,
} from "./quote-text"

const IS_MAC = /(Mac|iPod|iPhone|iPad)/.test(navigator.platform)

const SETTLE_MS = 150

const SHORT_LINES = 3

const TRANSLATION_MAX_LENGTH = 1000

type Rect = { top: number; bottom: number; left: number; right: number }

type Extent = Rect & { short: boolean; backward: boolean }

type Translation =
  | { status: "idle" }
  | { status: "loading"; source: string; attempt: number }
  | { status: "ready"; source: string; attempt: number; text: string }
  | {
      status: "failed"
      source: string
      attempt: number
      reason: "limit" | "error"
      detail: string | undefined
    }

/** Offers to quote or translate text selected in the session timeline. */
export function createTimelineQuote(input: {
  root: () => HTMLElement | undefined
  sessionKey: () => string
  enabled: () => boolean
  add: (text: string, source: QuoteSource, anchor?: ComposerQuoteAnchor) => void
  translate: (text: string) => Promise<string>
}) {
  const [state, setState] = createStore<{
    text: string | undefined
    truncated: boolean
    extent: Extent | undefined
    bounds: Rect | undefined
    layout: number
  }>({ text: undefined, truncated: false, extent: undefined, bounds: undefined, layout: 0 })

  let selected: TimelineSelection | undefined
  let horizontal: { left: number; right: number; origin: number } | undefined
  let element: HTMLElement | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let frame: number | undefined
  let pointer = false
  let reflow: number | undefined
  // The selection Escape dismissed, which stays dismissed until it changes or clears.
  let dismissed: Range | undefined
  // Only the latest translation request may write its result.
  let request = 0
  const [translation, setTranslation] = createSignal<Translation>({ status: "idle" })

  const close = () => {
    selected = undefined
    horizontal = undefined
    dismissed = undefined
    clearTimeout(timer)
    request++
    setTranslation({ status: "idle" })

    if (reflow !== undefined) cancelAnimationFrame(reflow)
    reflow = undefined
    setState({ text: undefined, truncated: false, extent: undefined, bounds: undefined })
  }

  const dismiss = () => {
    const focused = document.activeElement instanceof Node && !!element?.contains(document.activeElement)
    const selection = window.getSelection()
    close()
    dismissed = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : undefined

    if (focused) input.root()?.focus({ preventScroll: true })
  }

  const place = () => {
    const root = input.root()

    if (!root || !selected) return

    // The virtualizer removed the selected rows.
    if (selected.range.collapsed) return close()
    const measured = measureQuote(root, selected, horizontal)
    setState({
      bounds: measured?.bounds,
      extent:
        measured && measured.extent.bottom > measured.bounds.top && measured.extent.top < measured.bounds.bottom
          ? measured.extent
          : undefined,
    })
  }

  const read = () => {
    if (pointer) return
    const root = input.root()
    const selection = window.getSelection()

    if (dismissed && selection?.rangeCount && sameRange(selection.getRangeAt(0), dismissed)) return
    dismissed = undefined
    const next = root && input.enabled() && selection ? timelineSelection(selection, root) : undefined
    const quote = next ? quoteText(next) : undefined

    if (!root || !next || !quote?.text) return close()
    horizontal = quote.horizontal && { ...quote.horizontal, origin: root.getBoundingClientRect().left }
    // Selecting a whole paragraph ends the selection at the start of the next block.
    selected = quote.first
      ? narrowSelection(next, quote.first, quote.truncated ? next.end : (quote.last ?? next.end))
      : next

    // A translation belongs to the text it was asked for; another selection starts clean.
    if (state.text !== quote.text) {
      request++
      setTranslation({ status: "idle" })
    }

    setState({ text: quote.text, truncated: quote.truncated })
    place()
  }

  const schedule = () => {
    clearTimeout(timer)
    timer = setTimeout(read, SETTLE_MS)
  }

  const schedulePlace = () => {
    if (frame !== undefined || !selected) return
    frame = requestAnimationFrame(() => {
      frame = undefined
      place()
    })
  }

  const release = () => {
    if (!pointer) return
    pointer = false
    schedule()
  }

  const inside = (target: EventTarget | null) => target instanceof Node && !!element?.contains(target)

  // Select all from the keyboard or the app menu covers the whole window; in the timeline it selects the conversation.
  const containSelectAll = () => {
    const root = input.root()
    const selection = window.getSelection()
    const active = document.activeElement

    if (pointer || !root || !input.enabled() || !selection || selection.rangeCount === 0) return

    if (active !== document.body && !(active instanceof Node && root.contains(active) && !editable(active))) return
    const range = selection.getRangeAt(0)
    const content = document.createRange()
    content.selectNodeContents(root)

    if (
      range.compareBoundaryPoints(Range.START_TO_START, content) < 0 &&
      range.compareBoundaryPoints(Range.END_TO_END, content) > 0
    )
      selection.selectAllChildren(root)
  }

  makeEventListener(document, "selectionchange", () => {
    containSelectAll()

    // Only a new selection waits to settle; a cleared one closes at once.
    if (window.getSelection()?.isCollapsed ?? true) return close()
    schedule()
  })
  makeEventListener(document, "pointerdown", (event) => {
    if (inside(event.target) || event.button !== 0) return
    pointer = true
    const selection = window.getSelection()
    const target = event.target instanceof Element ? event.target : undefined

    if (state.text === undefined || event.shiftKey || !selection?.rangeCount || target?.closest(".scroll-view__thumb"))
      return
    const range = selection.getRangeAt(0).cloneRange()

    // A press on the selection itself may start dragging it; the page clears it on release otherwise.
    if (
      [...range.getClientRects()].some(
        (rect) =>
          event.clientX >= rect.left &&
          event.clientX <= rect.right &&
          event.clientY >= rect.top &&
          event.clientY <= rect.bottom,
      )
    )
      return

    // A press on content the shell makes unselectable leaves the selection as it was, so clear it once the press is
    // handled.
    setTimeout(() => {
      if (selection.rangeCount && sameRange(selection.getRangeAt(0), range)) selection.removeAllRanges()
    })
  })
  makeEventListener(document, "pointerup", release)
  makeEventListener(document, "pointercancel", release)
  makeEventListener(document, "contextmenu", release)
  makeEventListener(window, "blur", release)
  makeEventListener(document, "keydown", (event) => {
    if (event.defaultPrevented || event.isComposing) return
    const root = input.root()
    const active = document.activeElement

    if (event.key === "Escape" && state.text !== undefined) return dismiss()
    const action = element?.querySelector<HTMLButtonElement>("button:not(:disabled)")

    if (
      event.key === "Tab" &&
      !event.shiftKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      action &&
      (active === root || active === document.body)
    ) {
      event.preventDefault()
      action.focus()

      return
    }

    // The shell disables selection, so the browser's select all finds nothing.
    if (
      root &&
      input.enabled() &&
      (event.metaKey || event.ctrlKey) &&
      !event.altKey &&
      !event.shiftKey &&
      event.key.toLowerCase() === "a" &&
      active instanceof Node &&
      root.contains(active) &&
      !editable(active)
    ) {
      event.preventDefault()
      window.getSelection()?.selectAllChildren(root)
    }
  })
  makeEventListener(document, "scroll", schedulePlace, { capture: true, passive: true })
  makeEventListener(window, "resize", schedulePlace)

  // A resized timeline, such as when a side panel opens, reflows the selected text.
  createResizeObserver(input.root, () => {
    setState("layout", (value) => value + 1)

    if (!selected || reflow !== undefined) return
    reflow = requestAnimationFrame(() => {
      reflow = undefined
      read()
    })
  })

  createEffect(on(input.sessionKey, close, { defer: true }))
  createEffect(() => {
    if (!input.enabled()) close()
  })
  onCleanup(() => {
    clearTimeout(timer)

    if (frame !== undefined) cancelAnimationFrame(frame)

    if (reflow !== undefined) cancelAnimationFrame(reflow)
  })

  return {
    state,
    translation: () => {
      const current = translation()

      return current.status === "idle" || current.source !== state.text ? undefined : current
    },
    translate: () => {
      const text = state.text

      if (!text || state.truncated) return
      const attempt = ++request

      if (text.length > TRANSLATION_MAX_LENGTH) {
        setTranslation({ status: "failed", source: text, attempt, reason: "limit", detail: undefined })

        return
      }

      setTranslation({ status: "loading", source: text, attempt })
      input.translate(text).then(
        (result) => {
          if (attempt !== request) return
          setTranslation({ status: "ready", source: text, attempt, text: result })
        },
        (error) => {
          if (attempt !== request) return
          setTranslation({
            status: "failed",
            source: text,
            attempt,
            reason: "error",
            detail: error instanceof Error && error.message ? error.message : undefined,
          })
        },
      )
    },
    // Alt skips the optional comment. Otherwise the editor replaces the selection toolbar.
    add: (skip: boolean) => {
      const text = state.text

      if (!text || state.truncated) return
      const ranges = selected ? quoteText(selected).ranges : []
      const source = captureQuoteSource(ranges)
      const selection = selected
      const root = input.root()
      const sessionKey = input.sessionKey()
      let horizontalBounds = horizontal
      let layout = state.layout
      const initial = root && selection ? measureQuote(root, selection, horizontalBounds) : undefined
      let last = initial

      const anchor: ComposerQuoteAnchor = (size) => {
        // Keep the source anchor reactive when a divider resizes the timeline after selection is cleared.
        void state.layout

        if (!root?.isConnected || input.sessionKey() !== sessionKey || !input.enabled()) return

        if (layout !== state.layout) {
          // Only quoted glyphs determine the width; the enclosing selection also includes block boxes and chrome.
          const rects = ranges
            .flatMap((range) => (range.startContainer.isConnected ? [...range.getClientRects()] : []))
            .filter((rect) => rect.width > 0 && rect.height > 0)

          horizontalBounds = rects.length
            ? {
                left: Math.min(...rects.map((rect) => rect.left)),
                right: Math.max(...rects.map((rect) => rect.right)),
                origin: root.getBoundingClientRect().left,
              }
            : undefined
          layout = state.layout
        }

        const measured = selection && measureQuote(root, selection, horizontalBounds)
        last = measured ?? last

        if (!last) return
        const bounds = measured?.bounds ?? root.getBoundingClientRect()
        const extent = measured?.extent ?? { ...last.extent, left: bounds.left, right: bounds.right }
        const position = quotePosition(bounds, extent, size, window.matchMedia("(hover: none)").matches)

        // A virtualized source still belongs to the quote. Keep its draft open, pinned at the timeline edge.
        return measured ? position : { ...position, top: bounds.bottom - size.height - 8 }
      }

      window.getSelection()?.removeAllRanges()
      close()
      input.add(text, source, skip ? undefined : anchor)
    },
    setElement: (value: HTMLElement | undefined) => {
      element = value
    },
  }
}

export type TimelineQuoteController = ReturnType<typeof createTimelineQuote>

export function TimelineQuote(props: { controller: TimelineQuoteController }) {
  const language = useLanguage()
  const platform = usePlatform()
  const quote = props.controller
  // Touch screens show their own menu over the selection.
  const docked = createMediaQuery("(hover: none)")
  const [size, setSize] = createStore({ width: 0, height: 0 })
  const [copied, setCopied] = createSignal<string>()
  let copiedTimer: ReturnType<typeof setTimeout> | undefined

  const position = () => {
    const bounds = quote.state.bounds
    const extent = quote.state.extent

    if (!bounds || !extent) return

    return quotePosition(bounds, extent, size, docked())
  }

  const translating = () => quote.translation()?.status === "loading"

  const translated = () => {
    const current = quote.translation()

    return current?.status === "ready" ? current : undefined
  }

  const failed = () => {
    const current = quote.translation()

    return current?.status === "failed" ? current : undefined
  }

  const copy = (text: string) => {
    const written = platform.writeClipboardText?.(text) ?? navigator.clipboard?.writeText(text)

    if (!written) return
    void written.then(
      () => {
        setCopied(text)
        clearTimeout(copiedTimer)
        copiedTimer = setTimeout(() => setCopied((current) => (current === text ? undefined : current)), 1500)
      },
      () => setCopied(undefined),
    )
  }

  onCleanup(() => clearTimeout(copiedTimer))

  return (
    <Show when={quote.state.text !== undefined && position()}>
      {(place) => (
        <Portal>
          <div
            ref={(element) => {
              quote.setElement(element)
              createResizeObserver(element, () => setSize({ width: element.offsetWidth, height: element.offsetHeight }))
              onCleanup(() => quote.setElement(undefined))
            }}
            data-component="timeline-quote"
            data-prevent-autofocus
            role="toolbar"
            aria-label={language.t("session.quote.actions")}
            class="fixed z-50 flex flex-col items-stretch gap-0.5 rounded-[8px] p-0.5 shadow-[var(--v2-elevation-raised)]"
            style={{
              top: `${place().top}px`,
              left: `${place().left}px`,
              visibility: size.height === 0 ? "hidden" : undefined,
            }}
            onMouseDown={(event) => event.preventDefault()}
          >
            <div class="flex items-center gap-0.5">
              <Show when={quote.state.truncated}>
                <span class="px-2 text-[13px] leading-[var(--line-height-compact)] text-v2-text-text-muted [font-weight:var(--font-weight-regular)]">
                  {language.t("session.quote.tooLong")}
                </span>
              </Show>
              <Tooltip
                value={
                  <>
                    {language.t("session.quote.addWithoutComment")}
                    <Keybind keys={[IS_MAC ? "⌥" : language.t("common.key.alt")]} variant="neutral" />
                  </>
                }
                placement="top"
                openDelay={800}
              >
                <Button
                  size="small"
                  variant="ghost"
                  icon="outline-quote"
                  disabled={quote.state.truncated}
                  onClick={(event: MouseEvent) => quote.add(event.altKey)}
                >
                  {language.t("session.quote.add")}
                </Button>
              </Tooltip>
              <Tooltip value={language.t("session.quote.translate")} placement="top" openDelay={800}>
                <Button
                  size="small"
                  variant="ghost"
                  icon="outline-globe"
                  disabled={quote.state.truncated || translating()}
                  onClick={() => quote.translate()}
                >
                  {language.t("session.quote.translate")}
                </Button>
              </Tooltip>
            </div>
            <Show when={quote.translation()}>
              <div
                data-slot="timeline-quote-translation"
                class="flex w-[320px] max-w-[calc(100vw-16px)] flex-col gap-1 px-2 pb-1.5 pt-1"
              >
                <Show when={translating()}>
                  <div class="flex items-center gap-2 text-[13px] leading-[var(--line-height-compact)] text-v2-text-text-muted">
                    <Loader width={14} height={14} />
                    <span>{language.t("session.quote.translating")}</span>
                  </div>
                </Show>
                <Show when={translated()}>
                  {(current) => (
                    <>
                      <p
                        data-slot="timeline-quote-translation-text"
                        dir="auto"
                        class="m-0 max-h-[240px] overflow-y-auto whitespace-pre-wrap text-[13px] leading-[var(--line-height-compact)] text-v2-text-text-base [overflow-wrap:anywhere]"
                      >
                        {current().text}
                      </p>
                      <div class="flex justify-end">
                        <Button size="small" variant="ghost" icon="outline-copy" onClick={() => copy(current().text)}>
                          {copied() === current().text ? language.t("common.copied") : language.t("common.copy")}
                        </Button>
                      </div>
                    </>
                  )}
                </Show>
                <Show when={failed()}>
                  {(current) => (
                    <div class="flex flex-col gap-1">
                      <div class="flex items-center justify-between gap-2">
                        <span class="text-[13px] leading-[var(--line-height-compact)] text-v2-text-text-muted">
                          {language.t(
                            current().reason === "limit"
                              ? "session.quote.translateTooLong"
                              : "session.quote.translateFailed",
                          )}
                        </span>
                        <Show when={current().reason !== "limit"}>
                          <Button
                            size="small"
                            variant="ghost"
                            icon="outline-rotate-clockwise"
                            onClick={() => quote.translate()}
                          >
                            {language.t("common.retry")}
                          </Button>
                        </Show>
                      </div>
                      <Show when={current().detail}>
                        <p
                          data-slot="timeline-quote-translation-error"
                          class="m-0 max-h-[96px] overflow-y-auto whitespace-pre-wrap text-[13px] leading-[var(--line-height-compact)] text-v2-text-text-muted [overflow-wrap:anywhere]"
                        >
                          {current().detail}
                        </p>
                      </Show>
                    </div>
                  )}
                </Show>
              </div>
            </Show>
          </div>
        </Portal>
      )}
    </Show>
  )
}

function measureQuote(
  root: HTMLElement,
  selected: TimelineSelection,
  horizontal?: { left: number; right: number; origin: number },
) {
  if (selected.range.collapsed || !selected.start.node.isConnected || !selected.end.node.isConnected) return
  const view = root.getBoundingClientRect()

  if (!view.height || !view.width) return
  const sticky = root.querySelector<HTMLElement>("[data-session-title]")

  const bounds = {
    top: view.top + (sticky?.offsetHeight ?? 0),
    bottom: view.bottom,
    left: view.left,
    right: view.right,
  }

  const rects = selectionRects(selected)

  if (!rects.length) return
  const first = characterRect(selected.start, false)
  const last = characterRect(selected.end, true)
  const top = first?.top ?? Math.min(...rects.map((rect) => rect.top))
  const bottom = last?.bottom ?? Math.max(...rects.map((rect) => rect.bottom))

  const visible = rects.filter(
    (rect) => rect.bottom > Math.max(bounds.top, top) && rect.top < Math.min(bounds.bottom, bottom),
  )

  const line =
    first?.height ?? rects.map((rect) => rect.height).sort((a, b) => a - b)[Math.floor(rects.length / 2)] ?? 0

  const horizontalRects = visible.length ? visible : rects

  return {
    bounds,
    extent: {
      top,
      bottom,
      left: horizontal
        ? horizontal.left + view.left - horizontal.origin
        : Math.min(...horizontalRects.map((rect) => rect.left)),
      right: horizontal
        ? horizontal.right + view.left - horizontal.origin
        : Math.max(...horizontalRects.map((rect) => rect.right)),
      short: bottom - top < line * (SHORT_LINES + 0.5),
      backward: selected.backward,
    },
  }
}

function sameRange(a: Range, b: Range) {
  return a.compareBoundaryPoints(Range.START_TO_START, b) === 0 && a.compareBoundaryPoints(Range.END_TO_END, b) === 0
}

function editable(node: Node) {
  return node instanceof HTMLElement && (/^(INPUT|TEXTAREA|SELECT)$/.test(node.tagName) || node.isContentEditable)
}
