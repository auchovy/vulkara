import { afterEach, describe, expect, test } from "bun:test"
import { createServer, type Server, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { downloadInstaller, type Release } from "./update-download"

const encoder = new TextEncoder()

const bytes = (text: string) => encoder.encode(text)

const directories: string[] = []

const servers: Server[] = []

async function directory() {
  const dir = await mkdtemp(path.join(tmpdir(), "vulkara-update-"))
  directories.push(dir)

  return dir
}

async function serve(handler: (request: Request, response: ServerResponse) => void | Promise<void>) {
  const server = createServer(async (incoming, response) => {
    const headers = new Headers()

    for (const [key, value] of Object.entries(incoming.headers)) {
      if (value === undefined) continue

      for (const item of Array.isArray(value) ? value : [value]) headers.append(key, item)
    }

    const request = new Request(`http://127.0.0.1${incoming.url ?? "/"}`, { headers })

    try {
      await handler(request, response)
    } catch {
      response.destroy()
    }
  })

  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  // SAFETY: listen(0, "127.0.0.1") 的回调触发时 address() 一定返回 AddressInfo。
  const address = server.address() as AddressInfo

  return `http://127.0.0.1:${address.port}`
}

async function send(response: ServerResponse, web: Response) {
  const headers: Record<string, string> = {}
  web.headers.forEach((value, key) => {
    headers[key] = value
  })
  response.writeHead(web.status, headers)
  response.end(Buffer.from(await web.arrayBuffer()))
}

function release(url: string, overrides: Partial<Release> = {}): Release {
  return {
    platform: "darwin-arm64",
    version: "9.9.0",
    file: "vulkara-9.9.0.dmg",
    url,
    ...overrides,
  }
}

/** 发送一段内容后在传输中途断开连接，模拟断网而不是服务器返回错误状态。 */
function truncated(
  response: ServerResponse,
  content: Uint8Array,
  cut: number,
  headers: Record<string, string> = {},
  length = true,
) {
  const responseHeaders = { ...headers }

  if (length) responseHeaders["content-length"] = String(content.length)
  response.writeHead(200, responseHeaders)
  response.write(content.slice(0, cut), () => {
    setTimeout(() => {
      if (!response.destroyed) response.destroy()
    }, 25)
  })
}

function rangedResponse(
  request: Request,
  content: Uint8Array,
  options: {
    readonly etag?: string
    readonly lastModified?: string
    readonly ignoreRange?: boolean
    readonly split?: number
  } = {},
) {
  const headers: Record<string, string> = {}

  if (options.etag !== undefined) headers.etag = options.etag

  if (options.lastModified !== undefined) headers["last-modified"] = options.lastModified
  const rangeHeader = request.headers.get("range")

  if (options.ignoreRange || !rangeHeader) {
    return new Response(content, {
      headers: { ...headers, "content-length": String(content.length) },
    })
  }

  const match = /^bytes=(\d+)-$/.exec(rangeHeader)

  if (!match) return new Response("bad range", { status: 416, headers: { "content-range": `bytes */${content.length}` } })
  const start = Number(match[1])

  if (start >= content.length)
    return new Response(null, {
      status: 416,
      headers: { "content-range": `bytes */${content.length}`, ...headers },
    })

  const end =
    options.split === undefined ? content.length - 1 : Math.min(content.length - 1, start + options.split - 1)

  const body = content.slice(start, end + 1)

  return new Response(body, {
    status: 206,
    headers: {
      ...headers,
      "content-range": `bytes ${start}-${end}/${content.length}`,
      "content-length": String(body.length),
    },
  })
}

async function jobEntries(directory: string) {
  return readdir(path.join(directory, ".vulkara-update")).catch((): string[] => [])
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }

  for (const dir of directories.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe("desktop update download", () => {
  test("downloads a fresh installer, reports progress and removes its job directory", async () => {
    const content = bytes("fresh-installer-content")

    const url = await serve(async (_request, response) => {
      await send(
        response,
        new Response(content, {
          headers: { etag: '"v1"', "content-length": String(content.length) },
        }),
      )
    })

    const dir = await directory()
    const progress: number[] = []

    const result = await downloadInstaller(dir, release(url, { size: content.length }), {
      onProgress: (percent) => progress.push(percent),
    })

    expect(await readFile(result.path)).toEqual(Buffer.from(content))
    expect(path.basename(result.path)).toBe("vulkara-9.9.0.dmg")
    expect(progress.at(-1)).toBe(100)
    expect(progress.every((percent) => percent >= 0 && percent <= 100)).toBe(true)
    expect(await jobEntries(dir)).toEqual([])
  })

  test("resumes a partial download across attempts with Range and If-Range", async () => {
    const content = bytes("0123456789".repeat(20))
    const cut = 80
    const requests: Request[] = []

    const url = await serve(async (request, response) => {
      requests.push(request.clone())

      if (requests.length === 1) {
        truncated(response, content, cut, {
          etag: '"v1"',
          "last-modified": "Wed, 21 Oct 2015 07:28:00 GMT",
        })

        return
      }

      await send(
        response,
        rangedResponse(request, content, { etag: '"v1"', lastModified: "Wed, 21 Oct 2015 07:28:00 GMT" }),
      )
    })

    const dir = await directory()
    const target = release(url, { size: content.length })

    await expect(downloadInstaller(dir, target)).rejects.toThrow()
    expect(await jobEntries(dir)).toHaveLength(1)

    const progress: number[] = []

    const result = await downloadInstaller(dir, target, {
      onProgress: (percent) => progress.push(percent),
    })

    expect(await readFile(result.path)).toEqual(Buffer.from(content))
    expect(requests).toHaveLength(2)
    expect(requests[1].headers.get("range")).toMatch(/^bytes=\d+-$/)
    expect(requests[1].headers.get("if-range")).toBe('"v1"')
    expect(progress[0]).toBeGreaterThan(0)
    expect(progress.at(-1)).toBe(100)
    expect(await jobEntries(dir)).toEqual([])
  })

  test("continues when the server returns a shorter 206 range", async () => {
    const content = bytes("abcdefghij".repeat(10))
    const cut = 20
    let requests = 0

    const url = await serve(async (request, response) => {
      requests++

      if (requests === 1) {
        truncated(response, content, cut, { etag: '"v1"' })

        return
      }

      await send(response, rangedResponse(request, content, { etag: '"v1"', split: 30 }))
    })

    const dir = await directory()
    const target = release(url, { size: content.length })

    await expect(downloadInstaller(dir, target)).rejects.toThrow()
    const result = await downloadInstaller(dir, target)

    expect(await readFile(result.path)).toEqual(Buffer.from(content))
    expect(requests).toBeGreaterThanOrEqual(4)
    expect(await jobEntries(dir)).toEqual([])
  })

  test("restarts from zero when If-Range reports the resource changed", async () => {
    const original = bytes("old-content-".repeat(10))
    const replacement = bytes("new-content!".repeat(12))
    const requests: Request[] = []

    const url = await serve(async (request, response) => {
      requests.push(request.clone())

      if (requests.length === 1) {
        truncated(response, original, 30, { etag: '"v1"' })

        return
      }

      await send(
        response,
        new Response(replacement, {
          headers: { etag: '"v2"', "content-length": String(replacement.length) },
        }),
      )
    })

    const dir = await directory()
    const target = release(url)

    await expect(downloadInstaller(dir, target)).rejects.toThrow()
    const result = await downloadInstaller(dir, target)

    expect(await readFile(result.path)).toEqual(Buffer.from(replacement))
    expect(requests).toHaveLength(2)
    expect(requests[1].headers.get("if-range")).toBe('"v1"')
    expect(await jobEntries(dir)).toEqual([])
  })

  test("falls back to a full download when the server ignores Range", async () => {
    const content = bytes("no-range-support-".repeat(10))
    let requests = 0

    const url = await serve(async (request, response) => {
      requests++

      if (requests === 1) {
        truncated(response, content, 50, { etag: '"v1"' })

        return
      }

      await send(response, rangedResponse(request, content, { etag: '"v1"', ignoreRange: true }))
    })

    const dir = await directory()
    const target = release(url, { size: content.length })

    await expect(downloadInstaller(dir, target)).rejects.toThrow()
    const result = await downloadInstaller(dir, target)

    expect(await readFile(result.path)).toEqual(Buffer.from(content))
    expect(requests).toBe(2)
    expect(await jobEntries(dir)).toEqual([])
  })

  test("does not resume a partial download that has no validator", async () => {
    const content = bytes("validatorless-".repeat(10))
    const requests: Request[] = []

    const url = await serve(async (request, response) => {
      requests.push(request.clone())

      if (requests.length === 1) {
        truncated(response, content, 40)

        return
      }

      await send(response, rangedResponse(request, content))
    })

    const dir = await directory()
    const target = release(url, { size: content.length })

    await expect(downloadInstaller(dir, target)).rejects.toThrow()
    const result = await downloadInstaller(dir, target)

    expect(await readFile(result.path)).toEqual(Buffer.from(content))
    expect(requests).toHaveLength(2)
    expect(requests[1].headers.get("range")).toBeNull()
    expect(await jobEntries(dir)).toEqual([])
  })

  test("restarts once when 206 Content-Range does not match the partial offset", async () => {
    const content = bytes("content-range-check-".repeat(8))
    const requests: Request[] = []

    const url = await serve(async (request, response) => {
      requests.push(request.clone())

      if (requests.length === 1) {
        truncated(response, content, 40, { etag: '"v1"' })

        return
      }

      if (requests.length === 2) {
        const start = Number(/^bytes=(\d+)-$/.exec(request.headers.get("range") ?? "")?.[1] ?? 0)
        const body = content.slice(start + 5)
        await send(
          response,
          new Response(body, {
            status: 206,
            headers: {
              etag: '"v1"',
              "content-range": `bytes ${start + 5}-${content.length - 1}/${content.length}`,
              "content-length": String(body.length),
            },
          }),
        )

        return
      }

      await send(response, rangedResponse(request, content, { etag: '"v1"' }))
    })

    const dir = await directory()
    const target = release(url, { size: content.length })

    await expect(downloadInstaller(dir, target)).rejects.toThrow()
    const result = await downloadInstaller(dir, target)

    expect(await readFile(result.path)).toEqual(Buffer.from(content))
    expect(requests).toHaveLength(3)
    expect(requests[2].headers.get("range")).toBeNull()
    expect(await jobEntries(dir)).toEqual([])
  })

  test("finishes an existing partial when the server answers 416 for the completed range", async () => {
    const content = bytes("already-complete-part".repeat(8))
    const cut = 64
    let requests = 0

    const url = await serve(async (request, response) => {
      requests++

      if (requests === 1) {
        truncated(response, content, cut, { etag: '"v1"' }, false)

        return
      }

      const offset = Number(/^bytes=(\d+)-$/.exec(request.headers.get("range") ?? "")?.[1] ?? 0)
      await send(
        response,
        new Response(null, {
          status: 416,
          headers: { etag: '"v1"', "content-range": `bytes */${offset}` },
        }),
      )
    })

    const dir = await directory()
    const target = release(url)

    await expect(downloadInstaller(dir, target)).rejects.toThrow()
    const result = await downloadInstaller(dir, target)

    const downloaded = await readFile(result.path)
    expect(downloaded.length).toBe(cut)
    expect(Buffer.from(content.subarray(0, cut))).toEqual(downloaded)
    expect(requests).toBe(2)
    expect(await jobEntries(dir)).toEqual([])
  })

  test("restarts from zero when 416 reports a different total", async () => {
    const content = bytes("restart-after-416".repeat(10))
    const requests: Request[] = []

    const url = await serve(async (request, response) => {
      requests.push(request.clone())

      if (requests.length === 1) {
        truncated(response, content, 30, { etag: '"v1"' }, false)

        return
      }

      if (requests.length === 2) {
        await send(
          response,
          new Response(null, {
            status: 416,
            headers: { etag: '"v1"', "content-range": "bytes */99999" },
          }),
        )

        return
      }

      await send(response, rangedResponse(request, content, { etag: '"v1"' }))
    })

    const dir = await directory()
    const target = release(url)

    await expect(downloadInstaller(dir, target)).rejects.toThrow()
    const result = await downloadInstaller(dir, target)

    expect(await readFile(result.path)).toEqual(Buffer.from(content))
    expect(requests).toHaveLength(3)
    expect(requests[2].headers.get("range")).toBeNull()
    expect(await jobEntries(dir)).toEqual([])
  })

  test("keeps a user file with the installer name and publishes under a stable versioned name", async () => {
    const content = bytes("stable-name-content")
    let requests = 0

    const url = await serve(async (request, response) => {
      requests++

      if (requests === 1) {
        truncated(response, content, 8, { etag: '"v1"' })

        return
      }

      await send(response, rangedResponse(request, content, { etag: '"v1"' }))
    })

    const dir = await directory()
    await writeFile(path.join(dir, "vulkara-9.9.0.dmg"), "existing")
    const target = release(url, { size: content.length })

    await expect(downloadInstaller(dir, target)).rejects.toThrow()
    const result = await downloadInstaller(dir, target)

    expect(path.basename(result.path)).toBe("vulkara-9.9.0-9.9.0.dmg")
    expect(await readFile(path.join(dir, "vulkara-9.9.0.dmg"), "utf8")).toBe("existing")
    expect(await readFile(result.path)).toEqual(Buffer.from(content))
    expect(await jobEntries(dir)).toEqual([])
  })

  test("never overwrites a destination occupied before finalization", async () => {
    const content = bytes("occupied-destination")
    let requests = 0

    const url = await serve(async (request, response) => {
      requests++

      if (requests === 1) {
        truncated(response, content, 10, { etag: '"v1"' })

        return
      }

      await send(response, rangedResponse(request, content, { etag: '"v1"' }))
    })

    const dir = await directory()
    const target = release(url, { size: content.length })

    await expect(downloadInstaller(dir, target)).rejects.toThrow()
    await writeFile(path.join(dir, "vulkara-9.9.0.dmg"), "appeared-later")
    const result = await downloadInstaller(dir, target)

    expect(path.basename(result.path)).not.toBe("vulkara-9.9.0.dmg")
    expect(await readFile(path.join(dir, "vulkara-9.9.0.dmg"), "utf8")).toBe("appeared-later")
    expect(await readFile(result.path)).toEqual(Buffer.from(content))
  })

  test("cleans up the job when the store rejects the request", async () => {
    const url = await serve(async (_request, response) => {
      await send(response, new Response("missing", { status: 404 }))
    })

    const dir = await directory()

    await expect(downloadInstaller(dir, release(url))).rejects.toThrow("the store answered 404")
    expect(await jobEntries(dir)).toEqual([])
  })

  test("rejects a download whose size does not match the published release and removes its files", async () => {
    const content = bytes("too-short")

    const url = await serve(async (_request, response) => {
      await send(
        response,
        new Response(content, {
          headers: { etag: '"v1"', "content-length": String(content.length) },
        }),
      )
    })

    const dir = await directory()

    await expect(downloadInstaller(dir, release(url, { size: content.length + 10 }))).rejects.toThrow(
      "size does not match",
    )
    expect(await jobEntries(dir)).toEqual([])
  })

  test("aborts promptly on cancellation, keeps the partial and resumes later", async () => {
    const content = bytes("cancel-and-resume-".repeat(12))
    const requests: Request[] = []

    const url = await serve(async (request, response) => {
      requests.push(request.clone())

      if (requests.length === 1) {
        response.writeHead(200, { etag: '"v1"', "content-length": String(content.length) })
        response.write(content.slice(0, 60))

        return
      }

      await send(response, rangedResponse(request, content, { etag: '"v1"' }))
    })

    const dir = await directory()
    const target = release(url, { size: content.length })
    const controller = new AbortController()
    const progress: number[] = []
    let scheduled = false

    await expect(
      downloadInstaller(dir, target, {
        signal: controller.signal,
        onProgress: (percent) => {
          progress.push(percent)

          if (percent > 0 && !scheduled) {
            scheduled = true
            setTimeout(() => controller.abort(new Error("cancelled by test")), 25)
          }
        },
      }),
    ).rejects.toThrow("cancelled by test")
    expect(progress.length).toBeGreaterThan(0)

    const resumed: number[] = []

    const result = await downloadInstaller(dir, target, {
      onProgress: (percent) => resumed.push(percent),
    })

    expect(await readFile(result.path)).toEqual(Buffer.from(content))
    expect(requests).toHaveLength(2)
    expect(requests[1].headers.get("range")).toMatch(/^bytes=\d+-$/)
    expect(resumed[0]).toBeGreaterThan(0)
    expect(await jobEntries(dir)).toEqual([])
  })

  test("removes an empty job when the download times out before writing bytes", async () => {
    const url = await serve((_request, response) => {
      response.writeHead(200, { etag: '"v1"' })
      response.flushHeaders()
    })

    const dir = await directory()

    await expect(
      downloadInstaller(dir, release(url), { signal: AbortSignal.timeout(50) }),
    ).rejects.toThrow()
    expect(await jobEntries(dir)).toEqual([])
  })

  test("removes expired job directories while keeping fresh ones", async () => {
    const content = bytes("cleanup-content")

    const url = await serve(async (_request, response) => {
      await send(
        response,
        new Response(content, {
          headers: { etag: '"v1"', "content-length": String(content.length) },
        }),
      )
    })

    const dir = await directory()
    const jobs = path.join(dir, ".vulkara-update")
    const stale = path.join(jobs, "stale")
    const fresh = path.join(jobs, "fresh")
    await mkdir(stale, { recursive: true })
    await mkdir(fresh, { recursive: true })
    await writeFile(path.join(stale, "installer.part"), "old")
    const old = new Date(Date.now() - 8 * 24 * 60 * 60_000)
    await utimes(stale, old, old)

    const result = await downloadInstaller(dir, release(url, { size: content.length }))

    expect(await readFile(result.path)).toEqual(Buffer.from(content))
    expect(await readdir(jobs)).toEqual(["fresh"])
  })
})
