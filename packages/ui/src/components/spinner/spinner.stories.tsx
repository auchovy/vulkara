import { Spinner, type SpinnerState, type SpinnerVariant } from "./spinner"

const docs = `### Overview
AI activity indicator: a running session, turn, subagent or tool. Busy session tabs,
\`ActivityRing\` and the session timeline render it. Non-AI loading states use \`Loader\`.

### Variants and states
- \`variant="orbital"\` (default): Orbital Capture. \`state="loading"\` holds three particles in a low-entropy sine
  breath; \`state="working"\` collapses the center into a pulsing nucleus while the outer two capture into
  orthogonal-tilt 3D elliptical electron orbits with comet tails.
- \`variant="mobius"\`: Tri-Body Lemniscate, three runners chasing each other around one infinity track. Used by the
  session list's working mark.
- \`variant="prism"\`: Octahedral Lattice, an octahedron wireframe tumbling in 3D while reasoning pulses travel
  along its edges. Loading scans three dots like Morse code. Used by background commands and subagents.

### Behavior
- The orbital variant runs compositor-only CSS animations (\`rotate\`, \`translate\`, \`scale\`, \`opacity\`);
  mobius moves its runners along a CSS motion path; prism draws its lattice into an inline SVG. \`syncSpinPhase\`
  pins every visible loop to the shared document timeline origin, and changing \`state\` moves the particles into
  the other pose continuously. The prism variant pauses while hidden.
- Reduced motion freezes on a clean still pose in any variant.

### Accessibility
- Decorative (\`aria-hidden\`); pair with status copy or \`aria-live\` regions.
`

type Args = { state: SpinnerState; variant: SpinnerVariant; speed: number; size: number }

export default {
  title: "UI/Spinner",
  id: "components-spinner",
  component: Spinner,
  tags: ["autodocs"],
  // SAFETY: the literals are valid SpinnerState and SpinnerVariant values.
  args: { state: "working" as SpinnerState, variant: "orbital" as SpinnerVariant, speed: 1, size: 20 },
  argTypes: {
    state: { control: { type: "inline-radio" }, options: ["loading", "working"] },
    variant: { control: { type: "inline-radio" }, options: ["orbital", "mobius", "prism"] },
    speed: { control: { type: "range", min: 0.25, max: 2, step: 0.05 } },
    size: { control: { type: "range", min: 12, max: 64, step: 1 } },
  },
  render: (args: Args) => (
    <Spinner
      state={args.state}
      variant={args.variant}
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

export const Mobius = {
  // SAFETY: the literal is a valid SpinnerVariant.
  args: { variant: "mobius" as SpinnerVariant },
}

export const Prism = {
  // SAFETY: the literal is a valid SpinnerVariant.
  args: { variant: "prism" as SpinnerVariant },
}
