import { expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, symlink, utimes } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { pack } from "../src/pack"

async function fixture(root: string) {
  await Bun.write(
    path.join(root, "METAINF"),
    JSON.stringify({ apiVersion: 1, id: "test.pack", version: "1.2.3", entry: { server: "server/main" } }),
  )
  await Bun.write(path.join(root, "README.md"), "# Test pack\n")
  await mkdir(path.join(root, "dist", "server"), { recursive: true })
  await Bun.write(path.join(root, "dist", "server", "main.js"), "export default {}\n")
  await Bun.write(path.join(root, "dist", "METAINF"), "{}")
  await Bun.write(path.join(root, "dist", "package.json"), '{"type":"module"}\n')
}

test("packs deterministically into a sorted zero-mtime archive", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "vulkara-pack-"))
  try {
    await fixture(root)
    const out = path.join(root, "out")
    const first = await pack({ root, out })

    // 修改 mtime 和写入顺序不应改变归档内容。
    const future = new Date(Date.now() + 60_000)
    await utimes(path.join(root, "dist", "server", "main.js"), future, future)
    const second = await pack({ root, out })

    expect(second.archive).toBe(first.archive)
    expect(await Bun.file(second.archive).bytes()).toEqual(await Bun.file(first.archive).bytes())

    const bytes = new Uint8Array(await Bun.file(first.archive).bytes())
    const tar = Bun.gunzipSync(bytes)
    // ustar 头的 mtime 字段必须完全是 0。
    expect(new TextDecoder().decode(tar.subarray(136, 148))).toBe("00000000000\0")

    const archive = new Bun.Archive(bytes)
    const files = await archive.files()
    const declared = JSON.parse(await files.get("METAINF")!.text())
    expect(declared.files.map((file: { path: string }) => file.path)).toEqual([
      "package.json",
      "server/main.js",
      "README.md",
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("writes to VKX_OUT unless an explicit output directory is given", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "vulkara-pack-out-"))
  const previous = process.env.VKX_OUT
  try {
    await fixture(root)
    const envOut = path.join(root, "env-out")
    const optionOut = path.join(root, "option-out")
    process.env.VKX_OUT = envOut

    expect((await pack({ root })).archive).toBe(path.join(envOut, "test.pack-1.2.3.vkx"))
    expect((await pack({ root, out: optionOut })).archive).toBe(path.join(optionOut, "test.pack-1.2.3.vkx"))
  } finally {
    if (previous === undefined) delete process.env.VKX_OUT
    else process.env.VKX_OUT = previous
    await rm(root, { recursive: true, force: true })
  }
})

test("rejects a missing README or a dist README", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "vulkara-pack-readme-"))
  try {
    await fixture(root)
    await Bun.write(path.join(root, "dist", "README.md"), "duplicate\n")
    await expect(pack({ root, out: path.join(root, "out") })).rejects.toThrow("copies README.md")

    await rm(path.join(root, "dist", "README.md"))
    await rm(path.join(root, "README.md"))
    await expect(pack({ root, out: path.join(root, "out") })).rejects.toThrow("has no README.md")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test.skipIf(process.platform === "win32")("rejects non-regular entries in dist", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "vulkara-pack-regular-"))
  try {
    await fixture(root)
    await symlink("main.js", path.join(root, "dist", "server", "link.js"))
    await expect(pack({ root, out: path.join(root, "out") })).rejects.toThrow("only regular files are allowed")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
