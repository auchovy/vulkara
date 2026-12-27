import { expect, test } from "bun:test"
import { mkdir, mkdtemp, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { cliSourcePlan, staleCliSource } from "./utils"

const built = Date.UTC(2026, 0, 1)

const later = built + 60_000

async function write(file: string, modified: number) {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, "")
  await utimes(file, new Date(modified), new Date(modified))
}

async function artifact() {
  const root = await mkdtemp(path.join(tmpdir(), "vulkara-cli-artifact-"))
  const cli = path.join(root, "packages", "cli", "dist", "cli-windows-x64-baseline")
  await write(path.join(cli, "bin", "vulkara.exe"), built)
  await write(path.join(cli, "package.json"), built)

  return { root, cli }
}

test("the newest CLI source that outran the artifact makes it stale", async () => {
  const { root, cli } = await artifact()
  await write(path.join(root, "packages", "vkx", "src", "runtime-modules.ts"), later)
  await write(path.join(root, "packages", "kernel", "src", "session.ts"), later + 60_000)

  expect(await staleCliSource(cli, root)).toBe(path.normalize("packages/kernel/src/session.ts"))
})

test("an artifact newer than every source is current", async () => {
  const { root, cli } = await artifact()
  await write(path.join(root, "packages", "vkx", "src", "runtime-modules.ts"), built - 60_000)
  await write(path.join(root, "packages", "cli", "script", "build.ts"), built - 60_000)
  await write(path.join(root, "bun.lock"), built - 60_000)

  expect(await staleCliSource(cli, root)).toBeUndefined()
})

test("files a compiled CLI does not read leave it current", async () => {
  const { root, cli } = await artifact()
  await write(path.join(root, "packages", "vkx", "test", "plugin.test.ts"), later)
  await write(path.join(root, "packages", "cli", "script", "build.test.ts"), later)
  await write(path.join(root, "packages", "vkx", "src", "node_modules", "dependency", "index.ts"), later)
  await write(path.join(root, "packages", "desktop", "src", "main", "index.ts"), later)
  await write(path.join(root, "packages", "desktop", "package.json"), later)

  expect(await staleCliSource(cli, root)).toBeUndefined()
})

// Every channel ships a sidecar compiled from this repository; only a non-production build with nothing local falls
// back to the published CLI, and nothing ever ships a stale artifact.
test.each([
  { built: true, stale: undefined, channel: "dev" as const, plan: "reuse" },
  { built: true, stale: undefined, channel: "beta" as const, plan: "reuse" },
  { built: true, stale: undefined, channel: "prod" as const, plan: "reuse" },
  { built: true, stale: "packages/vkx/src/bundle.ts", channel: "dev" as const, plan: "build" },
  { built: true, stale: "packages/vkx/src/bundle.ts", channel: "beta" as const, plan: "build" },
  { built: true, stale: "packages/vkx/src/bundle.ts", channel: "prod" as const, plan: "build" },
  { built: false, stale: undefined, channel: "dev" as const, plan: "download" },
  { built: false, stale: undefined, channel: "beta" as const, plan: "download" },
  { built: false, stale: undefined, channel: "prod" as const, plan: "build" },
])("a $channel build with built=$built and stale=$stale plans to $plan", ({ built, stale, channel, plan }) => {
  expect(cliSourcePlan(built, stale, channel)).toBe(plan)
})
