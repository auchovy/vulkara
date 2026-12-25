// PMT ISSUE [261225]: draw a fenced `markmap` block as a mind map. markmap-lib turns the Markdown outline into a tree
// and markmap-view draws the SVG. The transformer runs per block because the block is rendered once; only the plugins
// that need no external assets are enabled, and raw HTML stays parsed as text so block content cannot inject markup.
import { onCleanup, onMount, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { builtInPlugins, Transformer, type ITransformResult } from "markmap-lib"
import { deriveOptions, Markmap, type IMarkmapJSONOptions, type IMarkmapOptions } from "markmap-view"
// PMT ISSUE [261225]: the top-corner controls use the app's icon buttons, matching the mermaid diagram's strip.
import { Icon } from "@vulkara/ui/icon"
import { IconButton } from "@vulkara/ui/icon-button"
import type { Params } from "@vulkara/vkx/gui"

// PMT ISSUE [261225]: d3's zoom filter types its event as `any`; this narrow shape is all the gesture test reads.
type ZoomGesture = {
  readonly type: string
  readonly ctrlKey?: boolean
  readonly metaKey?: boolean
  readonly button?: number
}

// PMT ISSUE [261225]: the toolbar's zoom buttons step by this factor and stop at these bounds.
const ZOOM_STEP = 1.5

const MIN_ZOOM = 0.05

const MAX_ZOOM = 16

const DEFAULT_HEIGHT = 360

const MIN_HEIGHT = 220

const MAX_HEIGHT = 720

const VERTICAL_PADDING = 32

const MAX_NODE_WIDTH = 320

const DURATION = 200

const BRANCH_TONES = [
  "var(--v2-text-text-accent)",
  "var(--v2-state-fg-success)",
  "var(--v2-state-fg-danger)",
  "var(--v2-state-fg-warning)",
  "var(--v2-state-fg-info)",
  "var(--v2-text-text-muted)",
] as const

// PMT ISSUE [261225]: a branch keeps one tone from its top-level node down; markmap's default palette is fixed
// colours that ignore the app theme, while semantic tokens follow light and dark.
const mapColor: IMarkmapOptions["color"] = (node) => {
  const tone = Number(node.payload?.tone ?? 0)

  return BRANCH_TONES[tone % BRANCH_TONES.length] ?? BRANCH_TONES[0]
}

// PMT ISSUE [261225]: color follows the top-level branch rather than the depth, so each branch reads as one group.
const paintBranches = (root: ITransformResult["root"]) => {
  const paint = (node: ITransformResult["root"], tone: number) => {
    node.payload = { ...node.payload, tone }

    node.children.forEach((child) => paint(child, tone))
  }

  root.children.forEach((child, index) => paint(child, index))
}

// PMT ISSUE [261225]: highlight.js, KaTeX and npm links would load assets from a CDN, and the checkbox plugin writes
// raw SVG that a text-only parse escapes. Only the frontmatter plugin survives the offline, no-markup configuration.
const parsePlugins = builtInPlugins.filter((plugin) => plugin.name === "frontmatter")

type ZoomTransform = { readonly x: number; readonly y: number; readonly k: number }

// PMT ISSUE [261225]: d3-zoom keeps the live transform on the element it drives; reading it keeps the toolbar's
// percentage and center button exact while a wheel zoom or a button transition is still moving.
function zoomOf(canvas: SVGSVGElement): ZoomTransform {
  // SAFETY: d3-zoom keeps its active transform on `__zoom`; absent until the first fit, where the identity applies.
  const transform = (canvas as SVGSVGElement & { readonly __zoom?: Partial<ZoomTransform> }).__zoom
  const k = transform?.k ?? 1

  return {
    x: transform?.x ?? 0,
    y: transform?.y ?? 0,
    k: Number.isFinite(k) && k > 0 ? k : 1,
  }
}

export type MarkmapTranslate = (key: string, params?: Params) => string

export interface MarkmapBlockProps {
  readonly code: string
  readonly t: MarkmapTranslate
}

export default function MarkmapBlock(props: MarkmapBlockProps) {
  let host: HTMLDivElement | undefined
  let svg: SVGSVGElement | undefined
  let map: Markmap | undefined
  let disposed = false

  // PMT ISSUE [261225]: loading becomes ready or failed once; a failure shows a notice instead of an empty canvas.
  const [state, setState] = createStore<{
    status: "loading" | "ready" | "failed"
    height: number
    // PMT ISSUE [261225]: the toolbar reads the live zoom percentage and swaps in the full screen exit bar.
    scale: number
    fullscreen: boolean
  }>({
    status: "loading",
    height: DEFAULT_HEIGHT,
    scale: 1,
    fullscreen: false,
  })

  // PMT ISSUE [261225]: the top-corner buttons mirror the mermaid diagram: bounded zoom steps about the viewport
  // center, a fit back to the whole tree, and a recenter that keeps the current zoom.
  const zoomBy = (factor: number) => {
    if (!map || !svg) return
    const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoomOf(svg).k * factor))
    void map.rescale(next)
  }

  const fitView = () => {
    void map?.fit()
  }

  const centerView = () => {
    if (!map || !svg) return
    const { width, height } = svg.getBoundingClientRect()
    const { x, y, k } = zoomOf(svg)
    const dx = width / 2 - ((map.state.rect.x1 + map.state.rect.x2) / 2) * k - x
    const dy = height / 2 - ((map.state.rect.y1 + map.state.rect.y2) / 2) * k - y

    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return
    map.zoom.translateBy(map.svg, dx, dy)
  }

  // PMT ISSUE [261225]: full screen moves the card into the top layer as a manual popover, like the mermaid diagram,
  // so the titlebar stays reachable and the timeline's isolate ancestor cannot trap the overlay.
  const setFullscreen = (next: boolean) => {
    const element = host

    if (!element) return

    if (next) {
      element.setAttribute("popover", "manual")

      try {
        element.showPopover()
      } catch {
        // A second open, or a Chromium without the popover API: the fixed overlay still renders.
      }
    }

    setState("fullscreen", next)
    document.documentElement.toggleAttribute("data-diagram-fullscreen", next)

    if (!next) {
      try {
        element.hidePopover()
      } catch {
        // The element was never in the top layer.
      }

      element.removeAttribute("popover")
    }

    // PMT ISSUE [261225]: the fitted scale depends on the new box, so refit once the layout has switched.
    requestAnimationFrame(() => {
      if (!disposed) void map?.fit()
    })
  }

  const toggleFullscreen = () => setFullscreen(!state.fullscreen)

  onMount(() => {
    if (!host || !svg) return

    const element = host
    const canvas = svg
    let started = false
    let lastWidth = 0

    const initialize = async () => {
      let instance: Markmap | undefined

      try {
        const transformer = new Transformer(parsePlugins)
        transformer.md.set({ html: false, breaks: true })
        const { root, frontmatter } = transformer.transform(props.code)
        // PMT ISSUE [261225]: tag each branch before markmap reads node payloads for its link and fold colours.
        paintBranches(root)
        const mapOptions = options(frontmatter?.markmap)
        const duration = mapOptions.duration ?? DURATION
        // PMT ISSUE [261225]: the first fit runs instantly so the layout lands in one frame; the configured duration returns after it.
        instance = new Markmap(canvas, { ...mapOptions, duration: 0 })
        // PMT ISSUE [261225]: an ordinary wheel scrolls the timeline; Cmd/Ctrl + wheel zooms the map at the cursor.
        instance.zoom.filter((event: ZoomGesture) =>
          event.type === "wheel" ? event.ctrlKey || event.metaKey : !event.ctrlKey && !event.metaKey && !event.button,
        )
        // PMT ISSUE [261225]: keep the toolbar readout in step with wheel zooms, drags and button transitions; the
        // namespaced listener leaves markmap's own zoom handler attached.
        instance.zoom.on("zoom.markmap-scale", (event: { readonly transform: ZoomTransform }) => {
          if (!disposed && state.scale !== event.transform.k) setState("scale", event.transform.k)
        })
        await instance.setData(root)

        if (disposed) {
          instance.destroy()

          return
        }

        const natural = Math.ceil(instance.state.rect.y2 - instance.state.rect.y1)
        setState("height", Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, natural + VERTICAL_PADDING)))
        // PMT ISSUE [261225]: Solid writes the height synchronously, so fit() reads the new box without waiting a frame.
        map = instance
        lastWidth = element.clientWidth
        await instance.fit()

        if (disposed) return

        // PMT ISSUE [261225]: read the settled scale once so the readout is right even if fit emits no zoom event.
        setState("scale", zoomOf(canvas).k)
        // PMT ISSUE [261225]: restore the animated fit now that the initial layout has settled, so later resizes animate.
        instance.setOptions({ duration })
        setState("status", "ready")
      } catch {
        instance?.destroy()

        if (!disposed) setState("status", "failed")
      }
    }

    const start = () => {
      if (started || !element.clientWidth) return
      started = true
      lastWidth = element.clientWidth
      void initialize()
    }

    // A block can mount before its container has a width (a hidden panel, a collapsed row); wait for one to exist.
    const observer = new ResizeObserver(() => {
      if (disposed || !element.clientWidth) return

      if (!started) {
        start()

        return
      }

      if (!map || element.clientWidth === lastWidth) return
      lastWidth = element.clientWidth
      // PMT ISSUE [261225]: keep the fitted layout on a width change so the map never overflows the card.
      void map.fit()
    })

    // PMT ISSUE [261225]: Escape leaves full screen, matching the diagram overlay; the popover is manual, so nothing else does.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !state.fullscreen) return
      event.preventDefault()
      setFullscreen(false)
    }

    document.addEventListener("keydown", escape)

    observer.observe(element)
    start()

    onCleanup(() => {
      disposed = true
      observer.disconnect()
      document.removeEventListener("keydown", escape)
      // PMT ISSUE [261225]: a block removed while full screen must give the titlebar its normal surface back.
      document.documentElement.removeAttribute("data-diagram-fullscreen")

      try {
        element.hidePopover()
      } catch {
        // The element was never in the top layer.
      }

      element.removeAttribute("popover")
      map?.destroy()
      map = undefined
    })
  })

  return (
    // PMT ISSUE [261225]: the status attribute lets CSS keep the canvas hidden until the first fit lands.
    <div
      ref={host}
      data-component="markdown-markmap"
      data-slot="markmap"
      data-status={state.status}
      // PMT ISSUE [261225]: full screen reuses the mermaid diagram's overlay: fixed under the titlebar by CSS.
      data-fullscreen={state.fullscreen ? "" : undefined}
      role="figure"
      aria-label={props.t("diagram")}
      // PMT ISSUE [261225]: the fitted height lives in a custom property so full screen can override the card height.
      style={`--markmap-height: ${state.height}px`}
    >
      <Show when={state.status === "failed"} fallback={<svg ref={svg} />}>
        <p data-slot="markmap-error" role="alert">
          {props.t("renderFailed")}
        </p>
      </Show>
      {/* PMT ISSUE [261225]: the top-corner controls follow the mermaid diagram: zoom, fit, center and full screen. */}
      <Show when={state.status === "ready"}>
        <div data-slot="markmap-controls">
          <IconButton
            type="button"
            size="small"
            variant="ghost"
            aria-label={props.t("zoomOut")}
            title={props.t("zoomOut")}
            disabled={state.scale <= MIN_ZOOM}
            icon={<Icon name="outline-magnifier-minus" />}
            onClick={() => zoomBy(1 / ZOOM_STEP)}
          />
          <button
            type="button"
            data-slot="markmap-zoom"
            aria-label={props.t("fit")}
            title={props.t("fit")}
            onClick={fitView}
          >
            {Math.round(state.scale * 100)}%
          </button>
          <IconButton
            type="button"
            size="small"
            variant="ghost"
            aria-label={props.t("zoomIn")}
            title={props.t("zoomIn")}
            disabled={state.scale >= MAX_ZOOM}
            icon={<Icon name="outline-magnifier-plus" />}
            onClick={() => zoomBy(ZOOM_STEP)}
          />
          <Show when={state.fullscreen}>
            <IconButton
              type="button"
              size="small"
              variant="ghost"
              aria-label={props.t("locate")}
              title={props.t("locate")}
              icon={<Icon name="outline-reset" />}
              onClick={centerView}
            />
          </Show>
          <Show
            when={state.fullscreen}
            fallback={
              <IconButton
                type="button"
                size="small"
                variant="ghost"
                aria-label={props.t("fullscreen")}
                title={props.t("fullscreen")}
                icon={<Icon name="outline-expand" />}
                onClick={toggleFullscreen}
              />
            }
          >
            <button
              type="button"
              data-slot="markmap-exit"
              aria-label={props.t("exitFullscreen")}
              title={props.t("exitFullscreen")}
              onClick={toggleFullscreen}
            >
              <Icon name="outline-xmark" />
              {props.t("exitFullscreen")}
            </button>
          </Show>
        </div>
      </Show>
    </div>
  )
}

// PMT ISSUE [261225]: frontmatter `markmap` options pass through deriveOptions; interaction and theme defaults apply
// after them so a block cannot disable zoom or reintroduce wheel panning.
function options(frontmatter: Partial<IMarkmapJSONOptions> | undefined): Partial<IMarkmapOptions> {
  const derived = deriveOptions(frontmatter)

  return {
    ...derived,
    autoFit: false,
    pan: false,
    scrollForPan: false,
    zoom: true,
    color: derived.color ?? mapColor,
    duration: derived.duration ?? DURATION,
    maxWidth: derived.maxWidth ?? MAX_NODE_WIDTH,
    // PMT ISSUE [261225]: a small map should not blow its text up to markmap's 2x default; shrink only when needed.
    maxInitialScale: derived.maxInitialScale ?? 1,
  }
}
