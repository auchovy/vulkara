import { expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const manifest = {
  apiVersion: 1,
  id: "test.dev",
  version: "0.1.0",
  entry: { server: "server/main" },
  display: { name: "Test Dev", description: "Test plugin project." },
}

async function project(root: string, entry = "first") {
  await mkdir(path.join(root, "dist", "server"), { recursive: true })
  await writeFile(path.join(root, "METAINF"), JSON.stringify(manifest, null, 2))
  await writeFile(path.join(root, "README.md"), "# Test Dev\n")
  await writeFile(path.join(root, "dist", "server", "main.js"), `export default { id: "test.dev", marker: "${entry}" }\n`)
}

async function cli(args: string[], env: Record<string, string>) {
  const child = Bun.spawn([process.execPath, "run", path.join(import.meta.dir, "../src/index.ts"), ...args], {
    cwd: path.join(import.meta.dir, ".."),
    env: { ...process.env, VULKARA_SSH_ASKPASS_PORT: "", ...env },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  return { stdout, stderr, exitCode }
}

test(
  "vkx pack writes a .vkx bundle honouring VKX_OUT",
  async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "vulkara-vkx-pack-"))
    try {
      const source = path.join(root, "plugin")
      const out = path.join(root, "out")
      await project(source)

      const result = await cli(["vkx", "pack", source], { VKX_OUT: out })

      expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0)
      const archivePath = path.join(out, "test.dev-0.1.0.vkx")
      expect(result.stdout).toContain(archivePath)
      const archive = new Bun.Archive(new Uint8Array(await readFile(archivePath)))
      expect([...(await archive.files()).keys()].sort()).toEqual(["METAINF", "README.md", "server/main.js"])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
  60_000,
)

test(
  "vkx install installs a project and replaces an existing same-version copy",
  async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "vulkara-vkx-install-"))
    try {
      const source = path.join(root, "plugin")
      const home = path.join(root, "home")
      const env = {
        VULKARA_TEST_HOME: home,
        XDG_DATA_HOME: path.join(home, "data"),
        XDG_CONFIG_HOME: path.join(home, "config"),
        XDG_CACHE_HOME: path.join(home, "cache"),
        XDG_STATE_HOME: path.join(home, "state"),
      }
      await project(source)

      const first = await cli(["vkx", "install", source], env)
      expect(first.exitCode, `${first.stdout}\n${first.stderr}`).toBe(0)
      expect(first.stdout).toContain("Installed test.dev 0.1.0")
      const entry = path.join(home, ".vulkara", "vkx", "test.dev", "server", "main.js")
      expect(await readFile(entry, "utf8")).toContain("first")

      await project(source, "second")
      const second = await cli(["vkx", "install", source], env)
      expect(second.exitCode, `${second.stdout}\n${second.stderr}`).toBe(0)
      expect(second.stdout).toContain("Updated test.dev 0.1.0")
      expect(await readFile(entry, "utf8")).toContain("second")
      // 安装用的临时归档不写成可发现的版本。
      expect(existsSync(path.join(home, ".distribution"))).toBe(false)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
  60_000,
)
