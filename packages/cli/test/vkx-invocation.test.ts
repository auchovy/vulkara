import { expect, test } from "bun:test"
import { link, mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { invokedAsVkx } from "../src/invocation"

test("recognizes the vkx and vkx.exe process names", () => {
  expect(invokedAsVkx("/usr/local/bin/vkx")).toBe(true)
  expect(invokedAsVkx("C:\\Users\\me\\Vulkara\\vkx.exe")).toBe(true)
  expect(invokedAsVkx("C:\\Users\\me\\Vulkara\\VKX.EXE")).toBe(true)
  expect(invokedAsVkx("vkx")).toBe(true)
  expect(invokedAsVkx("/opt/Vulkara/vulkara-cli")).toBe(false)
  expect(invokedAsVkx("C:\\Users\\me\\Vulkara\\resources\\vulkara-cli.exe")).toBe(false)
  expect(invokedAsVkx("/usr/local/bin/vkx-init")).toBe(false)
})

test.skipIf(process.platform === "win32")("routes a process named vkx or vkx.exe to the vkx commands", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vulkara-vkx-route-"))
  try {
    for (const name of ["vkx", "vkx.exe"]) {
      const executable = path.join(dir, name)
      // 用硬链接给同一个 Bun 二进制改名：Bun 的 process.execPath 会保留硬链接的路径名。
      await link(process.execPath, executable)

      const result = Bun.spawn([executable, "src/index.ts", "--help"], {
        cwd: path.resolve(import.meta.dir, ".."),
        env: { ...process.env, VULKARA_SSH_ASKPASS_PORT: "" },
        stdout: "pipe",
        stderr: "pipe",
      })
      const [stdout, stderr, code] = await Promise.all([
        new Response(result.stdout).text(),
        new Response(result.stderr).text(),
        result.exited,
      ])

      expect(code, `${stdout}\n${stderr}`).toBe(0)
      expect(stdout, name).toContain("Build and manage Vulkara plugins")
      expect(stdout, name).toContain("vkx <subcommand>")
      expect(stdout, name).not.toContain("AI-powered development tool")
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}, 60_000)
