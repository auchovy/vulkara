import { For, createEffect, on, onCleanup, onMount } from "solid-js"
import { frameLoop } from "../../motion/loop"
import { observeReducedMotion, prefersReducedMotion } from "../../motion/reduced"
import type { SpinnerState } from "./spinner"

const CENTER = 8

const R = 6.2

// Octahedral Lattice: six vertices joined by twelve edges, tumbling in 3D. Loading folds the vertices onto the three
// scanning dots and working springs them out into the lattice.
const RAW_VERTICES = [
  [0, -R, 0],
  [0, R, 0],
  [-R * 0.92, 0, 0],
  [R * 0.92, 0, 0],
  [0, 0, -R * 0.92],
  [0, 0, R * 0.92],
] as const

const LOAD_ANCHORS = [
  [CENTER, CENTER],
  [CENTER, CENTER],
  [CENTER - 4.4, CENTER],
  [CENTER + 4.4, CENTER],
  [CENTER - 4.4, CENTER],
  [CENTER + 4.4, CENTER],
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

const VERTICES = RAW_VERTICES.map((_, index) => index)

const LOAD_DOTS = [0, 1, 2]

// Still poses when reduced motion freezes the indicator.
const REDUCED_LOAD_TIME = 0

const REDUCED_WORK_TIME = 0.8

const MORPH_SECONDS = 0.68

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

const lerp = (from: number, to: number, progress: number) => from + (to - from) * progress

const smoothstep = (value: number) => value * value * (3 - 2 * value)

function springEase(value: number) {
  if (value <= 0) return 0

  if (value >= 1) return 1

  return 1 - Math.pow(1 - value, 3) * Math.cos(value * Math.PI * 1.35)
}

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

  onMount(() => {
    const host = svg.parentElement
    let progress = props.state === "working" ? 1 : 0
    let timeScale = 1
    let stop: (() => void) | undefined

    const readTimeScale = () => {
      const value = Number.parseFloat(getComputedStyle(svg).getPropertyValue("--spinner-time"))

      return Number.isFinite(value) && value > 0 ? value : 1
    }

    const draw = (time: number) => {
      const sp = smoothstep(progress)
      const ep = springEase(progress)
      const cosY = Math.cos(time * 1.75)
      const sinY = Math.sin(time * 1.75)
      const tiltX = 0.48 + Math.sin(time * 1.1) * 0.22
      const cosX = Math.cos(tiltX)
      const sinX = Math.sin(tiltX)

      const projected = RAW_VERTICES.map(([x, y, z], index) => {
        const x1 = x * cosY + z * sinY
        const z1 = -x * sinY + z * cosY
        const y2 = y * cosX - z1 * sinX
        const z2 = y * sinX + z1 * cosX

        return {
          x: lerp(LOAD_ANCHORS[index][0], CENTER + x1, ep),
          y: lerp(LOAD_ANCHORS[index][1], CENTER + y2, ep),
          z: z2,
        }
      })

      const edgesVisible = sp > 0.06
      const pulseSlot = Math.floor(time * 3) % 5
      const pulseProgress = (time * 3) % 1

      EDGES.forEach(([from, to], index) => {
        const line = lines[index]
        const pulse = pulses[index]

        if (!edgesVisible) {
          line.setAttribute("stroke-opacity", "0")
          pulse.setAttribute("fill-opacity", "0")

          return
        }

        const a = projected[from]
        const b = projected[to]
        line.setAttribute("x1", a.x.toFixed(3))
        line.setAttribute("y1", a.y.toFixed(3))
        line.setAttribute("x2", b.x.toFixed(3))
        line.setAttribute("y2", b.y.toFixed(3))
        const depth = (a.z + b.z) * 0.5 / R
        line.setAttribute("stroke-opacity", clamp((0.24 + 0.34 * (depth + 0.5)) * sp, 0.1, 0.75).toFixed(3))

        if (index % 5 === pulseSlot) {
          pulse.setAttribute("cx", lerp(a.x, b.x, pulseProgress).toFixed(3))
          pulse.setAttribute("cy", lerp(a.y, b.y, pulseProgress).toFixed(3))
          pulse.setAttribute("fill-opacity", (0.95 * sp).toFixed(3))
        } else {
          pulse.setAttribute("fill-opacity", "0")
        }
      })

      LOAD_DOTS.forEach((index) => {
        const dot = dots[index]

        if (sp >= 0.98) {
          dot.setAttribute("fill-opacity", "0")

          return
        }

        const boost = Math.max(0, Math.cos(time * 4.8 - index * 1.05))
        const radius = Math.max(0.75, (1.2 + 0.38 * boost) * (1 - sp * 0.4))
        dot.setAttribute("cx", (CENTER + (index - 1) * 4.4).toFixed(3))
        dot.setAttribute("cy", String(CENTER))
        dot.setAttribute("r", radius.toFixed(3))
        dot.setAttribute("fill-opacity", ((0.32 + 0.68 * boost) * (1 - sp)).toFixed(3))
      })

      if (sp <= 0.08) {
        vertices.forEach((vertex) => vertex.setAttribute("fill-opacity", "0"))

        return
      }

      projected.forEach((point, index) => {
        const vertex = vertices[index]
        const depth = clamp(point.z / R + 0.5, 0, 1)
        vertex.setAttribute("cx", point.x.toFixed(3))
        vertex.setAttribute("cy", point.y.toFixed(3))
        vertex.setAttribute("r", Math.max(0.7, 0.85 + 0.45 * depth).toFixed(3))
        vertex.setAttribute("fill-opacity", ((0.4 + 0.6 * depth) * sp).toFixed(3))
      })
    }

    const stopLoop = () => {
      stop?.()
      stop = undefined
    }

    sync = () => {
      const reduced = prefersReducedMotion()
      const hidden = host?.hasAttribute("data-offscreen") ?? false
      timeScale = readTimeScale()

      if (!reduced && !hidden) {
        if (stop) return
        stop = frameLoop.add((dt) => {
          const target = props.state === "working" ? 1 : 0
          const step = dt / (MORPH_SECONDS * timeScale)
          progress = target > progress ? Math.min(target, progress + step) : Math.max(target, progress - step)
          draw(performance.now() / 1000 / timeScale)

          return true
        })

        return
      }

      stopLoop()

      if (reduced) {
        progress = props.state === "working" ? 1 : 0
        draw(props.state === "working" ? REDUCED_WORK_TIME : REDUCED_LOAD_TIME)
      } else if (!hidden) {
        draw(performance.now() / 1000 / timeScale)
      }
    }

    const observer = new MutationObserver(sync)

    if (host) observer.observe(host, { attributes: true, attributeFilter: ["data-offscreen", "style"] })
    const stopReducedMotion = observeReducedMotion(sync)

    onCleanup(() => {
      stopLoop()
      observer.disconnect()
      stopReducedMotion()
    })

    sync()
  })

  return (
    <svg ref={svg} viewBox="0 0 16 16" fill="none" aria-hidden="true" data-slot="spinner-prism">
      <For each={EDGES}>
        {(_, index) => (
          <line
            ref={(el) => (lines[index()] = el)}
            stroke="currentColor"
            stroke-width="1"
            stroke-linecap="round"
          />
        )}
      </For>
      <For each={EDGES}>
        {(_, index) => <circle ref={(el) => (pulses[index()] = el)} r="1.15" fill="currentColor" />}
      </For>
      <For each={LOAD_DOTS}>
        {(index) => <circle ref={(el) => (dots[index] = el)} r="1.2" fill="currentColor" />}
      </For>
      <For each={VERTICES}>
        {(index) => <circle ref={(el) => (vertices[index] = el)} r="0.85" fill="currentColor" />}
      </For>
    </svg>
  )
}
