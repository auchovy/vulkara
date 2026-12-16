import { splitProps, type ComponentProps, type JSX } from "solid-js"
import { syncSpinPhase } from "../../hooks/spin-phase"

// Every AI activity spinner (busy session tabs, the activity chip, subagents, tool cards) renders Orbital Capture:
// three breathing particles while waiting (`state="loading"`), collapsing into a nucleus with two orthogonal-tilt
// orbital electrons once work is underway (`state="working"`). Non-AI loading uses Loader.

export type SpinnerState = "loading" | "working"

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
 * Every continuous loop runs on HTML boxes via `rotate`, `translate`, `scale`, and `opacity` so animation stays on the
 * compositor thread while `syncSpinPhase` keeps all visible instances in phase.
 */
export function Spinner(
  props: Omit<ComponentProps<"span">, "style"> & {
    "data-component"?: string
    state?: SpinnerState
    width?: number
    height?: number
    style?: JSX.CSSProperties
  },
) {
  const [local, rest] = splitProps(props, ["class", "classList", "data-component", "state", "width", "height", "style"])

  return (
    <span
      {...rest}
      ref={syncSpinPhase}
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
    </span>
  )
}
