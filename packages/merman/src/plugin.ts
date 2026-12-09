import { Plugin } from "@vulkara/vix/tui"
import { createMermaidCodeBlockRenderer } from "./markdown.js"
import { resolveVulkaraDiagramPalette } from "./palette.js"

export default Plugin.define({
  id: "vulkara.merman",
  setup(context) {
    context.markdown.registerCodeBlockRenderer(
      "mermaid",
      createMermaidCodeBlockRenderer(context.renderer, () => ({
        colors: resolveVulkaraDiagramPalette(context.theme, context.themeMode),
      })),
    )
  },
})
