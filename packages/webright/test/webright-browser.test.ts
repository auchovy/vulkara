import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BrowserRuntime } from "@vulkara/webright/browser"

type FakeContext = {
  readonly on: () => void
  readonly pages: () => readonly never[]
  readonly browser: () => { readonly version: () => string }
}

type FakeBrowser = {
  readonly contexts: () => readonly FakeContext[]
  readonly close: () => Promise<void>
  readonly on: (event: string, listener: () => void) => void
  readonly disconnect: () => void
  readonly closeCount: () => number
}

const context = (): FakeContext => ({
  on: () => undefined,
  pages: () => [],
  browser: () => ({ version: () => "test" }),
})

const browser = (contexts: readonly FakeContext[]): FakeBrowser => {
  const listeners = new Map<string, Array<() => void>>()
  let closes = 0
  return {
    contexts: () => contexts,
    close: async () => {
      closes++
    },
    on: (event, listener) => {
      const current = listeners.get(event) ?? []
      current.push(listener)
      listeners.set(event, current)
    },
    disconnect: () => {
      listeners.get("disconnected")?.forEach((listener) => listener())
    },
    closeCount: () => closes,
  }
}

let assets: string
let profile: string
const previousAssets = process.env.VULKARA_BUILTIN_ASSETS

beforeAll(async () => {
  assets = await mkdtemp(join(tmpdir(), "vulkara-webright-"))
  profile = join(assets, "profile")
  const packaged = join(assets, "webright", "playwright-core")
  await mkdir(packaged, { recursive: true })
  await writeFile(
    join(packaged, "index.js"),
    "module.exports = { chromium: { connectOverCDP: (...args) => globalThis.__webrightConnectOverCDP(...args) } }\n",
  )
  process.env.VULKARA_BUILTIN_ASSETS = assets
})

afterAll(async () => {
  if (previousAssets === undefined) delete process.env.VULKARA_BUILTIN_ASSETS
  else process.env.VULKARA_BUILTIN_ASSETS = previousAssets
  delete (globalThis as { __webrightConnectOverCDP?: unknown }).__webrightConnectOverCDP
  await rm(assets, { recursive: true, force: true })
})

const connectOverCDP = mock(async (_endpoint: string): Promise<FakeBrowser> => {
  throw new Error("connectOverCDP was not configured")
})

beforeEach(() => {
  connectOverCDP.mockReset()
  Object.assign(globalThis, { __webrightConnectOverCDP: connectOverCDP })
})

const runtime = () => BrowserRuntime.create({ cdp: "http://127.0.0.1:9222", profile })

// PMT ISSUE [261228]: headless 与 Electron 的 CDP 端点没有用户可见窗口，不能被当作可复用的浏览器。
test("does not reuse headless or Electron CDP endpoints", () => {
  const endpoint = (userAgent: string) => ({
    webSocketDebuggerUrl: "ws://127.0.0.1:9333/devtools/browser/test",
    "Protocol-Version": "1.3",
    "User-Agent": userAgent,
  })
  expect(BrowserRuntime.isVisibleBrowser(endpoint("Mozilla/5.0 HeadlessChrome/138.0.0.0 Safari/537.36"))).toBe(
    false,
  )
  expect(BrowserRuntime.isVisibleBrowser(endpoint("Mozilla/5.0 Chrome/138.0.0.0 Safari/537.36"))).toBe(true)
  expect(BrowserRuntime.isVisibleBrowser(endpoint("Mozilla/5.0 Electron/33.0.0 Chrome/130.0.0.0 Safari/537.36"))).toBe(
    false,
  )
})

test("closes the CDP connection when the adopted browser has no window", async () => {
  const empty = browser([])
  connectOverCDP.mockResolvedValueOnce(empty)
  const instance = runtime()
  const status = await instance.status()
  expect(status.ready).toBe(false)
  expect(status.error).toContain("no default context")
  expect(empty.closeCount()).toBe(1)
  await instance.dispose()
  expect(empty.closeCount()).toBe(1)
})

test("reconnects after a disconnect and ignores stale disconnect events", async () => {
  const first = browser([context()])
  const second = browser([context()])
  connectOverCDP.mockResolvedValueOnce(first).mockResolvedValueOnce(second)
  const instance = runtime()
  const initial = await instance.status()
  expect(initial.ready).toBe(true)
  expect(connectOverCDP).toHaveBeenCalledTimes(1)

  first.disconnect()
  const reconnected = await instance.status()
  expect(reconnected.ready).toBe(true)
  expect(connectOverCDP).toHaveBeenCalledTimes(2)

  first.disconnect()
  const stillConnected = await instance.status()
  expect(stillConnected.ready).toBe(true)
  expect(connectOverCDP).toHaveBeenCalledTimes(2)

  await instance.dispose()
  expect(second.closeCount()).toBe(1)
  expect(first.closeCount()).toBe(0)
})

test("dispose waits for an in-flight launch, closes its connection and refuses future launches", async () => {
  const gate = Promise.withResolvers<FakeBrowser>()
  const late = browser([context()])
  connectOverCDP.mockReturnValueOnce(gate.promise)
  const instance = runtime()
  const status = instance.status()
  const disposing = instance.dispose()
  gate.resolve(late)
  await status
  await disposing
  expect(late.closeCount()).toBe(1)

  const after = await instance.status()
  expect(after.ready).toBe(false)
  expect(after.error).toContain("disposed")
  expect(connectOverCDP).toHaveBeenCalledTimes(1)
})

test("stops an owned browser when adopting a different existing endpoint", async () => {
  const ownedBrowser = browser([context()])
  const userBrowser = browser([context()])
  let stops = 0
  let starts = 0
  let probed: number[] = []
  const owned = {
    pid: 4333,
    port: 9333,
    stop: async () => {
      stops += 1
    },
  }
  connectOverCDP.mockImplementation(async (endpoint: string) => {
    if (endpoint.endsWith(":9333")) return ownedBrowser
    if (endpoint.endsWith(":9222")) return userBrowser
    throw new Error(`unexpected endpoint ${endpoint}`)
  })
  const instance = BrowserRuntime.create(
    { profile },
    {
      probePorts: async () => probed,
      runningBrowsers: async () => [],
      chromePath: () => "/fake/chrome",
      startChrome: async () => {
        starts += 1
        return { port: 9333, owned }
      },
    },
  )
  expect(await instance.status()).toMatchObject({ ready: true, browser: "chrome-cdp:9333" })
  expect(starts).toBe(1)

  ownedBrowser.disconnect()
  probed = [9222, 9333]
  expect(await instance.status()).toMatchObject({ ready: true, browser: "chrome-cdp:9222" })
  // 接入用户浏览器前应停止并清掉自有进程，避免引用被覆盖后留下孤儿进程。
  expect(stops).toBe(1)
  expect(starts).toBe(1)

  await instance.dispose()
  expect(userBrowser.closeCount()).toBe(1)
  expect(ownedBrowser.closeCount()).toBe(0)
  expect(stops).toBe(1)
})
