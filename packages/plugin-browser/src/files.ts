export * as BrowserFiles from "./files.js"

import { Browser } from "./rpc.js"
import { Tool } from "@vulkara/schema/tool"
import { Effect } from "effect"

// Files cross machines as bytes. Only this endpoint interprets its local paths.
export const read = Effect.fn("BrowserFiles.read")((paths: readonly string[], directory: string) =>
  Effect.tryPromise({
    try: async () => {
      const { open } = await import("node:fs/promises")
      const { resolve, basename, extname } = await import("node:path")
      const files = await Promise.all(
        paths.map(async (input) => {
          const file = await open(resolve(directory, input), "r")
          try {
            const stat = await file.stat()
            if (!stat.isFile())
              throw new Error("上传路径必须指向文件，而不是目录。请选择一个服务器本地文件。")
            if (stat.size > Browser.MAX_FILE_BYTES)
              throw new Error(
                `上传文件为 ${stat.size} 字节；上限是 ${Browser.MAX_FILE_BYTES} 字节（5 MiB）。请选择更小的文件；不要重试同一上传。`,
              )
            return {
              id: Browser.FileID.make(`file_${crypto.randomUUID()}`),
              name: basename(input),
              mime: types[extname(input).toLowerCase()] ?? "application/octet-stream",
              data: new Uint8Array(await file.readFile()),
            }
          } finally {
            await file.close()
          }
        }),
      )
      if (files.reduce((size, file) => size + file.data.byteLength, 0) > Browser.MAX_FILE_BYTES)
        throw new Error(
          "选中的上传文件总计超过 5 MiB。请发送更少或更小的文件；拆成一批并不能绕过总上限。",
        )
      return files
    },
    catch: (error) => failure("read", error),
  }),
)

const types: Record<string, string> = {
  ".txt": "text/plain",
  ".csv": "text/csv",
  ".json": "application/json",
  ".html": "text/html",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".zip": "application/zip",
  ".gz": "application/gzip",
}

export const save = Effect.fn("BrowserFiles.save")((files: readonly Browser.File[]) =>
  Effect.tryPromise({
    try: async () => {
      if (files.length === 0) return []
      if (files.reduce((size, file) => size + file.data.byteLength, 0) > Browser.MAX_FILE_BYTES)
        throw new Error(
          "捕获文件超过了 5 MiB 的总传输上限。请使用更小的截图、更短的 trace/profile，或更小的页面进行堆捕获；不要重试相同捕获。",
        )
      const { mkdtemp, mkdir, writeFile } = await import("node:fs/promises")
      const { join } = await import("node:path")
      const { tmpdir } = await import("node:os")
      const directory = await mkdtemp(join(tmpdir(), "vulkara-browser-"))
      return Promise.all(
        files.map(async (file, index) => {
          const name = captureName(file.name)
          await mkdir(join(directory, String(index)))
          const path = join(directory, String(index), name)
          await writeFile(path, file.data, { flag: "wx" })
          return { id: file.id, name: file.name, mime: file.mime, bytes: file.data.byteLength, path }
        }),
      )
    },
    catch: (error) => failure("save", error),
  }),
)

// `.`/`..` escape the per-file directory and Windows resolves device names such as CON.txt regardless of directory.
export function captureName(name: string) {
  const sanitized = name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-160)
  if (!sanitized || /^\.{1,2}$/.test(sanitized) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(sanitized))
    return "capture"
  return sanitized
}

function failure(operation: "read" | "save", error: unknown) {
  const detail = error instanceof Error ? error.message.slice(0, 400) : String(error).slice(0, 400)
  const code =
    error instanceof Error && "code" in error && typeof error.code === "string" && !detail.startsWith(error.code)
      ? `${error.code}: `
      : ""
  const recovery =
    operation === "save"
      ? "浏览器可能已经完成捕获，但无法确认服务器本地导出。请检查服务器上的可用空间和写入权限。使用 browser.files.list({tabID}) 和 browser.files.get({tabID,fileID}) 获取已有的已完成捕获，而不是重复其浏览器操作。"
      : "上传路径位于服务器上，而不是桌面端。请检查每个路径在服务器上存在、是文件且可读；修正路径或选择更小的文件后再重试。"
  return new Tool.Error({
    message: `无法在服务器上${operation === "save" ? "保存" : "读取"}浏览器文件。${recovery} 详情：${code}${detail}`,
    error,
  })
}
