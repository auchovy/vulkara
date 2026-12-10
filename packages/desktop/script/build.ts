#!/usr/bin/env bun
import { $ } from "bun"
import { exists, rm } from "node:fs/promises"
import path from "node:path"
import { copyBuiltCliToResources, downloadCliToResources, getCurrentCli, resolveChannel } from "./utils"
import { verifyBundles } from "./verify-bundles"

// Prepares resources/ (icons, metainfo, the bundled CLI) for VULKARA_CHANNEL and builds the app into out/.
// The CLI comes from ../cli/dist when it holds the target; otherwise dev downloads the published dev CLI,
// beta the beta CLI, and prod fails.
const dir = path.resolve(import.meta.dir, "..")

const cli = path.resolve(dir, "../cli/dist")

const channel = resolveChannel()

process.chdir(dir)

await $`bun ./script/copy-icons.ts ${channel}`

await $`bun ./script/copy-metainfo.ts ${channel}`

// Only a production install ships the official plugins and skills; other channels stay lean.
if (channel === "prod") await $`bun ./script/distribution.ts`
else await rm("resources/distribution", { recursive: true, force: true })

// Every installer carries the plugin SDK: the creator skill resolves `@vulkara/*` from it, and those packages are
// not published to npm. `bun run sdk` rebuilds it without packaging.
await $`bun ./script/sdk.ts`

// The memory vector runtime (resources/embedding) is committed to the repo: packaging never
// downloads it. script/embedding-assets.ts is a maintenance tool for model or llama upgrades.

const built = await exists(path.join(cli, getCurrentCli().package.replace("@vulkara/", "")))

if (channel === "prod" && !built)
  throw new Error(`Production desktop builds bundle the CLI from ${cli}; build it first`)

if (built) await copyBuiltCliToResources(cli)

if (!built) await downloadCliToResources(channel === "beta" ? "beta" : undefined)

await $`bunx electron-vite build`

await verifyBundles(path.join(dir, "out"))
