// PMT ISSUE [261225]: render fenced `plot` code blocks as an interactive Desmos-style graph with pan, zoom and
// parameter sliders. Curves only patch their path `d` when a slider moves; the SVG shell stays put.
// PMT ISSUE [261225]: the graph now grows in full screen, so its height is a signal rather than a fixed constant.
import { createMemo, createSignal, createUniqueId, For, Index, onCleanup, onMount, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { createResizeObserver } from "@solid-primitives/resize-observer"
import { CodeBlock, Style, type Params, type Plugin } from "@vulkara/vkx/gui"
import { Icon } from "@vulkara/ui/icon"
import { IconButton } from "@vulkara/ui/icon-button"
import katex from "katex"
import type definition from "./index"
import styles from "./plot2d/plot.css?inline"
import {
  axisTicks,
  evaluate,
  formatTick,
  parsePlot,
  resolveParameters,
  sampleCurve,
  toLatex,
  type Plot,
  type PlotError,
  type PlotFunction,
  type PlotParam,
  type PlotVertical,
  type UserFunction,
  type Viewport,
} from "./plot2d/engine"

const DEFAULT_HEIGHT = 320

const INITIAL_WIDTH = 640

const DEFAULT_HALF_WIDTH = 10

const DEFAULT_HALF_HEIGHT = 5

const SERIES_COUNT = 6

const ZOOM_IN = 1.25

const WHEEL_ZOOM = 0.0015

const MAX_ZOOM_RATIO = 512

type Translate = (key: string, params?: Params) => string

const setup: Plugin.Setup<typeof definition> = (ctx) => {
  ctx.add(Style, styles)

  ctx.add(CodeBlock, {
    languages: ["plot"],
    render: (props) => {
      const plot = parsePlot(props.code)

      // A block with no lines left is not a graph; keep the highlighted code.
      if (!plot) return undefined

      return <PlotBlock plot={plot} t={(key, params) => ctx.t(key, params)} />
    },
  })
}

export default setup

function PlotBlock(props: { readonly plot: Plot; readonly t: Translate }) {
  let host: HTMLDivElement | undefined
  let frame: HTMLDivElement | undefined
  let canvas: SVGSVGElement | undefined
  const [width, setWidth] = createSignal(INITIAL_WIDTH)
  // PMT ISSUE [261225]: follow the container height so the graph fills the viewport in full screen.
  const [height, setHeight] = createSignal(DEFAULT_HEIGHT)
  const [viewport, setViewport] = createSignal<Viewport>({ cx: 0, cy: 0, scale: 0 })
  const [dragging, setDragging] = createSignal(false)
  // PMT ISSUE [261225]: track native full screen for the toggle icon.
  const [fullscreen, setFullscreen] = createSignal(false)

  const [values, setValues] = createStore<Record<string, number>>(
    Object.fromEntries(props.plot.parameters.map((param) => [param.name, param.value])),
  )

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

    const lines = [
      ...xTicks.filter((value) => value !== 0).map((value) => `M${toX(value).toFixed(1)},0V${h}`),
      ...yTicks.filter((value) => value !== 0).map((value) => `M0,${toY(value).toFixed(1)}H${w}`),
    ].join("")

    const axes = [
      originY >= 0 && originY <= h ? `M0,${originY.toFixed(1)}H${w}` : "",
      originX >= 0 && originX <= w ? `M${originX.toFixed(1)},0V${h}` : "",
    ].join("")

    const xLabelY = originY >= 0 && originY <= h ? Math.min(h - 8, originY + 16) : h - 8

    const yLabelX = originX >= 0 && originX <= w ? Math.max(8, originX - 8) : 8

    const xLabels = xTicks
      .filter((value) => {
        const x = toX(value)

        return x >= 16 && x <= w - 16
      })
      .map((value) => ({ value, text: formatTick(value), x: toX(value), y: xLabelY }))

    const yLabels = yTicks
      .filter((value) => {
        const y = toY(value)

        return value !== 0 && y >= 12 && y <= h - 12
      })
      .map((value) => ({ value, text: formatTick(value), x: yLabelX, y: toY(value) }))

    return { lines, axes, xLabels, yLabels }
  })

  const resolved = createMemo(() => {
    const map = new Map<string, number>()
    props.plot.parameters.forEach((param) => map.set(param.name, values[param.name] ?? param.value))

    return resolveParameters(props.plot, map)
  })

  const legend = [...props.plot.functions, ...props.plot.verticals]

  const clampScale = (scale: number) => {
    const base = baseScale()

    return Math.min(base * MAX_ZOOM_RATIO, Math.max(base / MAX_ZOOM_RATIO, scale))
  }

  const resetView = () => setViewport({ cx: 0, cy: 0, scale: 0 })

  const zoomBy = (factor: number) => {
    const current = view()
    setViewport({ cx: current.cx, cy: current.cy, scale: clampScale(current.scale * factor) })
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
      | { readonly pointerX: number; readonly pointerY: number; readonly cx: number; readonly cy: number }
      | undefined

    const pointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return
      const current = view()
      drag = { pointerX: event.clientX, pointerY: event.clientY, cx: current.cx, cy: current.cy }
      graph.setPointerCapture(event.pointerId)
      setDragging(true)
    }

    const pointerMove = (event: PointerEvent) => {
      if (!drag) return
      const rect = graph.getBoundingClientRect()

      if (rect.width === 0 || rect.height === 0) return
      const current = view()
      const dx = ((event.clientX - drag.pointerX) / rect.width) * width()
      const dy = ((event.clientY - drag.pointerY) / rect.height) * height()
      setViewport({
        cx: drag.cx - dx / current.scale,
        cy: drag.cy + dy / current.scale,
        scale: current.scale,
      })
    }

    const endDrag = () => {
      if (!drag) return
      drag = undefined
      setDragging(false)
    }

    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      const rect = graph.getBoundingClientRect()

      if (rect.width === 0 || rect.height === 0) return
      const current = view()
      const w = width()
      const h = height()
      const sx = ((event.clientX - rect.left) / rect.width) * w
      const sy = ((event.clientY - rect.top) / rect.height) * h
      const worldX = current.cx + (sx - w / 2) / current.scale
      const worldY = current.cy - (sy - h / 2) / current.scale
      const scale = clampScale(current.scale * Math.exp(-event.deltaY * WHEEL_ZOOM))
      // Keep the point under the pointer fixed while the scale changes.
      setViewport({
        cx: worldX - (sx - w / 2) / scale,
        cy: worldY + (sy - h / 2) / scale,
        scale,
      })
    }

    // PMT ISSUE [261225]: Escape is handled by the browser; only the signal and the fitted view follow the change.
    const fullscreenChange = () => {
      const active = document.fullscreenElement === host

      if (active === fullscreen()) return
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
    <div ref={host} data-component="markdown-plot">
      {/* PMT ISSUE [261225]: show the functions in a left column instead of the bottom legend. */}
      <Show when={legend.length > 0}>
        <div data-slot="plot-functions">
          <For each={legend}>
            {(entry) => (
              <div data-slot="plot-function" data-series={String(entry.color % SERIES_COUNT)}>
                <i data-slot="plot-function-swatch" aria-hidden="true" />
                {/* PMT ISSUE [261225]: render the function through KaTeX like markdown math instead of raw text. */}
                <span
                  data-slot="plot-function-label"
                  innerHTML={katex.renderToString(toLatex(entry.label), { throwOnError: false, strict: "ignore" })}
                />
              </div>
            )}
          </For>
        </div>
      </Show>
      <div ref={frame} data-slot="plot-canvas">
        <svg
          ref={canvas}
          data-slot="plot-graph"
          data-dragging={dragging() ? "" : undefined}
          width={width()}
          height={height()}
          viewBox={`0 0 ${width()} ${height()}`}
          role="img"
          aria-label={props.t("graph")}
        >
          <path data-slot="plot-grid" d={grid().lines} />
          <path data-slot="plot-axes" d={grid().axes} />
          {/* Index by slot so a pan or zoom only repositions the existing tick texts instead of rebuilding them. */}
          <Index each={grid().xLabels}>
            {(label) => (
              <text data-slot="plot-tick" x={label().x} y={label().y} text-anchor="middle">
                {label().text}
              </text>
            )}
          </Index>
          <Index each={grid().yLabels}>
            {(label) => (
              <text data-slot="plot-tick" x={label().x} y={label().y} text-anchor="end" dominant-baseline="middle">
                {label().text}
              </text>
            )}
          </Index>
          <For each={props.plot.functions}>
            {(fn) => (
              <CurvePath
                fn={fn}
                resolved={resolved}
                userFunctions={props.plot.userFunctions}
                view={view}
                width={width}
                // PMT ISSUE [261225]: pass the live height so full screen re-samples the curve at the new size.
                height={height}
              />
            )}
          </For>
          <For each={props.plot.verticals}>
            {(line) => (
              <VerticalLine
                line={line}
                resolved={resolved}
                userFunctions={props.plot.userFunctions}
                view={view}
                width={width}
                // PMT ISSUE [261225]: vertical rules span the live height as well.
                height={height}
              />
            )}
          </For>
        </svg>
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
      <Show when={props.plot.parameters.length > 0}>
        <div data-slot="plot-parameters">
          <For each={props.plot.parameters}>
            {(param) => (
              <ParamRow
                param={param}
                value={values[param.name] ?? param.value}
                t={props.t}
                onInput={(value) => setValues(param.name, value)}
              />
            )}
          </For>
        </div>
      </Show>
      <Show when={props.plot.errors.length > 0}>
        <div data-slot="plot-errors">
          <For each={props.plot.errors}>{(error) => <span>{errorMessage(props.t, error)}</span>}</For>
        </div>
      </Show>
    </div>
  )
}

// PMT ISSUE [261225]: sample against the live height so the curve fills the taller full screen canvas.
function CurvePath(props: {
  readonly fn: PlotFunction
  readonly resolved: () => ReadonlyMap<string, number>
  readonly userFunctions: ReadonlyMap<string, UserFunction>
  readonly view: () => Viewport
  readonly width: () => number
  readonly height: () => number
}) {
  const d = createMemo(() =>
    sampleCurve(
      props.fn.expr,
      props.fn.argument,
      props.resolved(),
      props.userFunctions,
      props.view(),
      props.width(),
      props.height(),
    ),
  )

  return <path data-slot="plot-curve" data-series={String(props.fn.color % SERIES_COUNT)} d={d()} />
}

// PMT ISSUE [261225]: the vertical rule spans the live height too.
function VerticalLine(props: {
  readonly line: PlotVertical
  readonly resolved: () => ReadonlyMap<string, number>
  readonly userFunctions: ReadonlyMap<string, UserFunction>
  readonly view: () => Viewport
  readonly width: () => number
  readonly height: () => number
}) {
  const x = createMemo(() => {
    const resolved = props.resolved()
    const value = evaluate(props.line.expr, (name) => resolved.get(name) ?? Number.NaN, props.userFunctions)

    if (!Number.isFinite(value)) return Number.NaN
    const { cx, scale } = props.view()

    return props.width() / 2 + (value - cx) * scale
  })

  return (
    <Show when={Number.isFinite(x())}>
      <line
        data-slot="plot-vertical"
        data-series={String(props.line.color % SERIES_COUNT)}
        x1={x()}
        x2={x()}
        y1={0}
        // PMT ISSUE [261225]: span the measured height instead of the old fixed canvas height.
        y2={props.height()}
      />
    </Show>
  )
}

function ParamRow(props: {
  readonly param: PlotParam
  readonly value: number
  readonly t: Translate
  readonly onInput: (value: number) => void
}) {
  const controlID = createUniqueId()

  return (
    <div data-slot="plot-param">
      <label data-slot="plot-param-name" for={controlID}>
        {props.param.name}
      </label>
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
  }
}
