#!/usr/bin/env bun
import { $ } from "bun"
import { exists, rm } from "node:fs/promises"
import path from "node:path"
import { buildCli, cliSourcePlan, copyBuiltCliToResources, downloadCliToResources, getCurrentCli, resolveChannel, staleCliSource } from "./utils"
import { verifyBundles } from "./verify-bundles"

// Prepares resources/ (icons, metainfo, the bundled CLI) for VULKARA_CHANNEL and builds the app into out/.
// The CLI is compiled from this repository whenever ../cli/dist holds nothing for the target or something older than
// its sources; a dev or beta build with no local artifact downloads the published CLI instead, and prod always builds.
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

// The sidecar is what the app ships as its server, so it must be compiled from this repository as it stands: reuse a
// current artifact, rebuild a stale one, and only fall back to a published CLI when a non-production build has none.
const artifact = path.join(cli, getCurrentCli().package.replace("@vulkara/", ""))

const built = await exists(artifact)

const stale = built ? await staleCliSource(artifact, path.resolve(dir, "../..")) : undefined

const plan = cliSourcePlan(built, stale, channel)

if (plan === "download") await downloadCliToResources(channel === "beta" ? "beta" : undefined)

if (plan === "build") {
  console.log(
    stale
      ? `${stale} is newer than the sidecar in ${artifact}; rebuilding the CLI`
      : `No sidecar for this target in ${artifact}; building the CLI`,
  )
  await buildCli(path.dirname(cli))
}

if (plan !== "download") await copyBuiltCliToResources(cli)

await $`bunx electron-vite build`

await verifyBundles(path.join(dir, "out"))
