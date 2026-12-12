// @ts-nocheck
import * as mod from "./font"

const docs = `### Overview
Applies the three font choices to the CSS variables every surface reads. The role stacks themselves live in
\`packages/ui/src/styles/theme.css\`; this component only puts a stored family in front of them, keeping the UI role's
sans CJK faces (\`--font-family-sans-cjk\`) between the two so Chinese never falls back into the serif default.

### API
- \`ui\`, \`code\`, \`terminal\`: a stored family per role. Omit or leave empty for the role's built-in stack.

### Variants and states
- Default (no props): every role resolves to its built-in stack.
- Custom: the stored families are prepended to those stacks.

### Behavior
- Writes \`--font-family-sans|mono|terminal\` on \`document.documentElement\` on first render and on every change.
- Clearing a role removes its inline value, so the stylesheet's fallback applies again.

### Accessibility
- Not applicable.

### Theming/tokens
- Role stacks and the default weight live in \`packages/ui/src/styles/theme.css\`.

`

export default {
  title: "UI/Font",
  id: "components-font",
  component: mod.Font,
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
  render: () => (
    <div style={{ display: "grid", gap: "8px" }}>
      <mod.Font />
      <div style={{ "font-family": "var(--font-family-sans)" }}>Vulkara Sans Sample</div>
      <div style={{ "font-family": "var(--font-family-mono)" }}>Vulkara Mono Sample</div>
    </div>
  ),
}

export const Custom = {
  render: () => (
    <div style={{ display: "grid", gap: "8px" }}>
      <mod.Font ui="Georgia" code="Menlo" terminal="Menlo" />
      <div style={{ "font-family": "var(--font-family-sans)" }}>Vulkara Sans Sample</div>
      <div style={{ "font-family": "var(--font-family-mono)" }}>Vulkara Mono Sample</div>
    </div>
  ),
}
