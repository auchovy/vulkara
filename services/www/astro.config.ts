import { defineConfig } from "astro/config"

// Deployed at the root of its own host, so paths carry no base prefix. The .vkx manual is a static file:
// public/vkx/index.html, written by hand and edited in place, not generated from Markdown.
export default defineConfig({
  base: "/",
  trailingSlash: "always",
})
