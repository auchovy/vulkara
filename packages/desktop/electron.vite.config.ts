import path from "node:path"
import { defineConfig } from "electron-vite"
import type { Plugin } from "vite"
import { BetaNotes } from "./script/beta-notes"
// PMT ISSUE [261228]: 替换 Vite bundledDev 内置的 "Bundling in progress" 占位页
import { bundlingFallback } from "./script/bundling-fallback"
import { pickerPlugin } from "./script/picker"
import { nodePtyPackage } from "./script/utils"

function resolveChannel() {
  const raw = process.env.VULKARA_CHANNEL

  if (raw === "local" || raw === "dev" || raw === "beta" || raw === "prod") return raw

  if (raw === "latest") return "prod"

  return "dev"
}

const appPlugin = (await import("@vulkara/app/vite")).default

// A sandbox run builds into its own directory: two dev instances sharing `out` would empty and rewrite each
// other's main bundle while the lazy entry is still being imported. The directory stays one level below the
// package root because DesktopPaths resolves `resources` from the parent of `main`.
const outputRoot = process.env.VULKARA_DESKTOP_OUT_DIR

const outputDir = (scope: "main" | "preload" | "renderer") =>
  outputRoot === undefined ? {} : { outDir: path.resolve(outputRoot, scope) }

// Vite keeps its dependency cache under the package's `node_modules/.vite` by default. A sandbox build
// gives it a cache beside its own output instead.
const cacheDir = outputRoot === undefined ? {} : { cacheDir: path.resolve(outputRoot, ".vite") }

// Every module the entry reaches through static imports lands in one chunk. Automatic splitting
// otherwise fragments the initial graph into ~50 files shared with lazy routes, and each file costs
// the renderer a main-thread request round trip through the main process before first paint.
// Rolldown hands every chunk-name call a fresh context, so the graph is walked once per output.
const initialGraph = new Set<string>()

const initialChunk: Plugin = {
  name: "vulkara-desktop:initial-chunk",
  renderStart() {
    const entries = [...this.getModuleIds()].filter((id) => this.getModuleInfo(id)?.isEntry)
    initialGraph.clear()
    entries.forEach((id) => initialGraph.add(id))

    // A Set's iterator also visits members added while iterating, so this reaches every static import.
    for (const id of initialGraph) this.getModuleInfo(id)?.importedIds.forEach((imported) => initialGraph.add(imported))
  },
}

interface BundledDevOptions {
  getRolldownOptions?: () => Promise<{ output?: { minify?: boolean } | Array<{ minify?: boolean }> }>
}

// Vite's bundled dev build overwrites `output.minify` with false after resolving build options, so
// `build.minify` never reaches the served chunks. The renderer keeps every chunk's source and
// bytecode for the window's lifetime, so restore minification before the dev engine starts.
const bundledDevMinify: Plugin = {
  name: "vulkara-desktop:bundled-dev-minify",
  apply: "serve",
  configureServer(server) {
    const dev = server.environments.client?.bundledDev

    if (!dev) return

    // SAFETY: `bundledDev` is Vite's internal BundledDev instance; `getRolldownOptions` exists at
    // runtime but the type marks it private.
    const withOptions = dev as BundledDevOptions
    const original = withOptions.getRolldownOptions?.bind(dev)

    if (!original) return

    withOptions.getRolldownOptions = async () => {
      const options = await original()
      const outputs = Array.isArray(options.output) ? options.output : options.output ? [options.output] : []

      for (const output of outputs) output.minify = true

      return options
    }
  },
}

export default defineConfig(async ({ command }) => {
  const channel = resolveChannel()
  const nodePtyPkg = nodePtyPackage()

  // Beta builds carry their commit and recent history for the updater's "What's new in beta"; the dev server carries
  // them without asking GitHub, so the page can be tried; other channels none.
  const betaNotes =
    channel === "beta"
      ? await BetaNotes.enrich(BetaNotes.embed(), { token: process.env.GITHUB_TOKEN })
      : command === "serve"
        ? BetaNotes.embed()
        : undefined

  return {
    main: {
      resolve: {
        dedupe: ["effect"],
      },
      define: {
        // Local renderer/server mode still uses the dev application identity and updater policy.
        "import.meta.env.VULKARA_CHANNEL": JSON.stringify(channel === "local" ? "dev" : channel),
      },
      build: {
        ...outputDir("main"),
        // The main process keeps its parsed script source for its whole lifetime; minify dev builds too.
        minify: true,
        rolldownOptions: {
          input: { index: "src/main/index.ts" },
          output: {
            format: "es",
            // V8 stores a script's source as UTF-16 whenever it contains one non-ASCII character, doubling the
            // memory of every bundle that has a localized string. Escaping keeps it one byte per character.
            charset: "ascii",
            // DesktopPaths resolves resources from the main output directory,
            // including when the lazy desktop entry shares it with other chunks.
            chunkFileNames: "[name]-[hash].js",
          },
        },
        externalizeDeps: {
          // Bundle the Effect family together.
          exclude: ["effect", "@effect/platform-node", "@effect/platform-node-shared", "drizzle-orm"],
          include: [nodePtyPkg],
        },
      },
      plugins: [
        {
          name: "vulkara:node-pty-narrower",
          enforce: "pre",
          resolveId(s) {
            if (s === "@lydell/node-pty") return nodePtyPkg

            return undefined
          },
        },
        {
          // Rolldown emits its own scoped createRequire runtime for CommonJS dependencies.
          // electron-vite's post-bundle regex shim injects a top-level `const require` that collides
          // with bundled ESM modules declaring their own `require` (such as @effect/platform-node).
          name: "vulkara:disable-esm-shim",
          configResolved(config) {
            const shim = config.plugins.find((plugin) => plugin.name === "vite:esm-shim")

            if (shim) delete shim.renderChunk
          },
        },
      ],
    },
    preload: {
      build: {
        ...outputDir("preload"),
        minify: command === "build",
        rolldownOptions: {
          input: { index: "src/preload/index.ts" },
          output: {
            format: "cjs",
            // The package is "type": "module". Under --no-sandbox Electron loads the preload
            // through Node's module loader, which treats a .js file as ESM and fails on
            // require("electron"). The sandboxed path ignores the extension.
            entryFileNames: "[name].cjs",
          },
        },
      },
    },
    renderer: {
      ...cacheDir,
      // The renderer runs bundled in dev with no Solid fast refresh, so any source edit from a parallel session
      // forces a full page reload. Reloading the whole app every few seconds pegs the renderer; HMR stays off. A
      // manual reload still picks up changed modules.
      // PMT ISSUE [261228]: 按需求彻底关闭 HMR
      server: { hmr: false },
      experimental: {
        bundledDev: true,
      },
      define: {
        "import.meta.env.VULKARA_VERSION": JSON.stringify(process.env.VULKARA_VERSION),
        "import.meta.env.VITE_VULKARA_CHANNEL": JSON.stringify(channel),
        "import.meta.env.VULKARA_COMMIT": betaNotes ? JSON.stringify(betaNotes.sha) : "undefined",
        "import.meta.env.VULKARA_BETA_NOTES": betaNotes ? JSON.stringify(JSON.stringify(betaNotes)) : "undefined",
        "import.meta.env.VULKARA_TEST_ONBOARDING": JSON.stringify(
          command === "serve" && process.env.VULKARA_TEST_ONBOARDING === "1",
        ),
      },
      // PMT ISSUE [261228]: 用品牌化的打包中页面接管 bundledDev 的首屏回退 HTML
      plugins: [pickerPlugin(), appPlugin, initialChunk, bundledDevMinify, bundlingFallback()],
      publicDir: "../../../app/public",
      root: "src/renderer",
      build: {
        ...outputDir("renderer"),
        // The bundled dev build keeps every module's source in the renderer heap; minifying it cuts tens of MB
        // of script source and bytecode without changing the served modules.
        minify: true,
        sourcemap: true,
        rolldownOptions: {
          input: {
            main: "src/renderer/index.html",
          },
          output: {
            // See the main output: one non-ASCII character makes V8 keep the whole script source as UTF-16.
            charset: "ascii",
            codeSplitting: {
              groups: [{ name: (id) => (initialGraph.has(id) ? "app" : null), priority: 10 }],
            },
          },
        },
      },
    },
  }
})
