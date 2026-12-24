import { For, createEffect, on, onCleanup, onMount } from "solid-js"
import { onSpinVisibility, onSpinWindowActive, spinWindowActive } from "../../hooks/spin-phase"
import { frameLoop } from "../../motion/loop"
import { observeReducedMotion, prefersReducedMotion } from "../../motion/reduced"
import type { SpinnerState } from "./spinner"

const CENTER = 8

const R = 6.2

// Octahedral Lattice: six vertices joined by twelve edges, tumbling in 3D. Loading shows three scanning dots; the
// two layers cross-fade in CSS and the JS loop draws only the layer of the current state.
const RAW_VERTICES = [
  [0, -R, 0],
  [0, R, 0],
  [-R * 0.92, 0, 0],
  [R * 0.92, 0, 0],
  [0, 0, -R * 0.92],
  [0, 0, R * 0.92],
] as const

const EDGES = [
  [0, 2],
  [0, 3],
  [0, 4],
  [0, 5],
  [1, 2],
  [1, 3],
  [1, 4],
  [1, 5],
  [2, 4],
  [4, 3],
  [3, 5],
  [5, 2],
] as const

// Pulses cycle through five edge slots by index; three circles cover the busiest slot.
const PULSE_EDGES = Array.from({ length: 5 }, (_, slot) => EDGES.filter((_, index) => index % 5 === slot))

const VERTICES = RAW_VERTICES.map((_, index) => index)

const LOAD_DOTS = [0, 1, 2]

const PULSES = [0, 1, 2]

// Still poses when reduced motion freezes the indicator.
const REDUCED_LOAD_TIME = 0

const REDUCED_WORK_TIME = 0.8

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

const lerp = (from: number, to: number, progress: number) => from + (to - from) * progress

export function PrismLayers(props: { state: SpinnerState }) {
  let svg!: SVGSVGElement
  const lines: SVGLineElement[] = []
  const pulses: SVGCircleElement[] = []
  const vertices: SVGCircleElement[] = []
  const dots: SVGCircleElement[] = []

  let sync = () => {}

  createEffect(
    on(
      () => props.state,
      () => sync(),
    ),
  )

  const drawLattice = (time: number) => {
    const cosY = Math.cos(time * 1.75)
    const sinY = Math.sin(time * 1.75)
    const tiltX = 0.48 + Math.sin(time * 1.1) * 0.22
    const cosX = Math.cos(tiltX)
    const sinX = Math.sin(tiltX)

    const projected = RAW_VERTICES.map(([x, y, z]) => {
      const x1 = x * cosY + z * sinY
      const z1 = -x * sinY + z * cosY

      return {
        x: CENTER + x1,
        y: CENTER + y * cosX - z1 * sinX,
        z: y * sinX + z1 * cosX,
      }
    })

    EDGES.forEach(([from, to], index) => {
      const a = projected[from]
      const b = projected[to]
      const line = lines[index]

      line.setAttribute("x1", a.x.toFixed(3))
      line.setAttribute("y1", a.y.toFixed(3))
      line.setAttribute("x2", b.x.toFixed(3))
      line.setAttribute("y2", b.y.toFixed(3))
      const depth = ((a.z + b.z) * 0.5) / R
      line.setAttribute("stroke-opacity", clamp(0.24 + 0.34 * (depth + 0.5), 0.1, 0.75).toFixed(3))
    })

    const pulseProgress = (time * 3) % 1
    const slot = PULSE_EDGES[Math.floor(time * 3) % PULSE_EDGES.length] ?? []

    PULSES.forEach((index) => {
      const edge = slot[index]
      const pulse = pulses[index]

      if (!edge) {
        pulse.setAttribute("fill-opacity", "0")

        return
      }

      const a = projected[edge[0]]
      const b = projected[edge[1]]

      pulse.setAttribute("cx", lerp(a.x, b.x, pulseProgress).toFixed(3))
      pulse.setAttribute("cy", lerp(a.y, b.y, pulseProgress).toFixed(3))
      pulse.setAttribute("fill-opacity", "0.95")
    })

    projected.forEach((point, index) => {
      const vertex = vertices[index]
      const depth = clamp(point.z / R + 0.5, 0, 1)

      vertex.setAttribute("cx", point.x.toFixed(3))
      vertex.setAttribute("cy", point.y.toFixed(3))
      vertex.setAttribute("r", Math.max(0.7, 0.85 + 0.45 * depth).toFixed(3))
      vertex.setAttribute("fill-opacity", (0.4 + 0.6 * depth).toFixed(3))
    })
  }

  const drawDots = (time: number) => {
    LOAD_DOTS.forEach((index) => {
      const dot = dots[index]
      const boost = Math.max(0, Math.cos(time * 4.8 - index * 1.05))

      dot.setAttribute("r", Math.max(0.75, 1.2 + 0.38 * boost).toFixed(3))
      dot.setAttribute("fill-opacity", (0.32 + 0.68 * boost).toFixed(3))
    })
  }

  onMount(() => {
    const host = svg.parentElement
    let timeScale = 1
    let visible = svg.checkVisibility()
    let windowActive = true
    let stop: (() => void) | undefined

    const draw = (time: number) => {
      if (props.state === "working") drawLattice(time)
      else drawDots(time)
    }

    const readTimeScale = () => {
      const value = Number.parseFloat(getComputedStyle(svg).getPropertyValue("--spinner-time"))

      timeScale = Number.isFinite(value) && value > 0 ? value : 1
    }

    const stopLoop = () => {
      stop?.()
      stop = undefined
    }

    sync = () => {
      const reduced = prefersReducedMotion()
      const hidden = !visible || !windowActive || (host?.hasAttribute("data-offscreen") ?? false)

      readTimeScale()

      if (!reduced && !hidden) {
        if (stop) return
        stop = frameLoop.add(() => {
          draw(performance.now() / 1000 / timeScale)

          return true
        })
        // Paint the first pose before the browser commits this mount instead of leaving the layers blank for a frame.
        draw(performance.now() / 1000 / timeScale)

        return
      }

      stopLoop()

      if (reduced) draw(props.state === "working" ? REDUCED_WORK_TIME : REDUCED_LOAD_TIME)
    }

    const observer = new MutationObserver(sync)

    if (host) observer.observe(host, { attributes: true, attributeFilter: ["data-offscreen", "style"] })

    const stopVisibility = host
      ? onSpinVisibility(host, (next) => {
          visible = next
          sync()
        })
      : undefined

    const stopReducedMotion = observeReducedMotion(sync)

    const stopWindow = onSpinWindowActive(() => {
      windowActive = spinWindowActive()
      sync()
    })

    windowActive = spinWindowActive()

    onCleanup(() => {
      stopLoop()
      observer.disconnect()
      stopVisibility?.()
      stopReducedMotion()
      stopWindow()
    })

    sync()
  })

  return (
    <svg ref={svg} viewBox="0 0 16 16" fill="none" aria-hidden="true" data-slot="spinner-prism">
      <g data-slot="spinner-prism-lattice">
        <For each={EDGES}>
          {(_, index) => (
            <line
              ref={(el) => (lines[index()] = el)}
              stroke="currentColor"
              stroke-width="1"
              stroke-linecap="round"
              stroke-opacity="0"
            />
          )}
        </For>
        <For each={PULSES}>
          {(index) => <circle ref={(el) => (pulses[index] = el)} r="1.15" fill="currentColor" fill-opacity="0" />}
        </For>
        <For each={VERTICES}>
          {(index) => (
            <circle ref={(el) => (vertices[index] = el)} r="0.85" fill="currentColor" fill-opacity="0" />
          )}
        </For>
      </g>
      <g data-slot="spinner-prism-load">
        <For each={LOAD_DOTS}>
          {(index) => (
            <circle
              ref={(el) => (dots[index] = el)}
              cx={CENTER + (index - 1) * 4.4}
              cy={CENTER}
              r="1.2"
              fill="currentColor"
              fill-opacity="0"
            />
          )}
        </For>
      </g>
    </svg>
  )
}
