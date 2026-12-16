import { Spinner, type SpinnerState } from "./spinner"

const docs = `### Overview
Orbital Capture indicator for AI activity: a running session, turn, subagent or tool. Busy session tabs,
\`ActivityRing\` and the session timeline render it. Non-AI loading states use \`Loader\`.

### Variants and states
- \`state="loading"\`: three particles in a low-entropy sine breath while waiting for first output or retrying.
- \`state="working"\` (default): the center particle collapses into a pulsing atomic nucleus while the outer two
  capture into orthogonal-tilt 3D elliptical electron orbits with comet tails.

### Behavior
- Compositor-only CSS animations (\`rotate\`, \`translate\`, \`scale\`, \`opacity\`). \`syncSpinPhase\` pins every visible
  loop to the shared document timeline origin, and changing \`state\` morphs the particles continuously in place.
- Reduced motion freezes on a clean three-dot pose (\`loading\`) or a posed dual-orbit atom (\`working\`).

### Accessibility
- Decorative (\`aria-hidden\`); pair with status copy or \`aria-live\` regions.
`

type Args = { state: SpinnerState; speed: number; size: number }

export default {
  title: "UI/Spinner",
  id: "components-spinner",
  component: Spinner,
  tags: ["autodocs"],
  // SAFETY: the literal is a valid SpinnerState.
  args: { state: "working" as SpinnerState, speed: 1, size: 16 },
  argTypes: {
    state: { control: { type: "inline-radio" }, options: ["loading", "working"] },
    speed: { control: { type: "range", min: 0.25, max: 2, step: 0.05 } },
    size: { control: { type: "range", min: 12, max: 64, step: 1 } },
  },
  render: (args: Args) => (
    <Spinner
      state={args.state}
      style={{ width: `${args.size}px`, height: `${args.size}px`, "--spinner-time": String(1 / args.speed) }}
    />
  ),
  parameters: {
    docs: {
      description: {
        component: docs,
      },
    },
  },
}

export const OrbitalCapture = {}

export const LoadingDots = {
  // SAFETY: the literal is a valid SpinnerState.
  args: { state: "loading" as SpinnerState },
}
