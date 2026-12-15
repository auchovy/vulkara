import { existsSync } from "node:fs"
import { mkdir, readdir, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import { Schema } from "effect"

const Package = Schema.Struct({
  version: Schema.NonEmptyString,
  tarball: Schema.NonEmptyString,
})

const Toolchain = Schema.Struct({
  vite: Schema.NonEmptyString,
  "vite-plugin-solid": Schema.NonEmptyString,
  "solid-js": Schema.NonEmptyString,
  "@opentui/core": Schema.NonEmptyString,
  "@opentui/solid": Schema.NonEmptyString,
  "@tsconfig/bun": Schema.NonEmptyString,
  "@types/bun": Schema.NonEmptyString,
  typescript: Schema.NonEmptyString,
})

const Sdk = Schema.Struct({
  version: Schema.NonEmptyString,
  effect: Schema.NonEmptyString,
  packages: Schema.Record(Schema.String, Package),
  toolchain: Toolchain,
})

export type SdkManifest = typeof Sdk.Type
export type Template = "server" | "gui" | "tui"

export const SDK_PACKAGES = [
  "@vulkara/vkx",
  "@vulkara/schema",
  "@vulkara/protocol",
  "@vulkara/client",
  "@vulkara/ai",
  "@vulkara/util",
] as const

// GUI built-in ids are checked by `pluginIdAvailable` with dot-prefix overlap, so a new project must not take any
// of them (or the `vulkara` / `opencode` namespaces) as its id.
const ReservedIds = [
  "vulkara",
  "opencode",
  "context",
  "btw",
  "debug",
  "terminal",
  "file",
  "review",
  "details",
  "browser",
  "pairing",
  "updater",
  "ssh",
  "wsl",
  "microsoft-office",
  "sources",
  "references",
  "goal",
  "memory",
]

export function resolveSdkRoot(
  env: Readonly<Record<string, string | undefined>> = process.env,
  execPath: string = process.execPath,
) {
  const executableDirectory = path.dirname(execPath)
  const candidates = [
    env.VULKARA_SDK_ROOT,
    path.join(executableDirectory, "sdk"),
    env.VULKARA_DIR_ROOT ? path.join(env.VULKARA_DIR_ROOT, "resources", "sdk") : undefined,
  ]
  const found = candidates.find(
    (candidate): candidate is string => candidate !== undefined && existsSync(path.join(candidate, "sdk.json")),
  )
  if (found) return found
  const expected = path.join(executableDirectory, "sdk")
  throw new Error(
    `Cannot find the Vulkara plugin SDK. Set VULKARA_SDK_ROOT to the app's sdk directory (looked for ${expected})`,
  )
}

export async function loadSdk(root: string): Promise<SdkManifest> {
  const file = path.join(root, "sdk.json")
  if (!existsSync(file)) throw new Error(`The Vulkara plugin SDK is missing its sdk.json: ${root}`)
  const text = await Bun.file(file).text()
  const sdk = Schema.decodeUnknownSync(Schema.fromJsonString(Sdk))(text)
  const missing = SDK_PACKAGES.filter((name) => {
    const entry = sdk.packages[name]
    return entry === undefined || !existsSync(path.join(root, entry.tarball))
  })
  if (missing.length > 0) throw new Error(`The Vulkara plugin SDK is incomplete (${root}): ${missing.join(", ")}`)
  return sdk
}

export function derivePluginId(directoryName: string) {
  const normalized = directoryName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-._]+|[-._]+$/g, "")
  const id = normalized || "my-plugin"
  const conflicts = ReservedIds.some(
    (taken) => id === taken || id.startsWith(`${taken}.`) || taken.startsWith(`${id}.`),
  )
  return conflicts ? `plugin-${id}` : id
}

export function displayNameFromDirectory(directoryName: string) {
  const words = directoryName
    .split(/[-_.\s]+/)
    .filter((word) => word.length > 0)
    .map((word) => word[0].toUpperCase() + word.slice(1))
  return words.join(" ") || "Vulkara Plugin"
}

function fileDependency(root: string, tarball: string) {
  return `file:${path.join(root, tarball).replaceAll("\\", "/")}`
}

interface ProjectOptions {
  readonly directoryName: string
  readonly id: string
  readonly displayName: string
  readonly template: Template
  readonly sdk: SdkManifest
  readonly sdkRoot: string
}

function projectFiles(options: ProjectOptions) {
  const { id, displayName, template, sdk, sdkRoot } = options
  const description =
    template === "gui"
      ? "A Vulkara plugin with a desktop interface."
      : template === "tui"
        ? "A Vulkara plugin with a terminal interface."
        : "A new Vulkara plugin."

  const entry: Record<string, string> = { server: "server/main" }
  if (template === "gui") entry.gui = "gui/main"
  if (template === "tui") entry.tui = "tui/main"

  const manifest = {
    apiVersion: 1,
    id,
    version: "0.1.0",
    requires: { vulkara: `^${sdk.version}` },
    entry,
    externals: ["effect", "@vulkara/vkx", "@vulkara/schema"],
    display: { name: displayName, description },
  }

  const dependencies = Object.fromEntries(
    SDK_PACKAGES.map((name) => {
      const pkg = sdk.packages[name]
      if (pkg === undefined) throw new Error(`The Vulkara plugin SDK is missing ${name}`)
      return [name, fileDependency(sdkRoot, pkg.tarball)]
    }),
  )
  const devDependencies: Record<string, string> = {
    "@tsconfig/bun": sdk.toolchain["@tsconfig/bun"],
    "@types/bun": sdk.toolchain["@types/bun"],
    typescript: sdk.toolchain.typescript,
  }
  if (template === "gui") {
    devDependencies["solid-js"] = sdk.toolchain["solid-js"]
    devDependencies.vite = sdk.toolchain.vite
    devDependencies["vite-plugin-solid"] = sdk.toolchain["vite-plugin-solid"]
  }
  if (template === "tui") {
    devDependencies["@opentui/core"] = sdk.toolchain["@opentui/core"]
    devDependencies["@opentui/solid"] = sdk.toolchain["@opentui/solid"]
    devDependencies["solid-js"] = sdk.toolchain["solid-js"]
  }

  const packageJson = {
    $schema: "https://json.schemastore.org/package.json",
    name: id,
    version: "0.1.0",
    private: true,
    type: "module",
    scripts: {
      build: template === "gui" ? "bun run script/build.ts && vite build" : "bun run script/build.ts",
      pack: "bun run script/pack.ts",
      typecheck: "tsc --noEmit",
    },
    dependencies: { ...dependencies, effect: sdk.effect },
    overrides: dependencies,
    devDependencies,
  }

  const include = ["server", "script"]
  if (template === "gui") include.push("gui", "vite.config.ts")
  if (template === "tui") include.push("tui")

  const compilerOptions: Record<string, unknown> = {
    types: ["bun"],
    lib: ["ESNext", "DOM", "DOM.Iterable"],
    noUncheckedIndexedAccess: false,
    noUnusedLocals: true,
  }
  if (template === "gui") {
    compilerOptions.jsx = "preserve"
    compilerOptions.jsxImportSource = "solid-js"
  }
  if (template === "tui") {
    compilerOptions.jsx = "preserve"
    compilerOptions.jsxImportSource = "@opentui/solid"
  }

  const files: Record<string, string> = {
    METAINF: JSON.stringify(manifest, null, 2) + "\n",
    "package.json": JSON.stringify(packageJson, null, 2) + "\n",
    "tsconfig.json":
      JSON.stringify(
        {
          $schema: "https://json.schemastore.org/tsconfig.json",
          extends: "@tsconfig/bun/tsconfig.json",
          compilerOptions,
          include,
        },
        null,
        2,
      ) + "\n",
    "README.md": `# ${displayName}\n\n${description}\n`,
    ".gitignore": "node_modules/\ndist/\n",
    "server/main.ts": serverMain,
    "script/build.ts": buildScript(template),
    "script/pack.ts": packScript,
  }

  if (template === "gui") {
    files["gui/main.tsx"] = guiMain
    files["vite.config.ts"] = viteConfig
  }
  if (template === "tui") files["tui/main.tsx"] = tuiMain(id)

  return files
}

const serverMain = `import { Plugin } from "@vulkara/vkx"
import { PluginManifest } from "@vulkara/schema/plugin-manifest"
import { Schema } from "effect"

const manifest = PluginManifest.decode(await Bun.file(new URL("../METAINF", import.meta.url)).json())

export default Plugin.define({
  id: manifest.id,
  display: manifest.display,

  async activate(ctx) {
    await ctx.tool.transform((tools) => {
      tools.namespace({ name: manifest.id, description: manifest.display.description })
      tools.add({
        name: "echo",
        description: "Return the text it was given.",
        input: Schema.Struct({ text: Schema.String }),
        output: Schema.Struct({ text: Schema.String }),
        execute: async ({ text }) => ({ output: { text }, content: text }),
      })
    })
  },
})
`

const guiMain = `import { Command, Plugin, Slot } from "@vulkara/vkx/gui"

export default Plugin.define({
  setup(ctx) {
    ctx.add(Slot, {
      at: "window.bottom",
      render: () => <div>Hello from your Vulkara plugin</div>,
    })
    ctx.add(Command, {
      id: "hello",
      title: "Say hello",
      run: () => {
        ctx.toast.show({ title: "Hello from your Vulkara plugin" })
      },
    })
  },
})
`

const viteConfig = `import { defineConfig } from "vite"
import { gui } from "@vulkara/vkx/gui/vite"

export default defineConfig({ plugins: [gui()] })
`

function tuiMain(id: string) {
  return `import { Plugin } from "@vulkara/vkx/tui"

export default Plugin.define({
  id: ${JSON.stringify(id)},
  setup(context) {
    context.ui.slot({
      append: "sidebar.content",
      render: () => <text>Hello from your Vulkara plugin</text>,
    })
    context.keymap.layer(() => ({
      commands: [
        {
          id: ${JSON.stringify(`${id}.hello`)},
          title: "Say hello",
          run: () => context.ui.toast.show({ message: "Hello from your Vulkara plugin" }),
        },
      ],
    }))
  },
})
`
}

function buildScript(template: Template) {
  const tui =
    template === "tui"
      ? `\n// The TUI host loads the .tsx source directly, so copy it beside the server bundle.\nawait cp(join(root, "tui"), join(dist, "tui"), { recursive: true })\n`
      : ""
  return `import { cp, mkdir, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"

const root = join(import.meta.dir, "..")
const dist = join(root, "dist")
const manifest = await Bun.file(join(root, "METAINF")).json()

await rm(dist, { recursive: true, force: true })
await mkdir(join(dist, "server"), { recursive: true })

const build = await Bun.build({
  entrypoints: [join(root, "server", "main.ts")],
  target: "bun",
  format: "esm",
  outdir: join(dist, "server"),
  naming: "main.js",
  external: [...manifest.externals, "node:*"],
})

if (!build.success) {
  for (const log of build.logs) console.error(log)
  process.exit(1)
}

await cp(join(root, "skills"), join(dist, "skills"), { recursive: true }).catch(() => undefined)
await cp(join(root, "METAINF"), join(dist, "METAINF"))
${tui}
await writeFile(
  join(dist, "package.json"),
  JSON.stringify(
    {
      name: manifest.id,
      version: manifest.version,
      type: "module",
      main: "./server/main.js",
      exports: { ".": "./server/main.js" },
    },
    null,
    2,
  ) + "\\n",
)

console.log(\`built \${manifest.id} \${manifest.version} -> \${dist}\`)
`
}

const packScript = `import { createHash } from "node:crypto"
import { mkdir, readdir, readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join, relative, sep } from "node:path"

const root = join(import.meta.dir, "..")
const dist = join(root, "dist")
const manifest = await Bun.file(join(root, "METAINF")).json()

async function walk(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true })
  const nested = await Promise.all(
    entries.map((entry) => {
      const full = join(directory, entry.name)
      return entry.isDirectory() ? walk(full) : [full]
    }),
  )
  return nested.flat()
}

const paths = (await walk(dist))
  .map((file) => relative(dist, file).split(sep).join("/"))
  .filter((p) => p !== "METAINF")
  .sort()

const files: Record<string, Uint8Array> = {}
const checks: { path: string; sha256: string }[] = []

for (const p of paths) {
  const bytes = new Uint8Array(await readFile(join(dist, ...p.split("/"))))
  files[p] = bytes
  checks.push({ path: p, sha256: createHash("sha256").update(bytes).digest("hex") })
}

// README is the plugin introduction, taken from the project root instead of dist.
const readme = new Uint8Array(await readFile(join(root, "README.md")))
files["README.md"] = readme
checks.push({ path: "README.md", sha256: createHash("sha256").update(readme).digest("hex") })

files["METAINF"] = new TextEncoder().encode(
  JSON.stringify({ ...manifest, files: checks }, null, 2) + "\\n",
)

const out = join(homedir(), ".distribution", "plugins", manifest.id, manifest.version)
await mkdir(out, { recursive: true })

const archive = join(out, \`\${manifest.id}-\${manifest.version}.vkx\`)
await Bun.Archive.write(archive, files, { compress: "gzip", level: 9 })

console.log(\`packed \${archive}\`)
`

export async function scaffold(options: {
  readonly directory: string
  readonly template: Template
  readonly name?: string
  readonly sdkRoot: string
}) {
  const directory = path.resolve(options.directory)
  const directoryName = path.basename(directory)
  const sdk = await loadSdk(options.sdkRoot)
  const id = derivePluginId(directoryName)
  const displayName = options.name?.trim() || displayNameFromDirectory(directoryName)

  if (existsSync(directory)) {
    const info = await stat(directory)
    if (!info.isDirectory()) throw new Error(`Not a directory: ${directory}`)
    if ((await readdir(directory)).length > 0) throw new Error(`Directory is not empty: ${directory}`)
  }

  const files = projectFiles({ directoryName, id, displayName, template: options.template, sdk, sdkRoot: options.sdkRoot })
  await mkdir(directory, { recursive: true })
  await Promise.all(
    Object.entries(files).map(async ([name, content]) => {
      const target = path.join(directory, name)
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(target, content, "utf8")
    }),
  )

  return { directory, id, name: displayName }
}
