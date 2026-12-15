#!/usr/bin/env bun
import { $ } from "bun"
import { cp, mkdir, rm } from "node:fs/promises"
import path from "node:path"

// The plugin SDK: the workspace packages a plugin outside this repository resolves `@vulkara/*` from. None of them is
// published to npm, so this tree is the only source. A packaged app ships it beside the bundled CLI, exposes
// VULKARA_SDK_ROOT for it, and `vkx init` copies the tree into the generated project.
//
// Each package is packed by its own `pack` script: it rewrites the TypeScript exports to the built JavaScript and
// declarations, and `bun pm pack` replaces `workspace:*` and `catalog:` with exact versions. That is what lets
// `bun install` in a plugin project resolve the tarballs without the workspace.
const repo = path.resolve(import.meta.dir, "../../..")

const out = path.resolve(import.meta.dir, "../resources/sdk")

const npm = path.join(out, "npm")

// Dependency order matters: every package's declarations resolve their workspace imports from this tree.
const packages = ["schema", "protocol", "util", "ai", "client", "vkx"] as const

await rm(out, { recursive: true, force: true })

await mkdir(npm, { recursive: true })

const versions: string[] = []

const sdkPackages: Record<string, { version: string; tarball: string }> = {}

for (const name of packages) {
  const directory = path.join(repo, "packages", name)
  const manifest = await Bun.file(path.join(directory, "package.json")).json()

  await $`bun run pack`.cwd(directory).quiet()

  const file = `${manifest.name.replace("@", "").replace("/", "-")}-${manifest.version}.tgz`

  await cp(path.join(repo, "dist", "npm", file), path.join(npm, file))
  versions.push(`| \`${manifest.name}\` | \`${manifest.version}\` | \`npm/${file}\` |`)
  sdkPackages[manifest.name] = { version: manifest.version, tarball: `npm/${file}` }
  console.log(`packed ${file}`)
}

const root: { version: string; workspaces: { catalog: Record<string, string> } } = await Bun.file(
  path.join(repo, "package.json"),
).json()

const version = root.version

const effect = root.workspaces.catalog.effect

const toolchain = {
  vite: root.workspaces.catalog.vite,
  "vite-plugin-solid": root.workspaces.catalog["vite-plugin-solid"],
  "solid-js": root.workspaces.catalog["solid-js"],
  "@opentui/core": root.workspaces.catalog["@opentui/core"],
  "@opentui/solid": root.workspaces.catalog["@opentui/solid"],
  "@tsconfig/bun": root.workspaces.catalog["@tsconfig/bun"],
  "@types/bun": root.workspaces.catalog["@types/bun"],
  typescript: root.workspaces.catalog.typescript,
}

// `vkx init` 使用的机器可读索引：tarball 文件名随构建版本变化，CLI 从这里读取而不是自己猜。
await Bun.write(
  path.join(out, "sdk.json"),
  JSON.stringify({ version, effect, packages: sdkPackages, toolchain }, null, 2) + "\n",
)

await Bun.write(
  path.join(out, "README.md"),
  `# Vulkara plugin SDK ${version}

The development kit for Vulkara plugins. It ships with the app and matches its version, so the declarations here are
the API the app actually runs. Run \`vkx init <directory>\` to create a standalone plugin project: it copies this
whole tree into the project's \`sdk/\` directory so the project keeps working after the app is upgraded or
uninstalled; \`sdk.json\` carries the same versions and tarball paths in machine-readable form.

## Packages

| Package | Version | Tarball |
| --- | --- | --- |
${versions.join("\n")}

None of these packages is published to npm. \`vkx init\` already vendors this tree; for a hand-written project copy
it with \`cp -R "\${VULKARA_SDK_ROOT:?}" ./sdk\`, then reference every package as a relative \`file:./sdk/npm/...\`
dependency, plus \`effect@${effect}\`:

\`\`\`bash
ls ./sdk/npm
\`\`\`

\`\`\`json
"dependencies": {
  "@vulkara/vkx": "file:./sdk/npm/vulkara-vkx-${version}.tgz",
  "@vulkara/schema": "file:./sdk/npm/vulkara-schema-${version}.tgz",
  "@vulkara/protocol": "file:./sdk/npm/vulkara-protocol-${version}.tgz",
  "@vulkara/client": "file:./sdk/npm/vulkara-client-${version}.tgz",
  "@vulkara/ai": "file:./sdk/npm/vulkara-ai-${version}.tgz",
  "@vulkara/util": "file:./sdk/npm/vulkara-util-${version}.tgz",
  "effect": "${effect}"
},
"overrides": {
  "@vulkara/vkx": "file:./sdk/npm/vulkara-vkx-${version}.tgz",
  "@vulkara/schema": "file:./sdk/npm/vulkara-schema-${version}.tgz",
  "@vulkara/protocol": "file:./sdk/npm/vulkara-protocol-${version}.tgz",
  "@vulkara/client": "file:./sdk/npm/vulkara-client-${version}.tgz",
  "@vulkara/ai": "file:./sdk/npm/vulkara-ai-${version}.tgz",
  "@vulkara/util": "file:./sdk/npm/vulkara-util-${version}.tgz"
}
\`\`\`

Use the tarball names \`ls ./sdk/npm\` prints, not the ones in this example: a build can pack a patch version.

The \`overrides\` block is required. A tarball declares its siblings at their exact versions, and those versions are
not on npm; the overrides point every occurrence of them at these files instead. \`bun install\` then resolves the
whole tree, taking only third-party packages (\`effect\`, \`@ai-sdk/*\`, \`gray-matter\`, ...) from npm.

## Host-provided modules

The app already runs \`effect\` and \`@vulkara/vkx\`. A plugin lists them in \`METAINF.externals\` and never bundles
them; the plugin shares the app's instances, and a second copy breaks fibers, schemas and layers. \`effect\` must stay
at the exact version above for the same reason.

## Manual

https://vulk.auchovy.com/vkx/
`,
)

console.log(`plugin SDK ${version} -> ${out}`)
