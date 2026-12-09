import { SessionProgressIndicatorV2 } from "./session-progress-indicator-v2"
import { createSignal, onCleanup, onMount } from "solid-js"

const docs = `### Overview
Animated glowing orb for in-progress session state.

Ported from uiverse.io/terenceodonoghue/rare-cow-16 (MIT).

### API
- Accepts \`width\` and \`height\` plus standard span props.

### Behavior
- Four blurred copies of a gradient sit under a solid core; the whole orb rotates in a 1.2s loop.
- Blur radius, inset and core border are fractions of the orb size, so 12px and 96px keep the same shape.
- Pauses while scrolled out of view through \`syncSpinPhase\`.

### Accessibility
- Sets \`aria-hidden="true"\` by default.

### Theming
- Colors come from \`--glow-orb-from\`, \`--glow-orb-mid\`, \`--glow-orb-to\` and \`--glow-orb-core\`, defaulting to the purple, blue and cyan palette.
`

export default {
  title: "Vulkara/Status/Session progress",
  id: "components-session-progress-indicator-v2",
  component: SessionProgressIndicatorV2,
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component: docs,
      },
    },
  },
}

export const Basic = {
  render: () => <SessionProgressIndicatorV2 />,
}

export const Sizes = {
  render: () => (
    <div style={{ display: "flex", gap: "16px", "align-items": "center" }}>
      <SessionProgressIndicatorV2 width={12} height={12} />
      <SessionProgressIndicatorV2 />
      <SessionProgressIndicatorV2 width={24} height={24} />
    </div>
  ),
}

export const StressTest = {
  parameters: {
    layout: "fullscreen",
  },
  render: () => <StressGrid />,
}

function StressGrid() {
  const measure = () => ({
    columns: Math.max(1, Math.floor((window.innerWidth + 4) / 20)),
    rows: Math.max(1, Math.floor((window.innerHeight + 4) / 20)),
  })

  const [grid, setGrid] = createSignal(measure())
  const resize = () => setGrid(measure())
  onMount(() => window.addEventListener("resize", resize))
  onCleanup(() => window.removeEventListener("resize", resize))

  return (
    <div
      style={{
        display: "grid",
        width: "100vw",
        height: "100vh",
        overflow: "hidden",
        gap: "4px",
        "grid-template-columns": `repeat(${grid().columns}, 16px)`,
        "grid-template-rows": `repeat(${grid().rows}, 16px)`,
        "place-content": "center",
      }}
    >
      {Array.from({ length: grid().columns * grid().rows }, () => (
        <SessionProgressIndicatorV2 />
      ))}
    </div>
  )
}

export const OnDark = {
  globals: { theme: "dark" },
  render: () => <SessionProgressIndicatorV2 />,
}
