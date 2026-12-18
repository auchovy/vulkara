import { For, createEffect, createMemo, on, splitProps, type ComponentProps, type JSX } from "solid-js"
import { resyncSpinPhase, syncSpinPhase } from "../../hooks/spin-phase"
import { PrismLayers } from "./prism"

// Every AI activity spinner (busy session tabs, the activity chip, subagents, tool cards) renders Orbital Capture:
// three breathing particles while waiting (`state="loading"`), collapsing into a nucleus with two orthogonal-tilt
// orbital electrons once work is underway (`state="working"`). The session list's working mark opts into the
// Tri-Body Lemniscate ("Möbius") variant, and background commands and subagents use the Octahedral Lattice
// ("prism"). Non-AI loading uses Loader.

export type SpinnerState = "loading" | "working"

export type SpinnerVariant = "orbital" | "mobius" | "prism"

const TAIL_CW = [
  { d: "M 13.826 5.879 A 6.2 6.2 0 0 1 14.185 7.568", width: "1.6", opacity: "0.75" },
  { d: "M 13.016 4.356 A 6.2 6.2 0 0 1 13.900 6.084", width: "1.35", opacity: "0.5" },
  { d: "M 11.817 3.114 A 6.2 6.2 0 0 1 13.140 4.533", width: "1.1", opacity: "0.28" },
] as const

const TAIL_CCW = [
  { d: "M 14.185 8.432 A 6.2 6.2 0 0 1 13.826 10.121", width: "1.6", opacity: "0.75" },
  { d: "M 13.900 9.916 A 6.2 6.2 0 0 1 13.016 11.644", width: "1.35", opacity: "0.5" },
  { d: "M 13.140 11.467 A 6.2 6.2 0 0 1 11.817 12.886", width: "1.1", opacity: "0.28" },
] as const

// Tri-Body Lemniscate: the 16-unit ∞ track shared by the SVG path and the CSS motion path. Three runners chase each
// other around it at 120° spacing, each laying down its own fading comet tail.
const MOBIUS_PATH =
  "M13.800 8.000 C13.800 8.820 13.305 9.582 12.674 9.932 C12.043 10.282 11.331 10.270 10.734 10.088 C10.138 9.906 9.636 9.567 9.197 9.195 C8.759 8.822 8.380 8.410 8.000 8.000 C7.620 7.590 7.241 7.178 6.803 6.805 C6.364 6.433 5.862 6.094 5.266 5.912 C4.669 5.730 3.957 5.718 3.326 6.068 C2.695 6.418 2.200 7.180 2.200 8.000 C2.200 8.820 2.695 9.582 3.326 9.932 C3.957 10.282 4.669 10.270 5.266 10.088 C5.862 9.906 6.364 9.567 6.803 9.195 C7.241 8.822 7.620 8.410 8.000 8.000 C8.380 7.590 8.759 7.178 9.197 6.805 C9.636 6.433 10.138 6.094 10.734 5.912 C11.331 5.730 12.043 5.718 12.674 6.068 C13.305 6.418 13.800 7.180 13.800 8.000"

const MOBIUS_PHASES = [0, 0.3226, 0.6774] as const

const MOBIUS_LAG = 0.095 / (Math.PI * 2)

// Trails paint first, main particle last. Four samples per runner keep the comet readable while holding the SVG small;
// the trailing samples are the faintest and smallest of the set.
const MOBIUS_ORDER = [7, 4, 2, 0] as const

const MOBIUS_RUNNERS = MOBIUS_PHASES.flatMap((phase) =>
  MOBIUS_ORDER.map((lag) => ({
    phase: (phase - lag * MOBIUS_LAG + 1) % 1,
    radius: lag === 0 ? 1.32 : 1.2 * (1 - lag / 11),
    opacity: lag === 0 ? 0.98 : (1 - lag / 10) * 0.36,
  })),
)

function MobiusLayers() {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      data-slot="spinner-mobius"
      style={{ "--_mobius-path": `path("${MOBIUS_PATH}")` }}
    >
      <path d={MOBIUS_PATH} data-slot="spinner-mobius-track" stroke="currentColor" stroke-width="1.05" />
      <g data-slot="spinner-mobius-orbit">
        <For each={MOBIUS_RUNNERS}>
          {(runner) => (
            <circle
              data-slot="spinner-mobius-runner"
              cx="0"
              cy="0"
              r={runner.radius}
              opacity={runner.opacity}
              fill="currentColor"
              style={{ "--_phase": runner.phase.toFixed(4) }}
            />
          )}
        </For>
      </g>
      <g data-slot="spinner-mobius-load">
        <For each={[0, 1, 2]}>
          {(index) => (
            <circle
              data-slot="spinner-mobius-load-dot"
              data-index={index}
              cx="0"
              cy="0"
              r="1.32"
              fill="currentColor"
            />
          )}
        </For>
      </g>
    </svg>
  )
}

function OrbitParticle(props: { orbit: "a" | "b" }) {
  const arcs = () => (props.orbit === "a" ? TAIL_CW : TAIL_CCW)

  return (
    <span data-slot="spinner-orbit" data-orbit={props.orbit} aria-hidden="true">
      <span data-slot="spinner-tail">
        <span data-slot="spinner-tail-rotor">
          <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
            {arcs().map((arc) => (
              <path
                d={arc.d}
                stroke="currentColor"
                stroke-width={arc.width}
                stroke-linecap="round"
                opacity={arc.opacity}
              />
            ))}
          </svg>
        </span>
      </span>
      <span data-slot="spinner-bob">
        <span data-slot="spinner-arm-major">
          <span data-slot="spinner-arm-minor">
            <span data-slot="spinner-electron" />
          </span>
        </span>
      </span>
    </span>
  )
}

/**
 * Dual-state Orbital Capture indicator in a 16-unit coordinate frame.
 * The orbital variant runs every continuous loop on HTML boxes via `rotate`, `translate`, `scale`, and `opacity` so
 * animation stays on the compositor thread while `syncSpinPhase` keeps all visible instances in phase.
 */
export function Spinner(
  props: Omit<ComponentProps<"span">, "style"> & {
    "data-component"?: string
    state?: SpinnerState
    variant?: SpinnerVariant
    width?: number
    height?: number
    style?: JSX.CSSProperties
  },
) {
  const [local, rest] = splitProps(props, [
    "class",
    "classList",
    "data-component",
    "state",
    "variant",
    "width",
    "height",
    "style",
  ])

  let root!: HTMLSpanElement

  // A state switch resumes loops CSS had paused (and removes others); CSS resume does not fire `animationstart`, so
  // re-pin here to keep every visible spinner on the shared phase. `state` is read through a memo: callers pass an
  // expression (e.g. `hasOutput() ? "working" : "loading"`), and re-running this effect on every projection update
  // would call `getAnimations`, which flushes the document's style on each streamed delta.
  const state = createMemo(() => local.state)
  createEffect(on(state, () => resyncSpinPhase(root)))

  return (
    <span
      {...rest}
      ref={(el) => {
        root = el
        syncSpinPhase(el)
      }}
      data-component={local["data-component"] ?? "spinner"}
      data-slot="spinner-dots"
      data-state={local.state ?? "working"}
      classList={{ ...local.classList, [local.class ?? ""]: !!local.class }}
      style={{
        ...local.style,
        "--spinner-width": local.width === undefined ? undefined : `${local.width}px`,
        "--spinner-height": local.height === undefined ? undefined : `${local.height}px`,
      }}
    >
      {local.variant === "mobius" ? (
        <MobiusLayers />
      ) : local.variant === "prism" ? (
        <PrismLayers state={local.state ?? "working"} />
      ) : (
        <>
          <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" data-slot="spinner-tracks">
            <ellipse
              cx="8"
              cy="8"
              rx="6.2"
              ry="2.3"
              transform="rotate(-45 8 8)"
              stroke="currentColor"
              stroke-width="1.25"
            />
            <ellipse
              cx="8"
              cy="8"
              rx="6.2"
              ry="2.3"
              transform="rotate(45 8 8)"
              stroke="currentColor"
              stroke-width="1.25"
            />
          </svg>
          <OrbitParticle orbit="a" />
          <OrbitParticle orbit="b" />
          <span data-slot="spinner-core-bob" aria-hidden="true">
            <span data-slot="spinner-core" />
          </span>
        </>
      )}
    </span>
  )
}
