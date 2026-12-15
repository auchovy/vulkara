import { createHash } from "node:crypto"
import { lstat, mkdir, readdir, readFile, rm } from "node:fs/promises"
import { homedir } from "node:os"
import { join, posix, resolve } from "node:path"

export type PackOptions = {
  /** 插件工程根目录，默认是当前工作目录。 */
  readonly root?: string
  /** 输出目录，默认取 `VKX_OUT`，否则写入本地发现目录。 */
  readonly out?: string
}

export type PackResult = {
  readonly archive: string
  readonly entries: number
  readonly tarBytes: number
}

// `.vkx` 是路径有序、mtime 归零的 gzip tar，所以同一份构建会得到同一个文件和 sha256。
// `Bun.Archive.write` 写入时会带上当前 mtime，破坏可复现性；它只留给安装器读取。
//
// 所有插件共用这一份打包器，在插件根目录执行 `bun run pack`。README 在这里从插件根目录加入，
// 而不是由各构建脚本复制：它是探索页展示的插件介绍，漏复制会装出一个没有介绍的插件。
export async function pack(options: PackOptions = {}): Promise<PackResult> {
  const root = options.root ?? process.cwd()
  const dist = join(root, "dist")
  const manifest = (await Bun.file(join(root, "METAINF")).json()) as {
    readonly id: string
    readonly version: string
    readonly [key: string]: unknown
  }
  const readme = join(root, "README.md")

  if (!(await Bun.file(readme).exists())) {
    throw new Error(
      `${manifest.id} has no README.md: it is the introduction its page shows, so every plugin ships one.`,
    )
  }

  // 包写到本地发现目录：按插件 id 和版本分目录，一个版本目录只有一个文件。清单在包里，列版本时会打开它；
  // `VKX_OUT` 让发布构建写到别处。
  const out = options.out
    ? resolve(options.out)
    : process.env.VKX_OUT
      ? resolve(process.env.VKX_OUT)
      : join(homedir(), ".distribution", "plugins", manifest.id, manifest.version)

  await mkdir(out, { recursive: true })

  // `dist/METAINF` 会在下面被改写成校验和清单，所以原始副本既不能声明，也不能打进包。
  const paths = (await walk(dist)).filter((path) => path !== "METAINF").sort(compare)

  // 仍把 README 复制进 `dist` 的构建会让包里出现两个同路径条目。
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
  const archive = join(out, `${manifest.id}-${manifest.version}.vkx`)
  await rm(archive, { force: true })
  await Bun.write(archive, Bun.gzipSync(tar, { level: 9 }))

  return { archive, entries: entries.length, tarBytes: tar.byteLength }
}

function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0
}

async function walk(directory: string, prefix = ""): Promise<string[]> {
  const children = await readdir(directory, { withFileTypes: true })
  const nested = await Promise.all(
    children.map(async (child) => {
      const path = posix.join(prefix, child.name)
      if (child.isDirectory()) return walk(join(directory, child.name), path)
      const info = await lstat(join(directory, child.name))
      if (!info.isFile()) throw new Error(`.vkx cannot contain ${path}: only regular files are allowed`)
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
  // ustar 把超过 100 字节的路径拆成 prefix + name，在目录边界处分开。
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
  throw new Error(`.vkx path is too long for tar: ${path}`)
}
