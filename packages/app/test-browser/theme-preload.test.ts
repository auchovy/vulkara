import { expect, test } from "bun:test"
import { inlineThemePreload } from "../vite.js"

// The production HTML carries the theme preload inline, so the first paint already has the user's color scheme.
test.each(["/vulkara-theme-preload.js", "./vulkara-theme-preload.js"])("inlines %s before the renderer runs", (path) => {
  const html = inlineThemePreload(`<script id="vulkara-theme-preload-script" src="${path}"></script>`)
  expect(html).not.toContain(" src=")
  expect(html).toContain("vulkara-color-scheme")
})
