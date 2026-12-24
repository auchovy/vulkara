import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import solidPlugin from "vite-plugin-solid"
import tailwindcss from "@tailwindcss/vite"
import { fileURLToPath } from "url"

const theme = fileURLToPath(new URL("./public/vulkara-theme-preload.js", import.meta.url))

const themeScript = readFileSync(theme, "utf8")

const tailwind = tailwindcss()

const tailwindGenerate = tailwind.find((plugin) => plugin.name === "@tailwindcss/vite:generate:serve")

const tailwindHotUpdate = tailwindGenerate?.hotUpdate

// Tailwind 4.3.3 expects a server that Vite's bundled dev hook does not provide.
if (tailwindGenerate && typeof tailwindHotUpdate === "function") {
  tailwindGenerate.hotUpdate = function (context) {
    if (!context.server) return

    return tailwindHotUpdate.call(this, context)
  }
}

// The markdown worker imports these directly, so they are served unbundled to keep worker startup
// stable.
const workerDeps = ["@pierre/highlights", "marked"]

/** @type {import("rolldown").Plugin} */
const bundleNestedWorkerDeps = {
  name: "vulkara-desktop:bundle-nested-worker-deps",
  resolveId(id, importer) {
    if (!importer || !importer.includes("node_modules")) return
    if (!workerDeps.some((dep) => id === dep || id.startsWith(`${dep}/`))) return

    try {
      return createRequire(importer).resolve(id)
    } catch {
      return
    }
  },
}

// The components lab globs every story, and the dependency scan cannot parse a .tsx story that calls import.meta.glob
// itself. The lab is a development tool, so its dependencies are found when it first opens rather than at startup.
/** @type {import("rolldown").Plugin} */
const skipComponentsLab = {
  name: "vulkara-desktop:skip-components-lab",
  resolveId(id) {
    if (id === "@/components-lab/lab") return { id, external: true }
  },
}

export const channel = (() => {
  const raw = process.env.VULKARA_CHANNEL

  if (raw === "local" || raw === "dev" || raw === "beta" || raw === "prod") return raw

  if (process.env.VULKARA_CHANNEL === "latest") return "prod"

  return "dev"
})()

/**
 * @type {import("vite").PluginOption}
 */
export default [
  {
    name: "vulkara-desktop:config",
    config() {
      return {
        resolve: {
          alias: {
            "@": fileURLToPath(new URL("./src", import.meta.url)),
          },
        },
        define: {
          "import.meta.env.VITE_VULKARA_CHANNEL": JSON.stringify(channel),
        },
        worker: {
          format: "es",
        },
        optimizeDeps: {
          exclude: [...workerDeps],
          rolldownOptions: { plugins: [bundleNestedWorkerDeps, skipComponentsLab] },
        },
      }
    },
  },
  {
    name: "vulkara-desktop:theme-preload",
    transformIndexHtml: {
      order: "pre",
      handler: inlineThemePreload,
    },
  },
  ...tailwind,
  // `dev: false` keeps the dev server on the production Solid runtime: the DEV build wraps every props object and
  // memo in debug tracking, which multiplied mount cost in the session timeline (a measured 60ms of the ~100ms
  // activation task).
  //
  // `hot: false` drops solid-refresh. It re-renders a patched component through a proxy memo that runs outside the
  // owner it mounted under, so a patch landing while the module graph is churning re-renders a consumer without its
  // provider ("Global context must be used within a context provider") and, when the patched component inserts its
  // own children, recurses through `insert` until the renderer dies with "Maximum call stack size exceeded". The
  // renderer is bundled in dev, so most edits already force a full reload; this trades the rest of fast refresh for
  // a renderer that cannot be patched into that state.
  solidPlugin({ dev: false, hot: false }),
]

export function inlineThemePreload(html) {
  return html.replace(
    /<script id="vulkara-theme-preload-script" src="(?:\.\/|\/)vulkara-theme-preload\.js"><\/script>/,
    `<script id="vulkara-theme-preload-script">${themeScript}</script>`,
  )
}
