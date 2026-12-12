import { Show, createSignal } from "solid-js"
import { render } from "solid-js/web"
import { Icon } from "@vulkara/ui/icon"
import { IconButton } from "@vulkara/ui/icon-button"

/** The zoom bounds around the fitted size. The wheel moves continuously between them. */
const MIN_SCALE = 0.25
const MAX_SCALE = 16

/** One button press zooms by this factor; the wheel and the gesture follow the hand instead. */
const STEP = 1.5

const FIT = { scale: 1, x: 0, y: 0 } as const

type DiagramView = { scale: number; x: number; y: number }

type DiagramLabels = {
  zoomIn: string
  zoomOut: string
  fit: string
  fullscreen: string
  exitFullscreen: string
  locate: string
  minimap: string
}

/**
 * The labels live here because the controls render into a detached root, where the i18n context is not available:
 * the markdown surface pushes its translations in whenever it renders, and every control reads this signal.
 */
const [labels, setLabels] = createSignal<DiagramLabels>({
  zoomIn: "Zoom in",
  zoomOut: "Zoom out",
  fit: "Fit to width",
  fullscreen: "Open full screen",
  exitFullscreen: "Exit full screen",
  locate: "Center the diagram",
  minimap: "Diagram navigator",
})

export function syncDiagramLabels(next: DiagramLabels) {
  const previous = labels()

  if (
    previous.zoomIn === next.zoomIn &&
    previous.zoomOut === next.zoomOut &&
    previous.fit === next.fit &&
    previous.fullscreen === next.fullscreen &&
    previous.exitFullscreen === next.exitFullscreen &&
    previous.locate === next.locate &&
    previous.minimap === next.minimap
  )
    return
  setLabels(next)
}

export type DiagramController = {
  readonly view: () => DiagramView
  readonly scale: () => number
  readonly fullscreen: () => boolean
  setSvg(markup: string): void
  zoomBy(factor: number): void
  reset(): void
  locate(): void
  toggleFullscreen(): void
  dispose(): void
}

const controllers = new WeakMap<Element, DiagramController>()

export function setDiagramSvg(host: HTMLElement, markup: string) {
  const controller = controllers.get(host) ?? createDiagramController(host)

  controllers.set(host, controller)
  controller.setSvg(markup)
}

export function disposeDiagram(host: Element) {
  controllers.get(host)?.dispose()
  controllers.delete(host)
}

/** The minimap is drawn to this box; the stylesheet gives the element the same size. */
const MINIMAP = { width: 168, height: 112, inset: 6 }

/** One major grid cell on screen; the pattern repeats over five of them. */
const GRID_PERIOD = 140

/** The offset of a repeating pattern, kept positive so the field always covers its frame. */
const wrap = (value: number, span: number) => ((value % span) + span) % span

const placed = new WeakMap<HTMLElement, string>()

/** Places a minimap rectangle in pixels from the box's border edge. */
function place(element: HTMLElement, left: number, top: number, width: number, height: number) {
  // `translate` keeps a pan off the layout path; the size only changes when the map is rebuilt.
  element.style.translate = `${left}px ${top}px`
  const size = `${Math.max(1, width)}x${Math.max(1, height)}`
  if (placed.get(element) === size) return
  placed.set(element, size)
  element.style.width = `${size.split("x")[0]}px`
  element.style.height = `${size.split("x")[1]}px`
}

/**
 * Pan and zoom for a rendered diagram. The SVG keeps its fitted layout size and only transforms, so the transcript
 * never reflows while it is read; drag pans, Cmd/Ctrl + wheel zooms at the cursor, and a double click toggles between
 * the fitted size and 200%. The controls carry the same actions for a pointer that cannot gesture.
 */
function createDiagramController(host: HTMLElement): DiagramController {
  const grid = document.createElement("div")
  grid.dataset.slot = "markdown-diagram-grid"
  grid.setAttribute("aria-hidden", "true")
  const viewport = document.createElement("div")
  viewport.dataset.slot = "markdown-diagram-viewport"
  // A plain div carries the transform: Chrome re-lays out a transformed `<svg>` root every frame, and this page is a
  // timeline of thousands of nodes, so panning an SVG directly is visibly janky.
  const canvas = document.createElement("div")
  canvas.dataset.slot = "markdown-diagram-canvas"
  viewport.append(canvas)
  const controls = document.createElement("div")
  controls.dataset.slot = "markdown-diagram-controls"
  const minimap = document.createElement("button")
  minimap.type = "button"
  minimap.dataset.slot = "markdown-diagram-minimap"
  const minimapDiagram = document.createElement("span")
  minimapDiagram.dataset.slot = "markdown-diagram-minimap-diagram"
  minimapDiagram.setAttribute("aria-hidden", "true")
  const minimapFrame = document.createElement("span")
  minimapFrame.dataset.slot = "markdown-diagram-minimap-frame"
  minimapFrame.setAttribute("aria-hidden", "true")
  minimap.append(minimapFrame, minimapDiagram)
  host.append(grid, viewport, controls, minimap)

  const [view, setView] = createSignal<DiagramView>(FIT)
  // Only the scale feeds the control strip; panning must not wake a single control on its way through.
  const [scale, setScale] = createSignal<number>(FIT.scale)
  const [fullscreen, setFullscreenState] = createSignal(false)
  let svg: SVGSVGElement | undefined
  let drag: { id: number; x: number; y: number } | undefined
  let content = { width: 0, height: 0 }
  // Cached because reading `clientWidth` after a style write forces a synchronous layout of the whole timeline.
  let box = { width: 0, height: 0 }
  let mapping: { k: number; x: number; y: number } | undefined
  let chromeFrame = 0
  let chromeScale = 0

  // The fitted layout size is what the minimap maps; the transform never changes it, so it survives every pan.
  const measure = () => {
    box = { width: viewport.clientWidth, height: viewport.clientHeight }

    if (!svg) return
    const rect = svg.getBoundingClientRect()
    const current = view().scale || 1

    content = { width: rect.width / current, height: rect.height / current }
  }

  // The chrome only exists in full screen; the inline diagram keeps its control strip and nothing else.
  const updateChrome = (next: DiagramView) => {
    if (!fullscreen()) return

    // The field is paper under the drawing: its cells zoom with the diagram, so they hold the content instead of
    // sliding over it. Only a zoom rewrites the pattern; a pan is a compositor translate, which costs no layout and
    // no repaint.
    const period = GRID_PERIOD * next.scale
    if (chromeScale !== next.scale) {
      chromeScale = next.scale
      const cell = period / 5
      grid.style.backgroundSize = `${period}px ${period}px, ${period}px ${period}px, ${cell}px ${cell}px, ${cell}px ${cell}px`
      // Oversized by exactly one pattern period, so a translate wrapped to that period still covers the viewport.
      grid.style.inset = `${-period}px`
    }
    grid.style.transform = `translate3d(${wrap(next.x, period)}px, ${wrap(next.y, period)}px, 0)`

    const label = labels().minimap
    if (minimap.getAttribute("aria-label") !== label) {
      minimap.setAttribute("aria-label", label)
      minimap.title = label
    }

    if (!content.width || !content.height) return

    // The map frames the diagram itself, so it stays readable at every zoom; the visible frame is drawn inside it
    // and simply clips when the user has panned past the diagram's edge.
    const viewWidth = box.width / next.scale
    const viewHeight = box.height / next.scale
    const viewLeft = content.width / 2 - next.x / next.scale - viewWidth / 2
    const viewTop = content.height / 2 - next.y / next.scale - viewHeight / 2
    const padX = content.width * 0.06
    const padY = content.height * 0.06
    const worldWidth = content.width + padX * 2
    const worldHeight = content.height + padY * 2
    const innerWidth = MINIMAP.width - MINIMAP.inset * 2
    const innerHeight = MINIMAP.height - MINIMAP.inset * 2
    const k = Math.min(innerWidth / worldWidth, innerHeight / worldHeight)
    const x = MINIMAP.inset + (innerWidth - worldWidth * k) / 2
    const y = MINIMAP.inset + (innerHeight - worldHeight * k) / 2

    const innerLeft = MINIMAP.inset
    const innerTop = MINIMAP.inset
    const innerRight = MINIMAP.width - MINIMAP.inset
    const innerBottom = MINIMAP.height - MINIMAP.inset
    const coversAll =
      viewLeft <= 0 &&
      viewTop <= 0 &&
      viewLeft + viewWidth >= content.width &&
      viewTop + viewHeight >= content.height
    const frameLeft = x + (viewLeft + padX) * k
    const frameTop = y + (viewTop + padY) * k
    const frameWidth = viewWidth * k
    const frameHeight = viewHeight * k
    const marker = 8

    mapping = { k, x: x + padX * k, y: y + padY * k }
    place(minimapDiagram, x + padX * k, y + padY * k, content.width * k, content.height * k)
    // The whole drawing is on screen, so a frame would only cover its thumbnail in tint.
    if (minimapFrame.hidden !== coversAll) minimapFrame.hidden = coversAll

    if (coversAll) return

    // Once the viewport leaves the map it has nowhere to draw, so the frame parks as a small mark on the edge it
    // went out through; otherwise the real frame is clipped by the map's own overflow.
    if (
      frameLeft + frameWidth < innerLeft ||
      frameLeft > innerRight ||
      frameTop + frameHeight < innerTop ||
      frameTop > innerBottom
    ) {
      place(
        minimapFrame,
        Math.min(Math.max(frameLeft, innerLeft), innerRight - marker),
        Math.min(Math.max(frameTop, innerTop), innerBottom - marker),
        marker,
        marker,
      )
      return
    }

    place(minimapFrame, frameLeft, frameTop, frameWidth, frameHeight)
  }

  // The grid and the minimap are decoration; one update per frame is enough, and the transform stays immediate.
  const scheduleChrome = () => {
    if (chromeFrame) return
    chromeFrame = requestAnimationFrame(() => {
      chromeFrame = 0
      updateChrome(view())
    })
  }

  // The viewport clips the diagram; nothing else bounds it, so the user can park it anywhere they like.
  const apply = (next: DiagramView) => {
    setView(next)
    if (next.scale !== scale()) setScale(next.scale)

    canvas.style.transform = `translate(${next.x}px, ${next.y}px) scale(${next.scale})`
    const zoomed = next.scale !== 1
    if (host.hasAttribute("data-zoomed") !== zoomed) host.toggleAttribute("data-zoomed", zoomed)
    scheduleChrome()
  }

  const recenterOnMinimap = (event: MouseEvent) => {
    if (!mapping || !content.width) return
    const rect = minimap.getBoundingClientRect()
    const worldX = (event.clientX - rect.left - mapping.x) / mapping.k
    const worldY = (event.clientY - rect.top - mapping.y) / mapping.k
    const scale = view().scale

    apply({
      scale,
      x: -(worldX - content.width / 2) * scale,
      y: -(worldY - content.height / 2) * scale,
    })
  }

  const resize = () => {
    measure()
    scheduleChrome()
  }

  const zoomAt = (scale: number, anchor: { x: number; y: number }) => {
    const current = view()
    const target = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale))
    const ratio = target / current.scale

    apply({
      scale: target,
      x: anchor.x - (anchor.x - current.x) * ratio,
      y: anchor.y - (anchor.y - current.y) * ratio,
    })
  }

  // The anchor is the viewport center, so a button zoom keeps the middle of the diagram in place.
  const zoomBy = (factor: number) => zoomAt(view().scale * factor, { x: 0, y: 0 })
  const reset = () => apply(FIT)
  // A far pan is recovered at the zoom the user chose; only the position comes back.
  const locate = () => apply({ scale: view().scale, x: 0, y: 0 })

  const wheel = (event: WheelEvent) => {
    // Full screen owns the wheel: the transcript behind must not scroll while the overlay is open.
    if (!event.ctrlKey && !event.metaKey) {
      if (fullscreen()) event.preventDefault()
      return
    }
    event.preventDefault()
    const rect = viewport.getBoundingClientRect()
    const anchor = {
      x: event.clientX - (rect.left + rect.width / 2),
      y: event.clientY - (rect.top + rect.height / 2),
    }

    zoomAt(view().scale * Math.exp(-Math.min(30, Math.max(-30, event.deltaY)) / 100), anchor)
  }

  const endDrag = () => {
    drag = undefined
    host.removeAttribute("data-dragging")
  }

  const pointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY }
    try {
      viewport.setPointerCapture(event.pointerId)
    } catch {
      // The pointer can end between the event and the capture; the window listeners still settle the drag.
    }
    host.setAttribute("data-dragging", "")
    event.preventDefault()
  }

  const pointerMove = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.id) return
    // A release outside the window can miss pointerup: never pan unless the button is still held.
    if (event.buttons === 0) return endDrag()

    const current = view()
    const next = {
      scale: current.scale,
      x: current.x + event.clientX - drag.x,
      y: current.y + event.clientY - drag.y,
    }

    drag.x = event.clientX
    drag.y = event.clientY
    apply(next)
  }

  const pointerUp = (event: PointerEvent) => {
    if (event.pointerId !== drag?.id) return
    endDrag()
  }

  const doubleClick = () => {
    if (view().scale > 1) return reset()

    zoomAt(2, { x: 0, y: 0 })
  }

  // The element stays in the transcript so the markdown scope keeps applying, but a manual popover moves it into the
  // top layer: the timeline's `isolation: isolate` ancestor otherwise traps any z-index below the composer. The
  // overlay starts under the titlebar, so the window controls and tabs stay reachable while a diagram is open.
  const setFullscreen = (next: boolean) => {
    if (next) {
      host.setAttribute("popover", "manual")
      try {
        host.showPopover()
      } catch {
        // A second open, or a Chromium without the popover API: the fixed overlay still renders.
      }
    }

    setFullscreenState(next)
    host.toggleAttribute("data-fullscreen", next)
    /* The titlebar joins the diagram's surface while the overlay is open, and it sits above the page: the flag goes on
       the document so the chrome can read it without the shell asking `:has([data-component="markdown-mermaid"]
       [data-fullscreen])`, which re-resolved the whole window's style on every insertion. */
    document.documentElement.toggleAttribute("data-diagram-fullscreen", next)

    if (!next) {
      try {
        host.hidePopover()
      } catch {
        // The element was never in the top layer.
      }
      host.removeAttribute("popover")
    }

    // The fitted size depends on the viewport, so a new frame recalculates it after the layout switches.
    requestAnimationFrame(() => {
      measure()
      apply(FIT)
    })
  }
  const toggleFullscreen = () => setFullscreen(!fullscreen())
  const escape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !fullscreen()) return
    event.preventDefault()
    setFullscreen(false)
  }
  document.addEventListener("keydown", escape)

  viewport.addEventListener("wheel", wheel, { passive: false })
  viewport.addEventListener("pointerdown", pointerDown)
  viewport.addEventListener("pointermove", pointerMove)
  viewport.addEventListener("pointerup", pointerUp)
  viewport.addEventListener("pointercancel", pointerUp)
  viewport.addEventListener("lostpointercapture", endDrag)
  window.addEventListener("pointerup", pointerUp)
  window.addEventListener("pointercancel", pointerUp)
  window.addEventListener("blur", endDrag)
  viewport.addEventListener("dblclick", doubleClick)
  minimap.addEventListener("click", recenterOnMinimap)
  window.addEventListener("resize", resize)

  const setSvg = (markup: string) => {
    if (viewport.dataset.markup === markup) return
    viewport.dataset.markup = markup
    canvas.innerHTML = markup
    svg = canvas.querySelector<SVGSVGElement>("svg") ?? undefined
    measure()
    apply(FIT)
  }

  const controller: DiagramController = { view, scale, fullscreen, setSvg, zoomBy, reset, locate, toggleFullscreen, dispose }
  const disposeControls = render(() => <DiagramControls controller={controller} />, controls)

  function dispose() {
    cancelAnimationFrame(chromeFrame)
    document.removeEventListener("keydown", escape)
    window.removeEventListener("pointerup", pointerUp)
    window.removeEventListener("pointercancel", pointerUp)
    window.removeEventListener("blur", endDrag)
    window.removeEventListener("resize", resize)
    minimap.removeEventListener("click", recenterOnMinimap)
    setFullscreenState(false)
    host.removeAttribute("data-fullscreen")
    document.documentElement.removeAttribute("data-diagram-fullscreen")
    try {
      host.hidePopover()
    } catch {
      // The element was never in the top layer.
    }
    host.removeAttribute("popover")
    disposeControls()
    grid.remove()
    viewport.remove()
    controls.remove()
    minimap.remove()
  }

  return controller
}

function DiagramControls(props: { controller: DiagramController }) {
  const percent = () => Math.round(props.controller.scale() * 100)

  return (
    <>
      <IconButton
        type="button"
        size="small"
        variant="ghost"
        aria-label={labels().zoomOut}
        title={labels().zoomOut}
        disabled={props.controller.scale() <= MIN_SCALE}
        icon={<Icon name="outline-magnifier-minus" />}
        onClick={() => props.controller.zoomBy(1 / STEP)}
      />
      <button
        type="button"
        data-slot="markdown-diagram-zoom"
        aria-label={labels().fit}
        title={labels().fit}
        onClick={() => props.controller.reset()}
      >
        {percent()}%
      </button>
      <IconButton
        type="button"
        size="small"
        variant="ghost"
        aria-label={labels().zoomIn}
        title={labels().zoomIn}
        disabled={props.controller.scale() >= MAX_SCALE}
        icon={<Icon name="outline-magnifier-plus" />}
        onClick={() => props.controller.zoomBy(STEP)}
      />
      <Show when={props.controller.fullscreen()}>
        <IconButton
          type="button"
          size="small"
          variant="ghost"
          aria-label={labels().locate}
          title={labels().locate}
          icon={<Icon name="outline-reset" />}
          onClick={() => props.controller.locate()}
        />
      </Show>
      <Show
        when={props.controller.fullscreen()}
        fallback={
          <IconButton
            type="button"
            size="small"
            variant="ghost"
            aria-label={labels().fullscreen}
            title={labels().fullscreen}
            icon={<Icon name="outline-expand" />}
            onClick={() => props.controller.toggleFullscreen()}
          />
        }
      >
        <button
          type="button"
          data-slot="markdown-diagram-exit"
          aria-label={labels().exitFullscreen}
          title={labels().exitFullscreen}
          onClick={() => props.controller.toggleFullscreen()}
        >
          <Icon name="outline-xmark" />
          {labels().exitFullscreen}
        </button>
      </Show>
    </>
  )
}
