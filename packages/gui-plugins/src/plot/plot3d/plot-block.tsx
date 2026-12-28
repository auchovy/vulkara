// PMT ISSUE [261225]: the 3D plot block shares the editable expression workspace with `plot2d` and contributes the
// Three.js viewport: lit surfaces `z = f(x, y)` over the shared domain, axes, grid, ticks and space points. The
// scene lives outside Solid; the block only forwards parsed documents, slider resolutions and palette changes.
// PMT ISSUE [261225]: syncing the scene with parsed signals and theme changes is a rendering side effect, so the
// restricted-import escape hatch is the reason createEffect exists here.
// oxlint-disable-next-line no-restricted-imports -- the scene update must subscribe to document and palette signals.
import { createEffect, createMemo, createSignal, onCleanup, onMount, Show } from "solid-js"
import { createResizeObserver } from "@solid-primitives/resize-observer"
import { IconButton } from "@vulkara/ui/icon-button"
import { isPointValue } from "../core/expr"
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
  createEnvironment3D,
  parsePlot3D,
  resolveParameters3D,
  type Plot3D,
  type Plot3DEnvironment,
  type Plot3DParam,
} from "./engine"
import { createPlot3DScene, type Plot3DScene } from "./scene"
// PMT ISSUE [261228]: the 3D timeline plays the `t` parameter in a loop; the math lives in timeline.ts.
import { advanceTime, TIMELINE_PARAMETER, TIMELINE_SPEEDS } from "./timeline"

const ZOOM_FACTOR = 0.8

const describeRow = (
  plot: Plot3D,
  line: number,
  environment: Plot3DEnvironment,
  resolved: ReadonlyMap<string, number>,
) => {
  const point = plot.points.find((entry) => entry.line === line)
  const color = point?.color ?? plot.surfaces.find((surface) => surface.line === line)?.color

  // PMT ISSUE [261225]: a named space point reads out its three evaluated coordinates below its row.
  const value = point ? environment.value(point.expr) : undefined

  const coords =
    value !== undefined && isPointValue(value) && value.coords.length === 3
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
          parse={parsePlot3D}
          createEnvironment={createEnvironment3D}
          resolveParameters={resolveParameters3D}
          describeRow={describeRow}
          graph={(api) => <SceneCanvas api={api} t={props.t} />}
        />
      )}
    </Show>
  )
}

function SceneCanvas(props: {
  readonly api: GraphApi<Plot3D, Plot3DEnvironment>
  readonly t: Translate
}) {
  let frame: HTMLDivElement | undefined
  let canvas: HTMLCanvasElement | undefined
  const { document: plot, environment, hidden, palette, theme, fullscreen } = props.api
  // PMT ISSUE [261225]: the WebGL scene can only be built after the canvas mounts; this signal triggers the first draw.
  const [ready, setReady] = createSignal(false)
  // PMT ISSUE [261228]: the timeline is offered only when the document defines the `t` parameter it animates.
  const timelineParam = createMemo(() => plot().parameters.find((param) => param.name === TIMELINE_PARAMETER))
  let scene: Plot3DScene | undefined

  createResizeObserver(
    () => frame,
    ({ width, height }) => {
      if (width > 0 && height > 0) scene?.setSize(width, height)
    },
  )

  onMount(() => {
    const element = canvas

    if (!element) return
    scene = createPlot3DScene(element)
    const measured = frame?.getBoundingClientRect()

    if (measured && measured.width > 0 && measured.height > 0) scene.setSize(measured.width, measured.height)
    setReady(true)
  })

  createEffect(() => {
    void theme()
    const colors = palette()

    if (!ready() || !scene || !colors) return
    scene.update(plot(), environment(), colors, hidden())
  })

  onCleanup(() => {
    scene?.dispose()
    scene = undefined
  })

  return (
    <div ref={frame} data-slot="plot-canvas">
      <canvas ref={canvas} data-slot="plot-graph" role="img" aria-label={props.t("graph3d")} />
      <GraphControls
        t={props.t}
        fullscreen={fullscreen()}
        onToggleFullscreen={props.api.toggleFullscreen}
        // PMT ISSUE [261225]: zoom moves the camera closer, matching the 2D zoom buttons' perceived direction.
        onZoomIn={() => scene?.zoom(ZOOM_FACTOR)}
        onZoomOut={() => scene?.zoom(1 / ZOOM_FACTOR)}
        onResetView={() => scene?.reset()}
      />
      {/* PMT ISSUE [261228]: key the bar by the parsed parameter so a new document resets playback state. */}
      <Show keyed when={timelineParam()}>
        {(param) => <TimelineBar api={props.api} param={param} t={props.t} />}
      </Show>
    </div>
  )
}

// PMT ISSUE [261228]: the looping timeline advances the `t` parameter on requestAnimationFrame while playing,
// driving the same slider value the scene already reads, and stops persisting per frame so playback never hits
// storage on every tick.
function TimelineBar(props: {
  readonly api: GraphApi<Plot3D, Plot3DEnvironment>
  readonly param: Plot3DParam
  readonly t: Translate
}) {
  const [playing, setPlaying] = createSignal(false)
  const [speedIndex, setSpeedIndex] = createSignal(TIMELINE_SPEEDS.findIndex((speed) => speed === 1))
  const value = () => props.api.resolved().get(TIMELINE_PARAMETER) ?? props.param.value
  const speed = () => TIMELINE_SPEEDS[speedIndex()] ?? 1

  // PMT ISSUE [261228]: the effect owns the frame loop; pausing or unmounting cancels the pending frame.
  createEffect(() => {
    if (!playing()) return
    let frame = 0
    let previous = performance.now()

    const tick = (now: number) => {
      const elapsed = Math.min(0.1, Math.max(0, (now - previous) / 1000))

      previous = now
      const current = props.api.resolved().get(TIMELINE_PARAMETER) ?? props.param.value
      const next = advanceTime(current, elapsed, props.param.min, props.param.max, speed())

      props.api.setValue(TIMELINE_PARAMETER, next)
      frame = requestAnimationFrame(tick)
    }

    frame = requestAnimationFrame(tick)
    onCleanup(() => cancelAnimationFrame(frame))
  })

  const togglePlay = () => {
    if (!playing()) {
      setPlaying(true)

      return
    }

    setPlaying(false)
    // PMT ISSUE [261228]: persist the paused position once, matching a manual slider drag without writing per frame.
    props.api.persistDocument()
  }

  const scrub = (next: number) => {
    if (!Number.isFinite(next)) return

    // PMT ISSUE [261228]: taking the scrubber pauses playback, so the arrow value never fights the animation.
    if (playing()) setPlaying(false)
    props.api.setValue(TIMELINE_PARAMETER, next)
  }

  const cycleSpeed = () => {
    setSpeedIndex((index) => (index + 1) % TIMELINE_SPEEDS.length)
  }

  return (
    <div data-slot="plot-timeline" data-playing={playing() ? "" : undefined}>
      <IconButton
        type="button"
        size="small"
        variant="ghost"
        aria-label={props.t(playing() ? "timelinePause" : "timelinePlay")}
        title={props.t(playing() ? "timelinePause" : "timelinePlay")}
        icon={<span data-slot="plot-timeline-glyph" data-kind={playing() ? "pause" : "play"} />}
        onClick={togglePlay}
      />
      <input
        data-slot="plot-timeline-range"
        type="range"
        min={props.param.min}
        max={props.param.max}
        step={props.param.step}
        value={value()}
        aria-label={props.t("timelinePosition", { name: TIMELINE_PARAMETER })}
        onInput={(event) => scrub(event.currentTarget.valueAsNumber)}
        // PMT ISSUE [261228]: persist the scrubbed position when the gesture finishes, matching the slider override.
        onChange={() => props.api.persistDocument()}
      />
      <span data-slot="plot-timeline-value">{formatValue(value())}</span>
      <button
        type="button"
        data-slot="plot-timeline-speed"
        aria-label={props.t("timelineSpeed")}
        title={props.t("timelineSpeed")}
        onClick={cycleSpeed}
      >
        {props.t("timelineRate", { speed: speed() })}
      </button>
    </div>
  )
}
