// PMT ISSUE [261225]: the Desmos-style editable plot panel. The left column edits LaTeX statements (rendered with
// KaTeX), shows parameter sliders and line errors, and persists edits as a local draft; the right column draws the
// curves, vertical lines and draggable points. The document is rebuilt from the items and parsed in one memo, so
// the graph, sliders and errors always agree with what the user typed.
// PMT ISSUE [261225]: drawing pixels on a canvas is a rendering side effect driven by the viewport and document
// signals; the restricted-import escape hatch is the reason createEffect exists in this component.
// oxlint-disable-next-line no-restricted-imports -- the canvas repaint must subscribe to viewport and document signals.
import { createEffect, createMemo, createSignal, createUniqueId, For, onCleanup, onMount, Show } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { createResizeObserver } from "@solid-primitives/resize-observer"
import { Match } from "effect"
import type { Params, Storage } from "@vulkara/vkx/gui"
import { Icon } from "@vulkara/ui/icon"
import { IconButton } from "@vulkara/ui/icon-button"
import katex from "katex"
import { openDraft } from "./draft"
import {
  axisTicks,
  createEnvironment,
  dragPoint,
  formatTick,
  formatValue,
  isPointValue,
  latexName,
  parsePlot,
  pointValue,
  resolveParameters,
  serializeExpr,
  splitStatements,
  traceCurve,
  type Expr,
  type Plot,
  type PlotEnvironment,
  type PlotError,
  type PlotParam,
  type Viewport,
} from "./engine"

const DEFAULT_HEIGHT = 320

const INITIAL_WIDTH = 640

const DEFAULT_HALF_WIDTH = 10

const DEFAULT_HALF_HEIGHT = 5

const SERIES_COUNT = 6

// PMT ISSUE [261225]: points draw larger and grab within a matching radius now that the canvas replaced the SVG dots.
const POINT_RADIUS = 7

const POINT_HIT_RADIUS = 14

// PMT ISSUE [261225]: the expression panel resizes by dragging its divider, clamped to a usable range.
const MIN_PANEL_WIDTH = 160

const MAX_PANEL_RATIO = 0.6

type Palette = {
  readonly series: readonly string[]
  readonly grid: string
  readonly axis: string
  readonly tick: string
  readonly background: string
  readonly font: string
}

// PMT ISSUE [261225]: canvas colours come from the design tokens on the host; this fallback keeps the graph legible
// before the host resolves its custom properties. The font has no literal fallback: it comes from the host's computed
// code font so the user's font choice always applies.
const DEFAULT_PALETTE: Omit<Palette, "font"> = {
  series: ["#3b82f6", "#10b981", "#ef4444", "#f59e0b", "#06b6d4", "#9ca3af"],
  grid: "rgba(128, 128, 128, 0.25)",
  axis: "rgba(128, 128, 128, 0.5)",
  tick: "rgba(128, 128, 128, 0.85)",
  background: "#ffffff",
}

const ZOOM_IN = 1.25

const WHEEL_ZOOM = 0.0015

const MAX_ZOOM_RATIO = 512

export type Translate = (key: string, params?: Params) => string

export interface PlotBlockProps {
  // PMT ISSUE [261225]: host block identity, part of the draft key so same-source blocks stay independent.
  readonly blockId: string
  readonly code: string
  readonly sessionKey: string | undefined
  readonly storage: Storage
  readonly t: Translate
}

type Item = { readonly id: string; readonly latex: string }

export default function PlotBlock(props: PlotBlockProps) {
  // PMT ISSUE [261225]: an agent rewrite or a streaming edit changes `code`; rebuilding the panel restarts from
  // the new source and its own draft instead of keeping the old document.
  return (
    <Show keyed when={`${props.sessionKey ?? ""}\u0000${props.blockId}\u0000${props.code}`}>
      {(_key) => (
        <PlotPanel
          blockId={props.blockId}
          code={props.code}
          sessionKey={props.sessionKey}
          storage={props.storage}
          t={props.t}
        />
      )}
    </Show>
  )
}

function PlotPanel(props: PlotBlockProps) {
  let host: HTMLDivElement | undefined
  let panel: HTMLDivElement | undefined
  let frame: HTMLDivElement | undefined
  let canvas: HTMLCanvasElement | undefined
  let cachedPalette: Palette | undefined
  let cachedRect: DOMRect | undefined
  const [width, setWidth] = createSignal(INITIAL_WIDTH)
  const [height, setHeight] = createSignal(DEFAULT_HEIGHT)
  const [viewport, setViewport] = createSignal<Viewport>({ cx: 0, cy: 0, scale: 0 })
  // PMT ISSUE [261225]: distinguish panning from dragging a point so only the point drag rewrites the source.
  const [dragging, setDragging] = createSignal<"pan" | "point" | undefined>(undefined)
  const [fullscreen, setFullscreen] = createSignal(false)
  // PMT ISSUE [261225]: copying can fail when neither clipboard path works, so the button reports both outcomes.
  const [copyStatus, setCopyStatus] = createSignal<"idle" | "copied" | "failed">("idle")
  // PMT ISSUE [261225]: undefined keeps the CSS default width (240px, or 320px in full screen).
  const [panelWidth, setPanelWidth] = createSignal<number | undefined>(undefined)
  // PMT ISSUE [261225]: bumping this signal repaints the canvas with the new palette when the colour scheme changes.
  const [theme, setTheme] = createSignal(0)

  // PMT ISSUE [261225]: code block props are read-only; edits go to a local draft keyed by session, block and source.
  const draft = openDraft(props.storage, props.code, props.sessionKey, props.blockId)
  let sequence = 0
  const nextId = () => `item-${++sequence}`

  // PMT ISSUE [261225]: initial rows come from the block source, one item per statement.
  const sourceItems: readonly Item[] = splitStatements(props.code).map((entry, index) => ({
    id: `source-${index}`,
    latex: entry.text,
  }))

  const [edited, setEdited] = createSignal<readonly Item[] | undefined>(undefined)
  const [editing, setEditing] = createSignal<{ readonly id: string; readonly text: string } | undefined>(undefined)
  // PMT ISSUE [261225]: the empty row at the end of the list is a standing input slot, as in Desmos.
  const newRowId = "plot2d:new-row"

  // PMT ISSUE [261225]: the saved draft wins once storage loads, while local edits stay in `edited`.
  const stored = createMemo<readonly Item[] | undefined>(
    () => {
      const items = draft.value?.items

      if (!items || items.length === 0) return undefined

      return items.map((item, index) => ({ id: `draft-${index}`, latex: item.latex }))
    },
    undefined,
    {
      // PMT ISSUE [261225]: slider overrides rewrite the draft too; keep the same rows when only values changed, so the
      // expression list does not remount on every slider tick.
      equals: (previous, next) =>
        previous === next ||
        (previous !== undefined &&
          next !== undefined &&
          previous.length === next.length &&
          previous.every((item, index) => item.id === next[index]?.id && item.latex === next[index]?.latex)),
    },
  )

  // PMT ISSUE [261225]: user edits win while the draft loads; otherwise the saved draft wins over the block source.
  const items = () => edited() ?? stored() ?? sourceItems

  // PMT ISSUE [261225]: named `source`, not `document`: a local `document` would shadow the browser's for full screen.
  const source = createMemo(() => items().map((item) => item.latex).join("\n"))
  const plot = createMemo(() => parsePlot(source()))

  const [values, setValues] = createStore<Record<string, number>>({})

  // PMT ISSUE [261225]: restore persisted slider overrides once storage loads; a value changed locally before that wins.
  let hydrated = false

  createEffect(() => {
    const saved = draft.value

    if (hydrated || !saved) return
    hydrated = true

    for (const [name, value] of Object.entries(saved.values)) {
      if (values[name] === undefined) setValues(name, value)
    }
  })

  // PMT ISSUE [261225]: only slider overrides for parameters the current source still defines take effect.
  const overrides = createMemo<ReadonlyMap<string, number>>(() => {
    const map = new Map<string, number>()

    for (const param of plot().parameters) {
      const value = values[param.name]

      if (value !== undefined) map.set(param.name, value)
    }

    return map
  })

  // PMT ISSUE [261225]: graph drawing and readouts share one resolver built from the current document and sliders.
  const environment = createMemo(() => createEnvironment(plot(), overrides()))
  const resolved = createMemo(() => resolveParameters(plot(), overrides()))

  // PMT ISSUE [261225]: an edit that changes a parameter's definition line drops its stale override so the new text
  // wins; an untouched definition keeps the newer slider or dragged value.
  const pruneOverrides = (next: readonly Item[]) => {
    const rows = (entries: readonly Item[], parsed: Plot) =>
      new Map(
        parsed.parameters.flatMap((param) => {
          const row = entries[param.line - 1]

          return row ? [[param.name, row.latex] as const] : []
        }),
      )

    const before = rows(items(), plot())

    const after = rows(
      next,
      parsePlot(next.map((item) => item.latex).join("\n")),
    )

    return Object.fromEntries(Object.entries(values).filter(([name]) => before.get(name) === after.get(name)))
  }

  // PMT ISSUE [261225]: expressions and slider overrides persist together; `prune` is for expression edits, while
  // slider and point writes keep every current override.
  const persist = (next: readonly Item[], prune = false) => {
    const nextValues = prune ? pruneOverrides(next) : { ...values }

    if (prune) setValues(reconcile(nextValues))
    setEdited(next)
    draft.set({ items: next.map((item) => ({ latex: item.latex })), values: nextValues })
  }

  const setParamValue = (name: string, value: number) => {
    if (values[name] === value) return
    setValues(name, value)
    // PMT ISSUE [261225]: persist slider overrides as they change so reopening restores the value.
    draft.set({
      items: items().map((item) => ({ latex: item.latex })),
      values: { ...values, [name]: value },
    })
  }

  const startEdit = (item: Item) => setEditing({ id: item.id, text: item.latex })

  const commitEdit = (item: Item, text: string) => {
    const current = items()
    const index = current.findIndex((entry) => entry.id === item.id)

    if (index < 0) {
      setEditing(undefined)

      return
    }

    // PMT ISSUE [261225]: clear the editor before replacing the row; `For` remounts a row whose item object changed,
    // and with `editing` still set the remounted input starts with the old LaTeX and its unmount blur commits it back.
    setEditing(undefined)

    // PMT ISSUE [261225]: one row holds one statement, so semicolon-separated input splits into several rows and
    // statement line numbers keep matching item indexes.
    const pieces = splitStatements(text).map((entry) => entry.text)

    if (pieces.length === 0) {
      // PMT ISSUE [261225]: deleting a row discards overrides of parameters whose definition line vanished.
      persist(
        current.filter((_entry, position) => position !== index),
        true,
      )
    } else {
      const replacements = pieces.map((latex, offset) => ({
        id: offset === 0 ? item.id : nextId(),
        latex,
      }))

      // PMT ISSUE [261225]: editing a parameter's definition line drops its old override, so the new text wins.
      persist([...current.slice(0, index), ...replacements, ...current.slice(index + 1)], true)
    }
  }

  const cancelEdit = () => setEditing(undefined)

  const removeItem = (item: Item) => {
    // PMT ISSUE [261225]: removing a row discards overrides of parameters whose definition line vanished.
    persist(
      items().filter((entry) => entry.id !== item.id),
      true,
    )

    if (editing()?.id === item.id) setEditing(undefined)
  }

  // PMT ISSUE [261225]: the toolbar plus button focuses the standing empty row instead of inserting a hidden row.
  const startNew = () => {
    if (editing()?.id === newRowId) return
    setEditing({ id: newRowId, text: "" })
  }

  const commitNew = (text: string) => {
    const pieces = splitStatements(text).map((entry) => entry.text)

    if (pieces.length > 0) {
      const current = items()
      // PMT ISSUE [261225]: a new row that redefines a parameter replaces its old override with the typed value.
      persist([...current, ...pieces.map((latex) => ({ id: nextId(), latex }))], true)
    }

    setEditing(undefined)
  }

  const reset = () => {
    setValues(reconcile({}))
    // PMT ISSUE [261225]: reset drops persisted overrides too, and settles hydration so a late draft cannot restore them.
    hydrated = true
    draft.set({ items: [], values: {} })
    setEdited(undefined)
    setEditing(undefined)
  }

  let copyTimer: ReturnType<typeof setTimeout> | undefined

  const copyLabel = () =>
    Match.value(copyStatus()).pipe(
      Match.when("copied", () => props.t("copied")),
      Match.when("failed", () => props.t("copyFailed")),
      Match.orElse(() => props.t("copy")),
    )

  // PMT ISSUE [261225]: navigator.clipboard is missing in non-secure contexts, so fall back to a temporary textarea.
  const copyWithSelection = (text: string): boolean => {
    const area = document.createElement("textarea")
    area.value = text
    area.setAttribute("readonly", "")
    area.style.position = "fixed"
    area.style.opacity = "0"
    document.body.appendChild(area)
    area.select()

    try {
      return document.execCommand("copy")
    } finally {
      area.remove()
    }
  }

  // PMT ISSUE [261225]: copying writes the reconstructed LaTeX document, not the untouched block source.
  const copySource = () => {
    const finish = (ok: boolean) => {
      setCopyStatus(ok ? "copied" : "failed")
      clearTimeout(copyTimer)
      copyTimer = setTimeout(() => setCopyStatus("idle"), 1600)
    }

    const fallback = () => finish(copyWithSelection(source()))
    const clipboard = navigator.clipboard

    if (!clipboard) {
      fallback()

      return
    }

    void clipboard.writeText(source()).then(
      () => finish(true),
      fallback,
    )
  }

  // PMT ISSUE [261225]: clear a pending copy-reset timer when the panel unmounts.
  onCleanup(() => clearTimeout(copyTimer))

  // PMT ISSUE [261225]: dragging a constant coordinate writes the canonical LaTeX back into its own row while
  // keeping the original left-hand side (`p = ...`).
  const rewritePoint = (line: number, expr: Expr): boolean => {
    const index = line - 1
    const current = items()
    const item = current[index]

    if (!item) return false
    const rendered = serializeExpr(expr)
    const equals = item.latex.indexOf("=")
    const latex = equals === -1 ? rendered : `${item.latex.slice(0, equals).trim()} = ${rendered}`
    setEdited(current.map((entry, position) => (position === index ? { id: entry.id, latex } : entry)))

    return true
  }

  // A scale of zero means "fit the viewport"; the first zoom or pan pins the current fitted scale.
  const baseScale = () =>
    Math.min(width() / (DEFAULT_HALF_WIDTH * 2), height() / (DEFAULT_HALF_HEIGHT * 2))

  const view = createMemo<Viewport>(() => {
    const current = viewport()

    return { cx: current.cx, cy: current.cy, scale: current.scale || baseScale() }
  })

  const bounds = createMemo(() => {
    const { cx, cy, scale } = view()
    const halfWidth = width() / 2 / scale
    const halfHeight = height() / 2 / scale

    return { xMin: cx - halfWidth, xMax: cx + halfWidth, yMin: cy - halfHeight, yMax: cy + halfHeight }
  })

  const grid = createMemo(() => {
    const { cx, cy, scale } = view()
    const { xMin, xMax, yMin, yMax } = bounds()
    const w = width()
    const h = height()
    const toX = (value: number) => w / 2 + (value - cx) * scale
    const toY = (value: number) => h / 2 - (value - cy) * scale
    const xTicks = axisTicks(xMin, xMax, Math.max(2, Math.floor(w / 80)))
    const yTicks = axisTicks(yMin, yMax, Math.max(2, Math.floor(h / 56)))
    const originX = toX(0)
    const originY = toY(0)
    const xLabelY = originY >= 0 && originY <= h ? Math.min(h - 8, originY + 16) : h - 8
    const yLabelX = originX >= 0 && originX <= w ? Math.max(8, originX - 8) : 8

    return {
      xLines: xTicks.filter((value) => value !== 0).map(toX),
      yLines: yTicks.filter((value) => value !== 0).map(toY),
      xAxis: originY >= 0 && originY <= h ? originY : undefined,
      yAxis: originX >= 0 && originX <= w ? originX : undefined,
      // PMT ISSUE [261225]: a single flatMap pass keeps the visible labels in one pass with the anti-slop rule.
      xLabels: xTicks.flatMap((value) => {
        const x = toX(value)

        return x >= 16 && x <= w - 16 ? [{ text: formatTick(value), x, y: xLabelY }] : []
      }),
      yLabels: yTicks.flatMap((value) => {
        const y = toY(value)

        return value !== 0 && y >= 12 && y <= h - 12 ? [{ text: formatTick(value), x: yLabelX, y }] : []
      }),
    }
  })

  // PMT ISSUE [261225]: without the host element there is no resolved font to draw ticks with yet, so skip painting.
  const palette = (): Palette | undefined => {
    if (cachedPalette) return cachedPalette

    const element = host

    if (!element) return undefined
    const style = getComputedStyle(element)
    const read = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback

    // PMT ISSUE [261225]: read the graph colours once and invalidate them when the colour scheme flips.
    cachedPalette = {
      series: DEFAULT_PALETTE.series.map((fallback, index) => read(`--plot-series-${index}`, fallback)),
      grid: read("--v2-border-border-muted", DEFAULT_PALETTE.grid),
      axis: read("--v2-border-border-strong", DEFAULT_PALETTE.axis),
      tick: read("--v2-text-text-faint", DEFAULT_PALETTE.tick),
      background: read("--v2-background-bg-layer-02", DEFAULT_PALETTE.background),
      // PMT ISSUE [261225]: the tick font is whatever code font the host resolved; never a literal family fallback.
      font: read("--font-family-mono", style.fontFamily),
    }

    return cachedPalette
  }

  // PMT ISSUE [261225]: canvas redraws the whole frame: grid, axes, ticks, curves, vertical rules and points.
  const paint = () => {
    const element = canvas

    if (!element) return
    const w = width()
    const h = height()

    if (w <= 0 || h <= 0) return
    const ratio = window.devicePixelRatio || 1
    const pixelWidth = Math.round(w * ratio)
    const pixelHeight = Math.round(h * ratio)

    if (element.width !== pixelWidth) element.width = pixelWidth

    if (element.height !== pixelHeight) element.height = pixelHeight
    const context = element.getContext("2d")

    if (!context) return
    const colors = palette()

    if (!colors) return
    context.setTransform(ratio, 0, 0, ratio, 0, 0)
    context.clearRect(0, 0, w, h)
    // PMT ISSUE [261225]: odd canvas sizes need a half-pixel offset so 1px grid and axis lines stay crisp.
    const crisp = (value: number) => Math.round(value) + 0.5
    const ruler = grid()

    context.strokeStyle = colors.grid
    context.lineWidth = 1
    context.beginPath()

    for (const x of ruler.xLines) {
      context.moveTo(crisp(x), 0)
      context.lineTo(crisp(x), h)
    }

    for (const y of ruler.yLines) {
      context.moveTo(0, crisp(y))
      context.lineTo(w, crisp(y))
    }

    context.stroke()
    context.strokeStyle = colors.axis
    context.beginPath()

    if (ruler.xAxis !== undefined) {
      const y = crisp(ruler.xAxis)

      context.moveTo(0, y)
      context.lineTo(w, y)
    }

    if (ruler.yAxis !== undefined) {
      const x = crisp(ruler.yAxis)

      context.moveTo(x, 0)
      context.lineTo(x, h)
    }

    context.stroke()
    context.fillStyle = colors.tick
    context.font = `11px ${colors.font}`
    context.textBaseline = "alphabetic"
    context.textAlign = "center"

    for (const label of ruler.xLabels) context.fillText(label.text, label.x, label.y)
    context.textBaseline = "middle"
    context.textAlign = "right"

    for (const label of ruler.yLabels) context.fillText(label.text, label.x, label.y)
    const current = view()
    const resolver = environment()

    context.lineWidth = 2
    context.lineJoin = "round"
    context.lineCap = "round"

    for (const curve of plot().curves) {
      const stroke = colors.series[curve.color % colors.series.length]

      if (!stroke) continue

      context.strokeStyle = stroke
      context.beginPath()
      traceCurve(
        (x) => resolver.evaluateAt(curve.expr, curve.argument, x),
        current,
        w,
        h,
        (px, py, move) => {
          if (move) context.moveTo(px, py)
          else context.lineTo(px, py)
        },
      )
      context.stroke()
    }

    for (const line of plot().verticals) {
      const value = resolver.value(line.expr)

      if (isPointValue(value) || !Number.isFinite(value)) continue
      const stroke = colors.series[line.color % colors.series.length]

      if (!stroke) continue

      const x = crisp(w / 2 + (value - current.cx) * current.scale)

      context.save()
      context.strokeStyle = stroke
      context.lineWidth = 1.5
      context.setLineDash([4, 4])
      context.beginPath()
      context.moveTo(x, 0)
      context.lineTo(x, h)
      context.stroke()
      context.restore()
    }

    for (const point of plot().points) {
      const position = projectPoint(point.expr, resolver, current, w, h)

      if (!position) continue
      const fill = colors.series[point.color % colors.series.length]

      if (!fill) continue

      context.beginPath()
      // PMT ISSUE [261225]: draw the point larger so it reads clearly on the canvas.
      context.arc(position.x, position.y, POINT_RADIUS, 0, Math.PI * 2)
      context.fillStyle = fill
      context.fill()
      context.strokeStyle = colors.background
      context.lineWidth = 2
      context.stroke()
    }
  }

  // PMT ISSUE [261225]: repaint on every viewport, document, size or theme change; drawing a canvas is a side effect.
  createEffect(() => {
    void theme()
    paint()
  })

  const clampScale = (scale: number) => {
    const base = baseScale()

    return Math.min(base * MAX_ZOOM_RATIO, Math.max(base / MAX_ZOOM_RATIO, scale))
  }

  const resetView = () => setViewport({ cx: 0, cy: 0, scale: 0 })

  const zoomBy = (factor: number) => {
    const current = view()
    setViewport({ cx: current.cx, cy: current.cy, scale: clampScale(current.scale * factor) })
  }

  // PMT ISSUE [261225]: the divider between the expression list and the graph drags left and right to resize the panel.
  const startResize = (event: PointerEvent) => {
    if (event.button !== 0) return
    const divider = event.currentTarget
    const root = host

    // PMT ISSUE [261225]: currentTarget arrives as an EventTarget; narrow it to the divider element before capturing.
    if (!(divider instanceof HTMLElement) || !root || !panel) return
    event.preventDefault()
    divider.setPointerCapture(event.pointerId)
    const startX = event.clientX
    const startWidth = panel.getBoundingClientRect().width
    const limit = Math.max(MIN_PANEL_WIDTH, root.getBoundingClientRect().width * MAX_PANEL_RATIO)

    const move = (next: PointerEvent) => {
      const raw = startWidth + next.clientX - startX

      // PMT ISSUE [261225]: snap to the 4px layout grid so the panel width stays on the design scale.
      setPanelWidth(Math.round(Math.max(MIN_PANEL_WIDTH, Math.min(raw, limit)) / 4) * 4)
    }

    const end = () => {
      divider.removeEventListener("pointermove", move)
      divider.removeEventListener("pointerup", end)
      divider.removeEventListener("pointercancel", end)
      divider.removeEventListener("lostpointercapture", end)
    }

    divider.addEventListener("pointermove", move)
    divider.addEventListener("pointerup", end)
    divider.addEventListener("pointercancel", end)
    divider.addEventListener("lostpointercapture", end)
  }

  // PMT ISSUE [261225]: the full screen button asks the browser for native full screen on the card, so Escape
  // leaves it without any overlay plumbing.
  const toggleFullscreen = () => {
    const element = host

    if (!element) return

    if (document.fullscreenElement === element) {
      void document.exitFullscreen()

      return
    }

    void element.requestFullscreen().catch(() => undefined)
  }

  createResizeObserver(
    () => frame,
    ({ width: measuredWidth, height: measuredHeight }) => {
      // PMT ISSUE [261225]: the canvas resized, so drop the cached gesture rect with it.
      cachedRect = undefined

      if (measuredWidth > 0) setWidth(measuredWidth)

      if (measuredHeight > 0) setHeight(measuredHeight)
    },
  )

  onMount(() => {
    const graph = canvas

    if (!graph) return
    const measured = frame?.getBoundingClientRect()

    if (measured && measured.width > 0) setWidth(measured.width)

    if (measured && measured.height > 0) setHeight(measured.height)

    // PMT ISSUE [261225]: the canvas palette and tick font come from CSS variables on the root, so a colour scheme or
    // font choice change repaints the graph.
    const themeObserver = new MutationObserver(() => {
      cachedPalette = undefined
      setTheme((value) => value + 1)
    })

    themeObserver.observe(document.documentElement, {
      attributes: true,
      // PMT ISSUE [261225]: `<Font>` writes --font-family-* as inline style on the root, so style changes must repaint.
      attributeFilter: ["data-color-scheme", "style"],
    })

    let drag:
      | {
          readonly kind: "pan"
          readonly pointerX: number
          readonly pointerY: number
          readonly cx: number
          readonly cy: number
          readonly scale: number
          readonly rect: DOMRect
        }
      | { readonly kind: "point"; readonly index: number; readonly rect: DOMRect }
      | undefined

    // PMT ISSUE [261225]: flag whether a drag rewrote the point row, so only that drag persists the edit.
    let pointEdited = false

    // PMT ISSUE [261225]: pointer events arrive faster than frames; coalesce pan, wheel and point drags into one
    // update per animation frame so full-screen panning recomputes and repaints the graph only once a frame.
    type Pending =
      | { readonly kind: "view"; readonly viewport: Viewport }
      | { readonly kind: "point"; readonly index: number; readonly x: number; readonly y: number }

    // PMT ISSUE [261225]: the latest coalesced gesture work, applied by the scheduled animation frame.
    let pending: Pending | undefined
    let frameId: number | undefined

    const applyPending = (value: Pending) => {
      if (value.kind === "view") {
        setViewport(value.viewport)

        return
      }

      const point = plot().points[value.index]

      if (!point) return
      // PMT ISSUE [261225]: a dragged coordinate may invert a slider variable or rewrite its constant value.
      const result = dragPoint(plot(), overrides(), point, pointValue([value.x, value.y]))

      if (!result) return

      for (const [name, value] of result.values) {
        // PMT ISSUE [261225]: a dragged point can update parameter values without rewriting its row; mark the drag
        // edited so endDrag persists those values too.
        if (values[name] === value) continue
        setValues(name, value)
        pointEdited = true
      }

      if (result.expr && rewritePoint(point.line, result.expr)) pointEdited = true
    }

    const schedule = (value: Pending) => {
      pending = value

      if (frameId !== undefined) return
      frameId = requestAnimationFrame(() => {
        frameId = undefined
        const next = pending

        pending = undefined

        if (next) applyPending(next)
      })
    }

    const flushPending = () => {
      if (frameId !== undefined) {
        cancelAnimationFrame(frameId)
        frameId = undefined
      }

      const next = pending

      pending = undefined

      if (next) applyPending(next)
    }

    const toWorld = (event: PointerEvent, rect: DOMRect) => {
      if (rect.width === 0 || rect.height === 0) return undefined
      const current = view()
      const px = ((event.clientX - rect.left) / rect.width) * width()
      const py = ((event.clientY - rect.top) / rect.height) * height()

      return {
        x: current.cx + (px - width() / 2) / current.scale,
        y: current.cy - (py - height() / 2) / current.scale,
      }
    }

    // PMT ISSUE [261225]: canvas has no DOM point markers, so hit-test the projected points against the grab radius.
    const hitPoint = (sx: number, sy: number) => {
      const w = width()
      const h = height()
      const current = view()
      const resolver = environment()
      let best: number | undefined
      let bestDistance = POINT_HIT_RADIUS

      for (const [index, point] of plot().points.entries()) {
        // PMT ISSUE [261225]: only points whose expression is a direct point literal are draggable; a computed
        // point such as `q = p + (1, 0)` lets the gesture pan the graph instead.
        if (point.expr.type !== "point") continue
        const position = projectPoint(point.expr, resolver, current, w, h)

        if (!position) continue
        const distance = Math.hypot(position.x - sx, position.y - sy)

        if (distance > bestDistance) continue
        best = index
        bestDistance = distance
      }

      return best
    }

    const pointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return
      flushPending()
      // PMT ISSUE [261225]: measure the graph once per gesture; per-move reads forced a layout on the full-screen graph.
      const rect = graph.getBoundingClientRect()

      if (rect.width === 0 || rect.height === 0) return
      cachedRect = rect
      const sx = ((event.clientX - rect.left) / rect.width) * width()
      const sy = ((event.clientY - rect.top) / rect.height) * height()
      const index = hitPoint(sx, sy)

      if (index !== undefined) {
        event.preventDefault()
        drag = { kind: "point", index, rect }
        pointEdited = false
        graph.setPointerCapture(event.pointerId)
        setDragging("point")

        return
      }

      const current = view()
      drag = {
        kind: "pan",
        pointerX: event.clientX,
        pointerY: event.clientY,
        cx: current.cx,
        cy: current.cy,
        scale: current.scale,
        rect,
      }
      graph.setPointerCapture(event.pointerId)
      setDragging("pan")
    }

    const pointerMove = (event: PointerEvent) => {
      if (!drag) return

      if (drag.kind === "point") {
        const world = toWorld(event, drag.rect)

        if (!world) return
        schedule({ kind: "point", index: drag.index, x: world.x, y: world.y })

        return
      }

      const { rect } = drag

      if (rect.width === 0 || rect.height === 0) return
      const dx = ((event.clientX - drag.pointerX) / rect.width) * width()
      const dy = ((event.clientY - drag.pointerY) / rect.height) * height()
      schedule({
        kind: "view",
        viewport: { cx: drag.cx - dx / drag.scale, cy: drag.cy + dy / drag.scale, scale: drag.scale },
      })
    }

    const endDrag = () => {
      if (!drag) return
      // PMT ISSUE [261225]: apply the last coalesced frame before the drag ends, then persist a rewritten point.
      flushPending()
      const pointDrag = drag.kind === "point"
      drag = undefined
      setDragging(undefined)

      // PMT ISSUE [261225]: persist the rewritten point and its parameter values once the drag ends instead of on
      // every pointer move.
      if (pointDrag && pointEdited) {
        pointEdited = false
        persist(items())
      }
    }

    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      // PMT ISSUE [261225]: reuse the gesture rect when there is one instead of forcing a layout on every wheel tick.
      const rect = cachedRect ?? graph.getBoundingClientRect()

      if (rect.width === 0 || rect.height === 0) return
      const current = pending?.kind === "view" ? pending.viewport : view()
      const w = width()
      const h = height()
      const sx = ((event.clientX - rect.left) / rect.width) * w
      const sy = ((event.clientY - rect.top) / rect.height) * h
      const worldX = current.cx + (sx - w / 2) / current.scale
      const worldY = current.cy - (sy - h / 2) / current.scale
      const scale = clampScale(current.scale * Math.exp(-event.deltaY * WHEEL_ZOOM))
      // Keep the point under the pointer fixed while the scale changes.
      schedule({
        kind: "view",
        viewport: {
          cx: worldX - (sx - w / 2) / scale,
          cy: worldY + (sy - h / 2) / scale,
          scale,
        },
      })
    }

    // PMT ISSUE [261225]: Escape is handled by the browser; only the signal and the fitted view follow the change.
    const fullscreenChange = () => {
      const active = document.fullscreenElement === host

      if (active === fullscreen()) return
      flushPending()
      // PMT ISSUE [261225]: the graph's box changes with the full screen transition, so the cached rect no longer holds.
      cachedRect = undefined
      // PMT ISSUE [261225]: each mode has its own default panel width; drop a dragged width on the transition.
      setPanelWidth(undefined)
      setFullscreen(active)
      setViewport({ cx: 0, cy: 0, scale: 0 })
    }

    graph.addEventListener("pointerdown", pointerDown)
    graph.addEventListener("pointermove", pointerMove)
    graph.addEventListener("pointerup", endDrag)
    graph.addEventListener("pointercancel", endDrag)
    graph.addEventListener("lostpointercapture", endDrag)
    graph.addEventListener("wheel", wheel, { passive: false })
    document.addEventListener("fullscreenchange", fullscreenChange)

    onCleanup(() => {
      if (frameId !== undefined) cancelAnimationFrame(frameId)
      themeObserver.disconnect()
      graph.removeEventListener("pointerdown", pointerDown)
      graph.removeEventListener("pointermove", pointerMove)
      graph.removeEventListener("pointerup", endDrag)
      graph.removeEventListener("pointercancel", endDrag)
      graph.removeEventListener("lostpointercapture", endDrag)
      graph.removeEventListener("wheel", wheel)
      document.removeEventListener("fullscreenchange", fullscreenChange)
    })
  })

  return (
    // PMT ISSUE [261225]: the root is the native full screen target; the canvas div is measured for its height.
    <div
      ref={host}
      data-component="markdown-plot"
      // PMT ISSUE [261225]: a dragged panel width overrides the CSS default through the layout's width token.
      style={panelWidth() === undefined ? undefined : `--plot-panel-width: ${panelWidth()}px`}
    >
      <div ref={panel} data-slot="plot-panel">
        <div data-slot="plot-list">
          <For each={items()}>
            {(item, index) => (
              <ItemRow
                item={item}
                index={index()}
                plot={plot()}
                resolved={resolved}
                environment={environment}
                editing={editing()?.id === item.id ? { text: editing()?.text ?? "" } : undefined}
                t={props.t}
                onStartEdit={() => startEdit(item)}
                onCommit={(text) => commitEdit(item, text)}
                onCancel={cancelEdit}
                onRemove={() => removeItem(item)}
                // PMT ISSUE [261225]: slider changes both update the graph and persist the override in the draft.
                onInput={(name, value) => setParamValue(name, value)}
              />
            )}
          </For>
          {/* PMT ISSUE [261225]: like Desmos, the next expression always has an empty input row at the list's end. */}
          <div data-slot="plot-item" data-row="new">
            <span data-slot="plot-item-index" aria-hidden="true">
              {items().length + 1}
            </span>
            {/* PMT ISSUE [261225]: drop the swatch on the new row so its input spans the whole list width. */}
            <div data-slot="plot-item-body">
              <div data-slot="plot-item-row">
                <Show
                  when={editing()?.id === newRowId}
                  fallback={
                    <button
                      type="button"
                      data-slot="plot-item-new"
                      aria-label={props.t("add")}
                      title={props.t("add")}
                      onClick={startNew}
                    />
                  }
                >
                  <ParamEditor
                    value={editing()?.text ?? ""}
                    placeholder={props.t("placeholder")}
                    onCommit={commitNew}
                    onCancel={cancelEdit}
                  />
                </Show>
              </div>
            </div>
          </div>
        </div>
        <div data-slot="plot-toolbar">
          {/* PMT ISSUE [261225]: the standing empty row is the only add entry; the toolbar plus button was redundant. */}
          <IconButton
            type="button"
            size="small"
            variant="ghost"
            // PMT ISSUE [261225]: the copy button reports failures as well as success.
            aria-label={copyLabel()}
            title={copyLabel()}
            // PMT ISSUE [261225]: `checkmark` is not a catalog icon name, so Icon fell back to plus; use `check`.
            icon={<Icon name={copyStatus() === "copied" ? "check" : "outline-copy"} />}
            onClick={copySource}
          />
          <IconButton
            type="button"
            size="small"
            variant="ghost"
            aria-label={props.t("reset")}
            title={props.t("reset")}
            icon={<Icon name="outline-reset" />}
            onClick={reset}
          />
        </div>
      </div>
      {/* PMT ISSUE [261225]: a draggable divider lets the user widen the expression panel left or right. */}
      <div
        data-slot="plot-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label={props.t("resizePanel")}
        onPointerDown={startResize}
      />
      <div ref={frame} data-slot="plot-canvas">
        {/* PMT ISSUE [261225]: draw on a canvas: replacing a full-screen SVG path every frame stalled panning. */}
        <canvas
          ref={canvas}
          data-slot="plot-graph"
          data-dragging={dragging() === "pan" ? "" : undefined}
          role="img"
          aria-label={props.t("graph")}
        />
        <div data-slot="plot-controls">
          <IconButton
            type="button"
            size="small"
            variant="ghost"
            aria-label={props.t("zoomIn")}
            title={props.t("zoomIn")}
            icon={<Icon name="outline-magnifier-plus" />}
            onClick={() => zoomBy(ZOOM_IN)}
          />
          <IconButton
            type="button"
            size="small"
            variant="ghost"
            aria-label={props.t("zoomOut")}
            title={props.t("zoomOut")}
            icon={<Icon name="outline-magnifier-minus" />}
            onClick={() => zoomBy(1 / ZOOM_IN)}
          />
          <IconButton
            type="button"
            size="small"
            variant="ghost"
            aria-label={props.t("resetView")}
            title={props.t("resetView")}
            icon={<Icon name="outline-reset" />}
            onClick={resetView}
          />
          {/* PMT ISSUE [261225]: one toggle button opens native full screen and turns into the exit mark inside it. */}
          <IconButton
            type="button"
            size="small"
            variant="ghost"
            aria-label={fullscreen() ? props.t("exitFullscreen") : props.t("fullscreen")}
            title={fullscreen() ? props.t("exitFullscreen") : props.t("fullscreen")}
            icon={<Icon name={fullscreen() ? "outline-xmark" : "outline-expand"} />}
            onClick={toggleFullscreen}
          />
        </div>
      </div>
    </div>
  )
}

function ItemRow(props: {
  readonly item: Item
  readonly index: number
  readonly plot: Plot
  readonly resolved: () => ReadonlyMap<string, number>
  readonly environment: () => PlotEnvironment
  readonly editing: { readonly text: string } | undefined
  readonly t: Translate
  readonly onStartEdit: () => void
  readonly onCommit: (text: string) => void
  readonly onCancel: () => void
  readonly onRemove: () => void
  readonly onInput: (name: string, value: number) => void
}) {
  // Statement line numbers are one-based and each row is one line of the document, so the index maps directly.
  const line = () => props.index + 1
  const parameters = () => props.plot.parameters.filter((param) => param.line === line())
  const point = () => props.plot.points.find((entry) => entry.line === line())

  // PMT ISSUE [261225]: a single flatMap pass keeps only the derived scalar names (plain assignments) defined on this row.
  const derived = () =>
    [...props.plot.definitions.entries()].flatMap(([name, definition]) =>
      definition.line === line() && !props.plot.parameters.some((param) => param.name === name) ? [name] : [],
    )

  // PMT ISSUE [261225]: a row draws at most one curve, vertical line or point; reuse its palette color for the swatch.
  const color = () =>
    point()?.color ??
    props.plot.curves.find((curve) => curve.line === line())?.color ??
    props.plot.verticals.find((vertical) => vertical.line === line())?.color

  // PMT ISSUE [261225]: the swatch series index mirrors the SVG series index so colors stay paired.
  const series = () => {
    const value = color()

    return value === undefined ? undefined : String(value % SERIES_COUNT)
  }

  // PMT ISSUE [261225]: the swatch shows a dot for points and a stroke for curves and vertical lines.
  const kind = () => (point() ? "point" : color() !== undefined ? "line" : undefined)

  // PMT ISSUE [261225]: errors are scoped to the row whose statement produced them.
  const errors = () => props.plot.errors.filter((error) => error.line === line())

  // PMT ISSUE [261225]: a named point reads out its evaluated coordinates below its row.
  const coords = () => {
    const entry = point()

    if (!entry) return undefined
    const value = props.environment().value(entry.expr)

    if (!isPointValue(value) || value.coords.length !== 2) return undefined

    return `(${value.coords.map(formatValue).join(", ")})`
  }

  return (
    <div data-slot="plot-item" data-series={series()} data-editing={props.editing ? "" : undefined}>
      {/* PMT ISSUE [261225]: Desmos numbers each row so a new expression lands at the next line number. */}
      <span data-slot="plot-item-index" aria-hidden="true">
        {props.index + 1}
      </span>
      <span data-slot="plot-item-swatch" data-kind={kind()} aria-hidden="true" />
      <div data-slot="plot-item-body">
        <div data-slot="plot-item-row">
          <Show
            when={props.editing}
            fallback={
              <button
                type="button"
                data-slot="plot-item-label"
                title={props.t("edit")}
                aria-label={props.t("edit")}
                onClick={props.onStartEdit}
                innerHTML={katex.renderToString(props.item.latex, { throwOnError: false, strict: "ignore" })}
              />
            }
          >
            <ParamEditor
              value={props.editing?.text ?? ""}
              placeholder={props.t("placeholder")}
              onCommit={props.onCommit}
              onCancel={props.onCancel}
            />
          </Show>
          <Show when={!props.editing}>
            <button
              type="button"
              data-slot="plot-item-remove"
              aria-label={props.t("remove")}
              title={props.t("remove")}
              onClick={props.onRemove}
            >
              <Icon name="outline-xmark" size="small" />
            </button>
          </Show>
        </div>
        <For each={parameters()}>
          {(param) => (
            <ParameterSlider
              param={param}
              value={props.resolved().get(param.name) ?? param.value}
              t={props.t}
              onInput={(value) => props.onInput(param.name, value)}
            />
          )}
        </For>
        <For each={derived()}>
          {(name) => (
            <span data-slot="plot-readout">= {formatValue(props.resolved().get(name) ?? Number.NaN)}</span>
          )}
        </For>
        <Show when={coords()}>{(value) => <span data-slot="plot-readout">{value()}</span>}</Show>
        <Show when={errors().length > 0}>
          <div data-slot="plot-errors">
            <For each={errors()}>{(error) => <span>{errorMessage(props.t, error)}</span>}</For>
          </div>
        </Show>
      </div>
    </div>
  )
}

function ParamEditor(props: {
  readonly value: string
  readonly placeholder: string
  readonly onCommit: (text: string) => void
  readonly onCancel: () => void
}) {
  let input: HTMLInputElement | undefined
  let closed = false

  // PMT ISSUE [261225]: Enter and blur commit, Escape cancels; the flag stops the unmount blur from committing twice.
  const commit = () => {
    if (closed) return
    closed = true
    props.onCommit(input?.value ?? "")
  }

  const cancel = () => {
    if (closed) return
    closed = true
    props.onCancel()
  }

  // PMT ISSUE [261225]: an editor torn down by a row change must not treat the removal blur as a commit.
  onCleanup(() => {
    closed = true
  })

  onMount(() => {
    input?.focus()
    input?.select()
  })

  return (
    <input
      ref={input}
      data-slot="plot-item-input"
      value={props.value}
      placeholder={props.placeholder}
      spellcheck={false}
      autocomplete="off"
      aria-label={props.placeholder}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault()
          commit()

          return
        }

        if (event.key === "Escape") {
          event.preventDefault()
          event.stopPropagation()
          cancel()
        }
      }}
      onBlur={commit}
    />
  )
}

function ParameterSlider(props: {
  readonly param: PlotParam
  readonly value: number
  readonly t: Translate
  readonly onInput: (value: number) => void
}) {
  const controlID = createUniqueId()

  return (
    <div data-slot="plot-param">
      <label
        data-slot="plot-param-name"
        for={controlID}
        innerHTML={katex.renderToString(latexName(props.param.name), { throwOnError: false, strict: "ignore" })}
      />
      <input
        data-slot="plot-param-range"
        id={controlID}
        type="range"
        min={props.param.min}
        max={props.param.max}
        step={props.param.step}
        value={props.value}
        aria-label={props.t("parameter", { name: props.param.name })}
        onInput={(event) => props.onInput(event.currentTarget.valueAsNumber)}
      />
      <input
        data-slot="plot-param-value"
        type="number"
        min={props.param.min}
        max={props.param.max}
        step={props.param.step}
        value={props.value}
        aria-label={props.t("parameterValue", { name: props.param.name })}
        onChange={(event) => {
          const next = event.currentTarget.valueAsNumber

          // Accept any finite number, even past the slider's range: the slider then pins at its end while the
          // expression still uses the typed value.
          if (Number.isFinite(next)) props.onInput(next)
          event.currentTarget.value = String(Number.isFinite(next) ? next : props.value)
        }}
      />
    </div>
  )
}

// PMT ISSUE [261225]: canvas drawing and point hit-testing share one world-to-pixel projection for point values.
function projectPoint(
  expr: Expr,
  environment: PlotEnvironment,
  viewport: Viewport,
  width: number,
  height: number,
) {
  const value = environment.value(expr)

  if (!isPointValue(value) || value.coords.length !== 2) return undefined
  const x = value.coords[0]
  const y = value.coords[1]

  if (x === undefined || y === undefined || !Number.isFinite(x) || !Number.isFinite(y)) return undefined

  return {
    x: width / 2 + (x - viewport.cx) * viewport.scale,
    y: height / 2 - (y - viewport.cy) * viewport.scale,
  }
}

function errorMessage(t: Translate, error: PlotError): string {
  switch (error.kind) {
    case "syntax":
      return t("error.syntax", { line: error.line, column: error.column })
    case "function":
      return t("error.function", { line: error.line, name: error.name })
    case "arity":
      return t("error.arity", { line: error.line, name: error.name })
    case "assignment":
      return t("error.assignment", { line: error.line })
    case "reserved":
      return t("error.reserved", { line: error.line, name: error.name })
    case "range":
      return t("error.range", { line: error.line })
    case "cycle":
      return t("error.cycle", { line: error.line, name: error.name })
    case "value":
      return t("error.value", { line: error.line })
    case "point":
      return t("error.point", { line: error.line })
  }
}
