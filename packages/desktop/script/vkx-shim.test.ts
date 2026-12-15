import { expect, test } from "bun:test"
import { chmod, cp, mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const unix = test.skipIf(process.platform === "win32")

async function fixture(root: string, layout: "linux" | "mac") {
  const shim = path.join(import.meta.dirname, "..", "resources", "vkx", "vkx")
  const contents = layout === "mac" ? path.join(root, "Vulkara.app", "Contents") : root
  const resources = layout === "mac" ? path.join(contents, "Resources") : path.join(root, "resources")

  await mkdir(resources, { recursive: true })
  await cp(shim, path.join(contents, "vkx"))
  await chmod(path.join(contents, "vkx"), 0o755)
  await Bun.write(
    path.join(resources, "vulkara-cli"),
    '#!/bin/sh\nprintf "root=%s\\nsdk=%s\\nargs=%s\\n" "$VULKARA_DIR_ROOT" "${VULKARA_SDK_ROOT-}" "$*"\n',
  )
  await chmod(path.join(resources, "vulkara-cli"), 0o755)

  return { contents, resources, shim: path.join(contents, "vkx") }
}

async function invoke(executable: string, env: Record<string, string>) {
  const result = Bun.spawn([executable, "init", "demo"], {
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  })

  const [stdout, stderr, code] = await Promise.all([
    new Response(result.stdout).text(),
    new Response(result.stderr).text(),
    result.exited,
  ])

  expect(code, `${stdout}\n${stderr}`).toBe(0)

  return Object.fromEntries(
    stdout
      .trim()
      .split("\n")
      .map((line) => {
        const index = line.indexOf("=")

        return [line.slice(0, index), line.slice(index + 1)]
      }),
  )
}

unix("vkx shim resolves its own install root through a symlink and overrides inherited variables", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vulkara-vkx-shim-"))

  try {
    const { resources, shim } = await fixture(dir, "linux")
    await mkdir(path.join(resources, "sdk"), { recursive: true })
    await Bun.write(path.join(resources, "sdk", "sdk.json"), "{}")
    const bin = path.join(dir, "bin")
    await mkdir(bin)
    const link = path.join(bin, "vkx")
    await symlink(shim, link)

    const result = await invoke(link, { VULKARA_DIR_ROOT: "/other", VULKARA_SDK_ROOT: "/other/sdk" })
    expect(await realpath(result.root ?? "")).toBe(await realpath(dir))
    expect(await realpath(result.sdk ?? "")).toBe(await realpath(path.join(resources, "sdk")))
    expect(result.args).toBe("vkx init demo")
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

unix("vkx shim unsets an inherited SDK from another install and finds macOS Resources", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vulkara-vkx-shim-mac-"))

  try {
    const app = path.join(dir, "app")
    const { contents, shim } = await fixture(app, "mac")
    const result = await invoke(shim, { VULKARA_DIR_ROOT: "/other", VULKARA_SDK_ROOT: "/other/sdk" })
    expect(await realpath(result.root ?? "")).toBe(await realpath(contents))
    expect(result.sdk).toBe("")

    await mkdir(path.join(contents, "Resources", "sdk"), { recursive: true })
    await Bun.write(path.join(contents, "Resources", "sdk", "sdk.json"), "{}")
    const withSdk = await invoke(shim, { VULKARA_SDK_ROOT: "/other/sdk" })
    expect(await realpath(withSdk.root ?? "")).toBe(await realpath(contents))
    expect(await realpath(withSdk.sdk ?? "")).toBe(await realpath(path.join(contents, "Resources", "sdk")))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
