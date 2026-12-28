// PMT ISSUE [261225]: the 2D plot block keeps the editable expression workspace shared with `plot3d` and contributes
// the canvas renderer: grid, axes, ticks, curves, vertical rules and draggable points. The document is rebuilt from
// the rows and parsed in one memo, so the graph, sliders and errors always agree with what the user typed.
// PMT ISSUE [261225]: drawing pixels on a canvas is a rendering side effect driven by the viewport and document
// signals; the restricted-import escape hatch is the reason createEffect exists in this component.
// oxlint-disable-next-line no-restricted-imports -- the canvas repaint must subscribe to viewport and document signals.
import { createEffect, createMemo, createSignal, onCleanup, onMount, Show } from "solid-js"
import { createResizeObserver } from "@solid-primitives/resize-observer"
import { formatValue } from "../core/syntax"
import {
  buildRowView,
  GraphControls,
  PlotWorkspace,
  type GraphApi,
  type PlotBlockProps,
  type Translate,
} from "../shared/panel"
import { SERIES_COUNT } from "../shared/palette"
import {
  axisTicks,
  createEnvironment,
  dragPoint,
  formatTick,
  isPointValue,
  parsePlot,
  pointValue,
  resolveParameters,
  traceCurve,
  type Expr,
  type Plot,
  type PlotEnvironment,
  type Viewport,
} from "./engine"

export type { PlotBlockProps, Translate } from "../shared/panel"

const DEFAULT_HEIGHT = 320

const INITIAL_WIDTH = 640

const DEFAULT_HALF_WIDTH = 10

const DEFAULT_HALF_HEIGHT = 5

// PMT ISSUE [261225]: points draw larger and grab within a matching radius now that the canvas replaced the SVG dots.
const POINT_RADIUS = 7

const POINT_HIT_RADIUS = 14

const ZOOM_IN = 1.25

const WHEEL_ZOOM = 0.0015

const MAX_ZOOM_RATIO = 512

const describeRow = (
  plot: Plot,
  line: number,
  environment: PlotEnvironment,
  resolved: ReadonlyMap<string, number>,
) => {
  const point = plot.points.find((entry) => entry.line === line)

  const color =
    point?.color ??
    plot.curves.find((curve) => curve.line === line)?.color ??
    plot.verticals.find((vertical) => vertical.line === line)?.color

  // PMT ISSUE [261225]: a named point reads out its evaluated coordinates below its row.
  const value = point ? environment.value(point.expr) : undefined

  const coords =
    value !== undefined && isPointValue(value) && value.coords.length === 2
      ? `(${value.coords.map(formatValue).join(", ")})`
      : undefined

  return buildRowView(plot, line, resolved, {
    swatch: color === undefined ? undefined : { kind: point ? "point" : "line", series: color % SERIES_COUNT },
    readouts: coords ? [coords] : [],
  })
}

export default function PlotBlock(props: PlotBlockProps) {
  // PMT ISSUE [261225]: an agent rewrite or a streaming edit changes `code`; rebuilding the panel restarts from
  // the new source and its own draft instead of keeping the old document.
  return (
    <Show keyed when={`${props.sessionKey ?? ""}\u0000${props.blockId}\u0000${props.code}`}>
      {(_key) => (
        <PlotWorkspace
          blockId={props.blockId}
          code={props.code}
          sessionKey={props.sessionKey}
          storage={props.storage}
          t={props.t}
          parse={parsePlot}
          createEnvironment={createEnvironment}
          resolveParameters={resolveParameters}
          describeRow={describeRow}
          graph={(api) => <PlotCanvas api={api} t={props.t} />}
        />
      )}
    </Show>
  )
}

function PlotCanvas(props: {
  readonly api: GraphApi<Plot, PlotEnvironment>
  readonly t: Translate
}) {
  let frame: HTMLDivElement | undefined
  let canvas: HTMLCanvasElement | undefined
  let cachedRect: DOMRect | undefined
  const { document: plot, environment, hidden, palette, theme, fullscreen } = props.api
  const [width, setWidth] = createSignal(INITIAL_WIDTH)
  const [height, setHeight] = createSignal(DEFAULT_HEIGHT)
  const [viewport, setViewport] = createSignal<Viewport>({ cx: 0, cy: 0, scale: 0 })
  // PMT ISSUE [261225]: distinguish panning from dragging a point so only the point drag rewrites the source.
  const [dragging, setDragging] = createSignal<"pan" | "point" | undefined>(undefined)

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
      // PMT ISSUE [261225]: a row hidden by its eye button stays parsed but is skipped when drawing.
      if (hidden().has(curve.line)) continue
      const stroke = colors.series[curve.color % colors.series.length]

      if (!stroke) continue

      context.strokeStyle = stroke
      context.beginPath()

      if (curve.solution === "y") {
        // PMT ISSUE [261228]: `cos(y)` / `y = cos(y)` is a function of y: sample y on the vertical axis, then
        // draw (x = body(y), y) with the same traceCurve so domain-edge handling stays shared.
        // PMT ISSUE [261228]: sampling y along the trace grid uses swapped width/height, so its pixel centers sit at
        // h/2 and w/2 instead of the canvas centers w/2 and h/2; shift each axis by (w - h) / 2 back onto the canvas.
        traceCurve(
          (y) => resolver.evaluateAt(curve.expr, "y", y),
          { cx: current.cy, cy: current.cx, scale: current.scale },
          h,
          w,
          (px, py, move) => {
            // PMT ISSUE [261228]: the swapped trace grid returns y's vertical pixel offset in `px` (0..h) and the
            // mirrored horizontal pixel offset of x = body(y) in `py` (0..w); mapping them onto the canvas axis
            // is dx = w - py, dy = h - px so the curve sticks to data coordinates while panning and zooming.
            const dx = w - py
            const dy = h - px

            if (move) context.moveTo(dx, dy)
            else context.lineTo(dx, dy)
          },
        )
      } else {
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
      }

      context.stroke()
    }

    for (const line of plot().verticals) {
      // PMT ISSUE [261225]: hidden rows draw neither their vertical rule nor their curve.
      if (hidden().has(line.line)) continue

      if (line.axis === "y") {
        const stroke = colors.series[line.color % colors.series.length]

        if (!stroke) continue

        // PMT ISSUE [261228]: a y-axis relation binds its body's free axis name: `x = f(y)` is a curve in the
        // usual orientation (sample y, plot x horizontally and y vertically); `y = f(y)` mirrors it.
        context.save()
        context.strokeStyle = stroke
        context.lineWidth = 2
        context.beginPath()

        if (line.solution === "x") {
          traceCurve(
            (y) => resolver.evaluateAt(line.expr, "y", y),
            { cx: current.cx, cy: current.cy, scale: current.scale },
            w,
            h,
            (screenX, screenY, move) => {
              if (move) context.moveTo(screenX, screenY)
              else context.lineTo(screenX, screenY)
            },
          )
        } else {
          // PMT ISSUE [261228]: same swapped-grid correction as the y-sampled curve branch: recenter the h×w trace
          // grid onto the w×h canvas so `x = f(y)` and `y = f(y)` land around the true origin.
          traceCurve(
            (y) => resolver.evaluateAt(line.expr, "y", y),
            { cx: current.cy, cy: current.cx, scale: current.scale },
            h,
            w,
            (px, py, move) => {
              const dx = px + (w - h) / 2
              const dy = py - (w - h) / 2

              if (move) context.moveTo(dx, dy)
              else context.lineTo(dx, dy)
            },
          )
        }

        context.restore()

        continue
      }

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
      // PMT ISSUE [261225]: hidden points are not drawn.
      if (hidden().has(point.line)) continue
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

  // PMT ISSUE [261225]: full screen changes the card's box, so drop the cached gesture rect and refit the view.
  let lastFullscreen = fullscreen()

  createEffect(() => {
    const active = fullscreen()

    if (active === lastFullscreen) return
    lastFullscreen = active
    cachedRect = undefined
    setViewport({ cx: 0, cy: 0, scale: 0 })
  })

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
      const result = dragPoint(plot(), props.api.overrides(), point, pointValue([value.x, value.y]))

      if (!result) return

      for (const [name, value] of result.values) {
        // PMT ISSUE [261225]: a dragged point can update parameter values without rewriting its row; mark the drag
        // edited so endDrag persists those values too.
        if (props.api.valueOf(name) === value) continue
        props.api.setValue(name, value)
        pointEdited = true
      }

      if (result.expr && props.api.rewriteRow(point.line, result.expr)) pointEdited = true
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
        // PMT ISSUE [261225]: hidden points cannot be dragged while invisible.
        if (hidden().has(point.line)) continue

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
        props.api.persistDocument()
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

    graph.addEventListener("pointerdown", pointerDown)
    graph.addEventListener("pointermove", pointerMove)
    graph.addEventListener("pointerup", endDrag)
    graph.addEventListener("pointercancel", endDrag)
    graph.addEventListener("lostpointercapture", endDrag)
    graph.addEventListener("wheel", wheel, { passive: false })

    onCleanup(() => {
      if (frameId !== undefined) cancelAnimationFrame(frameId)
      graph.removeEventListener("pointerdown", pointerDown)
      graph.removeEventListener("pointermove", pointerMove)
      graph.removeEventListener("pointerup", endDrag)
      graph.removeEventListener("pointercancel", endDrag)
      graph.removeEventListener("lostpointercapture", endDrag)
      graph.removeEventListener("wheel", wheel)
    })
  })

  return (
    <div ref={frame} data-slot="plot-canvas">
      {/* PMT ISSUE [261225]: draw on a canvas: replacing a full-screen SVG path every frame stalled panning. */}
      <canvas
        ref={canvas}
        data-slot="plot-graph"
        data-dragging={dragging() === "pan" ? "" : undefined}
        role="img"
        aria-label={props.t("graph")}
      />
      <GraphControls
        t={props.t}
        fullscreen={fullscreen()}
        onToggleFullscreen={props.api.toggleFullscreen}
        onZoomIn={() => zoomBy(ZOOM_IN)}
        onZoomOut={() => zoomBy(1 / ZOOM_IN)}
        onResetView={resetView}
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
