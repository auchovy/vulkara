#!/usr/bin/env bun
import { createHash } from "node:crypto"
import { mkdir, readdir, readFile, rm, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { join, posix, resolve } from "node:path"

// `.vix` is a gzipped tar with sorted paths and a zero mtime, so the same build produces the same file and
// sha256. Bun.Archive stamps entry mtimes from the moment it writes, which breaks that guarantee on the write path;
// it stays the read path for the installer.
//
// Every plugin shares this one packer, run from the plugin's own directory (`bun run pack`). The README is added here,
// from the plugin root, rather than by each build script: it is the introduction Explore shows for the plugin, and a
// build that forgot to copy it shipped a plugin with no introduction at all.
const root = process.cwd()
const dist = join(root, "dist")
const manifest = await Bun.file(join(root, "METAINF")).json()
const readme = join(root, "README.md")

if (!(await Bun.file(readme).exists())) {
  throw new Error(`${manifest.id} has no README.md: it is the introduction its page shows, so every plugin ships one.`)
}

// Packs land in the local discover directory, under the plugin id and version, one single-file bundle per version.
// The manifest travels inside the archive, so listing a version opens it; `VIX_OUT` keeps release builds elsewhere.
const out = process.env.VIX_OUT
  ? resolve(process.env.VIX_OUT)
  : join(homedir(), ".distribution", "plugins", manifest.id, manifest.version)

await mkdir(out, { recursive: true })

// `dist/METAINF` is rewritten below with the checksum list, so the pristine copy must not be declared or packed.
const paths = (await walk(dist)).filter((path) => path !== "METAINF").sort(compare)

// A build that still copies the README into `dist` would put two entries with one path in the archive.
if (paths.includes("README.md")) {
  throw new Error(`${manifest.id} copies README.md into dist; the packer adds it from the plugin root.`)
}

const files = await Promise.all(
  [...paths, "README.md"].map(async (path) => ({
    path,
    bytes: new Uint8Array(await readFile(path === "README.md" ? readme : join(dist, path))),
  })),
)
const declared = {
  ...manifest,
  files: files.map((file) => ({ path: file.path, sha256: createHash("sha256").update(file.bytes).digest("hex") })),
}
const entries = [
  ...files,
  { path: "METAINF", bytes: new TextEncoder().encode(JSON.stringify(declared, null, 2) + "\n") },
].sort((a, b) => compare(a.path, b.path))

const tar = concat([
  ...entries.flatMap((entry) => [entryHeader(entry.path, entry.bytes.byteLength), pad(entry.bytes)]),
  zeroBlock(),
  zeroBlock(),
])
const archive = join(out, `${manifest.id}-${manifest.version}.vix`)
await rm(archive, { force: true })
await Bun.write(archive, Bun.gzipSync(tar, { level: 9 }))

console.log(`packed ${archive} (${entries.length} entries, ${(tar.byteLength / 1024 / 1024).toFixed(1)} MiB of tar)`)

function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0
}

async function walk(directory: string, prefix = ""): Promise<string[]> {
  const children = await readdir(directory, { withFileTypes: true })
  const nested = await Promise.all(
    children.map(async (child) => {
      const path = posix.join(prefix, child.name)
      if (child.isDirectory()) return walk(join(directory, child.name), path)
      const info = await stat(join(directory, child.name))
      if (!info.isFile()) throw new Error(`.vix cannot contain ${path}: only regular files are allowed`)
      return [path]
    }),
  )
  return nested.flat()
}

function concat(parts: Uint8Array[]) {
  const size = parts.reduce((total, part) => total + part.byteLength, 0)
  const output = new Uint8Array(size)
  let offset = 0
  for (const part of parts) {
    output.set(part, offset)
    offset += part.byteLength
  }
  return output
}

function pad(bytes: Uint8Array) {
  const remainder = bytes.byteLength % 512
  return remainder === 0 ? bytes : concat([bytes, new Uint8Array(512 - remainder)])
}

function zeroBlock() {
  return new Uint8Array(512)
}

function entryHeader(path: string, size: number) {
  const header = new Uint8Array(512)
  const write = (value: string, offset: number, length: number) => {
    header.set(new TextEncoder().encode(value).subarray(0, length), offset)
  }
  const octal = (value: number, length: number) => value.toString(8).padStart(length - 1, "0") + "\0"
  // ustar stores paths over 100 bytes as prefix + name, split at a directory boundary.
  const [name, prefix] = split(path)
  write(name, 0, 100)
  write("0000644\0", 100, 8)
  write("0000000\0", 108, 8)
  write("0000000\0", 116, 8)
  write(octal(size, 12), 124, 12)
  write(octal(0, 12), 136, 12)
  write("        ", 148, 8)
  write("0", 156, 1)
  write("ustar\0", 257, 6)
  write("00", 263, 2)
  write(prefix, 345, 155)
  const checksum = header.reduce((total, byte) => total + byte, 0)
  write(checksum.toString(8).padStart(6, "0") + "\0 ", 148, 8)
  return header
}

function split(path: string) {
  const encoder = new TextEncoder()
  if (encoder.encode(path).byteLength <= 100) return [path, ""] as const
  const parts = path.split("/")
  for (let index = parts.length - 1; index > 0; index--) {
    const prefix = parts.slice(0, index).join("/")
    const name = parts.slice(index).join("/")
    if (encoder.encode(prefix).byteLength <= 155 && encoder.encode(name).byteLength <= 100)
      return [name, prefix] as const
  }
  throw new Error(`.vix path is too long for tar: ${path}`)
}
