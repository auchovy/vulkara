import { defineConfig } from "astro/config"

// Served under /v2/. The .vix manual is a static file: public/vix/index.html,
// written by hand and edited in place, not generated from Markdown.
export default defineConfig({
  base: "/v2/",
  trailingSlash: "always",
})
