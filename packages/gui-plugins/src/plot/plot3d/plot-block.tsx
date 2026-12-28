// PMT ISSUE [261225]: the 3D plot block shares the editable expression workspace with `plot2d` and contributes the
// Three.js viewport: lit surfaces `z = f(x, y)` over the shared domain, axes, grid, ticks and space points. The
// scene lives outside Solid; the block only forwards parsed documents, slider resolutions and palette changes.
// PMT ISSUE [261225]: syncing the scene with parsed signals and theme changes is a rendering side effect, so the
// restricted-import escape hatch is the reason createEffect exists here.
// oxlint-disable-next-line no-restricted-imports -- the scene update must subscribe to document and palette signals.
import { createEffect, createSignal, onCleanup, onMount, Show } from "solid-js"
import { createResizeObserver } from "@solid-primitives/resize-observer"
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
import { createEnvironment3D, parsePlot3D, resolveParameters3D, type Plot3D, type Plot3DEnvironment } from "./engine"
import { createPlot3DScene, type Plot3DScene } from "./scene"

const ZOOM_FACTOR = 0.8

const describeRow = (
  plot: Plot3D,
  line: number,
  environment: Plot3DEnvironment,
  resolved: ReadonlyMap<string, number>,
) => {
  const point = plot.points.find((entry) => entry.line === line)

  // PMT ISSUE [261228]: forms is the unified list of every drawable formula, so the row colour is looked up there
  // instead of checking the separate surface and implicit views.
  const color = point?.color ?? plot.forms.find((form) => form.line === line)?.color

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
    </div>
  )
}
