import { TextShimmer } from "./text-shimmer"

const docs = `### Overview
Loading label. It used to carry an animated shimmer sweep; the sweep was removed because its mask-backed layers
repainted on the main thread every frame.

### API
- Required: \`text\` string.
- Optional: \`as\`, \`active\`, \`offset\`, \`class\`.

### Behavior
- Renders the label with the shared typography metrics.
- \`active\` still reports the run state through \`data-active\`; \`offset\` is accepted and ignored.

### Accessibility
- Uses \`aria-label\` with the full text.

### Theming
- Uses \`data-component="text-shimmer"\`.
`

export default {
  title: "UI/TextShimmer",
  id: "ui-text-shimmer",
  component: TextShimmer,
  tags: ["autodocs"],
  parameters: {
    frameBackground: "#fff",
    layout: "padded",
    docs: {
      description: {
        component: docs,
      },
    },
  },
}

export const Active = {
  render: () => (
    <span style={{ "font-size": "13px", "font-weight": "440", "font-family": "var(--font-family-sans)" }}>
      <TextShimmer text="Loading..." active={true} />
    </span>
  ),
}

export const Inactive = {
  render: () => (
    <span style={{ "font-size": "13px", "font-weight": "440", "font-family": "var(--font-family-sans)" }}>
      <TextShimmer text="Static text" active={false} />
    </span>
  ),
}

export const WithOffset = {
  render: () => (
    <div
      style={{
        display: "flex",
        "flex-direction": "column",
        gap: "8px",
        "font-size": "13px",
        "font-weight": "440",
        "font-family": "var(--font-family-sans)",
      }}
    >
      <TextShimmer text="First line" active={true} offset={0} />
      <TextShimmer text="Second line" active={true} offset={5} />
      <TextShimmer text="Third line" active={true} offset={10} />
    </div>
  ),
}
