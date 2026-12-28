/// <reference lib="dom" />
export * as BrowserRuntime from "./browser.js"

import type { Browser as CdpBrowser, BrowserContext, Page, chromium } from "playwright-core"
import { spawn } from "node:child_process"
import { existsSync, readFileSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { homedir, platform } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import type { Browser } from "./rpc.js"

export type Options = {
  readonly cdp?: string
  readonly profile?: string
  readonly headless?: boolean
}

type Playwright = { chromium: typeof chromium }

type Log = { level: "debug" | "log" | "info" | "warning" | "error"; text: string }

/** 本工具自己启动的 Chrome 进程；与 CDP 连接分开记录，连接断开后仍能终止进程。 */
type OwnedProcess = {
  readonly pid: number
  readonly port: number
  readonly stop: () => Promise<void>
}

/** 浏览器运行时依赖的进程与端口探测能力；默认实现访问真实系统，测试可注入替身。 */
type RuntimeDeps = {
  readonly probePorts: (profile: string) => Promise<number[]>
  readonly runningBrowsers: () => Promise<string[]>
  readonly chromePath: () => string | undefined
  readonly startChrome: (
    chrome: string,
    profile: string,
    headless: boolean,
  ) => Promise<{ port: number; owned: OwnedProcess }>
}

type State = {
  readonly profile: string
  readonly options: Options
  readonly deps: RuntimeDeps
  disposed?: boolean
  launching?: Promise<{ context: BrowserContext; channel: string }>
  browser?: CdpBrowser
  /** 仅当本工具自己启动了 Chrome 时存在；只有它可以在释放时被终止。 */
  owned?: OwnedProcess
  context?: BrowserContext
  channel: string
  tabs: Map<Page, number>
  next: number
  logs: WeakMap<Page, Log[]>
  error?: string
  /** Set when this tool had to start Chrome because no other browser was available. */
  note?: string
}

/**
 * Playwright resolves its own driver files relative to its package directory, so the driver cannot be inlined into a
 * bundle. A packaged app ships it under `VULKARA_BUILTIN_ASSETS`, a plugin bundle keeps it beside its entry under
 * `assets/playwright-core`, and a worktree run resolves the dependency.
 */
function load(): Playwright {
  const require = createRequire(import.meta.url)
  const asset = fileURLToPath(new URL("../assets/playwright-core/index.js", import.meta.url))
  const resources = process.env.VULKARA_BUILTIN_ASSETS
  const bundled = resources === undefined ? undefined : join(resources, "webright", "playwright-core", "index.js")
  return require(
    existsSync(asset) ? asset : bundled !== undefined && existsSync(bundled) ? bundled : require.resolve("playwright-core"),
  ) as Playwright
}

function profilePath(options: Options) {
  const configured = options.profile
  if (typeof configured === "string" && configured.length > 0) {
    return configured.startsWith("~") ? join(homedir(), configured.slice(1)) : configured
  }
  // A separate directory from the old Playwright profile: a profile written by Playwright's bundled Chromium makes
  // the installed Chrome refuse to start while it migrates the data.
  return join(homedir(), ".vulkara", "webright", "chrome-profile")
}

/**
 * Webright drives the installed Chrome through the DevTools protocol and never falls back to a downloaded browser.
 * Playwright's bundled Chromium is branded "Chrome for Testing", which is not what the user asked us to automate.
 */
function chromePath() {
  const candidates =
    platform() === "darwin"
      ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
      : platform() === "win32"
        ? [
            join(process.env.PROGRAMFILES ?? "C:\\Program Files", "Google", "Chrome", "Application", "chrome.exe"),
            join(process.env["PROGRAMFILES(X86)"] ?? "C:\\Program Files (x86)", "Google", "Chrome", "Application", "chrome.exe"),
          ]
        : ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/opt/google/chrome/chrome"]
  return candidates.find((path) => existsSync(path))
}

async function launch(state: State) {
  if (state.disposed) throw new Error("Webright runtime is disposed")
  if (state.context) return { context: state.context, channel: state.channel }
  if (state.launching) return state.launching
  state.launching = start(state).finally(() => {
    state.launching = undefined
  })
  return state.launching
}

async function start(state: State) {
  const { chromium } = load()
  const configured = typeof state.options.cdp === "string" && state.options.cdp.length > 0 ? state.options.cdp : undefined
  if (configured) {
    // An endpoint the user already opened is theirs: attach to it, but never stop it on dispose.
    const browser = await chromium.connectOverCDP(configured)
    return await adopt(state, browser, configured, undefined)
  }
  const existing = await connectExisting(state, chromium)
  if (existing) return existing
  // Attaching to a browser the user already has open is always preferred. Only when nothing at all is running may
  // this tool start its own Chrome: a second Chrome window appearing behind the user's back is not acceptable.
  // A process this tool started but could no longer drive is stale: clean it up before judging what is running.
  await releaseOwned(state)
  const running = await state.deps.runningBrowsers()
  if (running.length > 0) throw blocked(running)
  const chrome = state.deps.chromePath()
  if (!chrome)
    throw new Error(
      "Webright only drives the installed Google Chrome over CDP; Playwright's bundled Chromium is not used. " +
        "Install Google Chrome, or set `cdp` to the endpoint of a Chrome started with --remote-debugging-port.",
    )
  const { port, owned } = await state.deps.startChrome(chrome, state.profile, state.options.headless === true)
  try {
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
    state.note = `No browser was running on this machine, so an isolated Chrome was started (profile ${state.profile}, debugging port ${port}).`
    return await adopt(state, browser, `chrome-cdp:${port}`, owned)
  } catch (error) {
    await owned.stop()
    throw new Error(
      `Chrome started but refused the CDP connection on port ${port}: ${error instanceof Error ? error.message : String(error)}. ` +
        `Close any Chrome already using ${state.profile} and try again.`,
    )
  }
}

/**
 * Candidate ports only: a debugging port can be any number, so the range is wide (9000-12000, covering the
 * conventional 9222/9225/9333) and the protocol probe, not the port number, decides whether it is a browser.
 * A closed local port rejects at once, so the width costs little.
 */
const CDP_PORT_CANDIDATES = Array.from({ length: 3_001 }, (_, index) => 9_000 + index)

const PROBE_TIMEOUT_MS = 800

/**
 * Attach to an already running browser that exposes a debugging port, including the one this tool started in an
 * earlier session (its port is recorded in the profile). Returns undefined when no reachable endpoint exists.
 */
async function probeConfiguredPorts(profile: string) {
  const own = readDevToolsPort(join(profile, "DevToolsActivePort"))
  const ports = [...new Set([...CDP_PORT_CANDIDATES, ...(own === undefined ? [] : [own])])]
  return probeAll(ports)
}

async function releaseOwned(state: State) {
  const owned = state.owned
  if (!owned) return
  state.owned = undefined
  await owned.stop()
}

async function connectExisting(state: State, chromium: Playwright["chromium"]) {
  for (const port of await state.deps.probePorts(state.profile)) {
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => undefined)
    if (!browser) continue
    // A browser with no window has no context to drive; leave it alone instead of failing the whole call.
    if (browser.contexts().length === 0) {
      await browser.close().catch(() => {})
      if (state.owned?.port === port) await releaseOwned(state)
      continue
    }
    const owned = state.owned?.port === port ? state.owned : undefined
    // 接入用户已有的浏览器前，先停止并清掉本工具遗留的自有进程，避免引用被覆盖后变成孤儿进程。
    if (!owned && state.owned) await releaseOwned(state)
    return await adopt(state, browser, `chrome-cdp:${port}`, owned)
  }
  return undefined
}

async function probe(port: number) {
  const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
    signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
  }).catch(() => undefined)
  if (!response?.ok) return false
  const body: unknown = await response.json().catch(() => undefined)
  if (typeof body !== "object" || body === null) return false
  const fields = body as Record<string, unknown>
  // A browser's CDP endpoint answers /json/version with this shape; an unrelated service on the same port does not.
  // The desktop client is Electron and publishes CDP too, so its User-Agent keeps it out even though it answers the
  // same protocol and reports a Chrome version.
  // PMT ISSUE [261228]: 只复用用户可见的窗口，headless 实例没有界面，不能接管。
  return isVisibleBrowser(fields)
}

/** 能在界面上看到窗口的浏览器：Electron 内嵌 CDP 与 headless 实例都不算。 */
export function isVisibleBrowser(fields: Record<string, unknown>) {
  const userAgent = String(fields["User-Agent"])
  return (
    typeof fields.webSocketDebuggerUrl === "string" &&
    fields.webSocketDebuggerUrl.startsWith("ws://") &&
    String(fields["Protocol-Version"] ?? "").length > 0 &&
    !userAgent.includes("Electron/") &&
    // PMT ISSUE [261228]: 预览/测试留下的 headless Chrome 同样响应 CDP，但没有可见窗口，复用后用户找不到浏览器。
    !/HeadlessChrome/i.test(userAgent)
  )
}

/**
 * Probe candidates in bounded chunks. A range this wide would otherwise open thousands of sockets at once, and a
 * browser started anywhere inside it is reused instead of being reported as not listening on a debugging port.
 */
const PROBE_CONCURRENCY = 256
async function probeAll(ports: number[]) {
  const reachable: number[] = []
  for (let start = 0; start < ports.length; start += PROBE_CONCURRENCY) {
    const results = await Promise.all(
      ports.slice(start, start + PROBE_CONCURRENCY).map(async (port) => ((await probe(port)) ? port : undefined)),
    )
    reachable.push(...results.filter((port): port is number => port !== undefined))
  }
  return reachable
}

/** Process names of the browsers we look for before deciding that no browser is running at all. */
const BROWSER_PROCESSES: Record<string, string[]> = {
  darwin: [
    "Google Chrome",
    "Google Chrome Canary",
    "Chromium",
    "Microsoft Edge",
    "Brave Browser",
    "Brave Browser Beta",
    "Arc",
    "Safari",
    "firefox",
    "Firefox",
    "Opera",
    "Vivaldi",
  ],
  win32: ["chrome.exe", "msedge.exe", "brave.exe", "chromium.exe", "firefox.exe", "opera.exe", "vivaldi.exe"],
  linux: [
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
    "microsoft-edge",
    "brave-browser",
    "firefox",
    "opera",
  ],
}

/** Browsers the user already has open, by process name. Empty means the desktop has no browser at all. */
export async function runningBrowsers() {
  const key = platform() === "darwin" ? "darwin" : platform() === "win32" ? "win32" : "linux"
  const names = BROWSER_PROCESSES[key] ?? []
  if (key === "win32") {
    // PMT ISSUE [261228]: tasklist 只有进程名，分不出 headless 实例；读命令行过滤没有可见窗口的进程。
    const output = await run("powershell", [
      "-NoProfile",
      "-Command",
      "Get-CimInstance Win32_Process | ForEach-Object { $_.Name + [char]9 + $_.CommandLine }",
    ])
    if (output === undefined) {
      // PMT ISSUE [261228]: PowerShell 不可用时保守退回 tasklist，宁可认为浏览器在运行，也不在用户背后另起窗口。
      const fallback = await run("tasklist", ["/NH"])
      return names.filter((name) => fallback?.toLowerCase().includes(name.toLowerCase()) === true)
    }
    const found = new Set<string>()
    for (const line of output.split(/\r?\n/u)) {
      const [name, command = ""] = line.split("\t")
      const processName = name?.toLowerCase()
      if (processName === undefined || !names.includes(processName) || headless(command)) continue
      found.add(processName)
    }
    return [...found]
  }
  const found = await Promise.all(
    names.map(async (name) => {
      const pids = await run("pgrep", ["-x", name])
      if (pids === undefined) return undefined
      // PMT ISSUE [261228]: 无头预览/测试进程与用户浏览器同名，必须看命令行，不能仅凭 pgrep 命中就视为用户已开的窗口。
      const visible = await Promise.all(
        pids
          .trim()
          .split(/\s+/u)
          .filter((pid) => pid.length > 0)
          .map(async (pid) => {
            const command = await run("ps", ["-ww", "-p", pid, "-o", "command="])
            return command !== undefined && !headless(command)
          }),
      )
      return visible.some(Boolean) ? name : undefined
    }),
  )
  return found.filter((name): name is string => name !== undefined)
}

/** 命令行里声明了无头模式的浏览器没有用户可见窗口，不算用户已经打开的浏览器。 */
function headless(command: string) {
  return /(?:^|\s)(?:--headless(?:=|\s|$)|-headless(?:\s|$))/u.test(command)
}

/** 进程探测命令的等待上限，防止卡住的 pgrep/tasklist 拖住启动流程。 */
const RUN_TIMEOUT_MS = 10_000

function run(command: string, args: string[]) {
  return new Promise<string | undefined>((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (value: string | undefined) => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      resolve(value)
    }
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "ignore"], windowsHide: true })
    let output = ""
    child.stdout?.on("data", (chunk) => (output += chunk))
    child.on("error", () => finish(undefined))
    child.on("close", (code) => finish(code === 0 ? output : undefined))
    timer = setTimeout(() => {
      try {
        child.kill("SIGKILL")
      } catch {
        // 进程可能已退出。
      }
      finish(undefined)
    }, RUN_TIMEOUT_MS)
  })
}

/**
 * Never start a second browser behind the user's back, and never kill the one they already own. A browser without a
 * debugging port cannot be driven over CDP, so the only honest answer is an error that says how to fix it.
 */
function blocked(running: string[]) {
  return new Error(
    `Detected ${running.join(", ")}, but it is not listening on a CDP debugging port, so it cannot be taken over. ` +
      "webright will not start another Chrome instance and will not close your browser. " +
      "Restart Chrome with a separate user data directory and --remote-debugging-port=9222 (for example " +
      `open -na "Google Chrome" --args --user-data-dir=/tmp/webright-cdp --remote-debugging-port=9222), ` +
      "or configure that endpoint as the `cdp` option and retry.",
  )
}

async function adopt(state: State, browser: CdpBrowser, channel: string, owned?: OwnedProcess) {
  const context = browser.contexts()[0]
  if (!context) {
    // 采用失败也必须断开已建立的 CDP 连接，不能留下悬挂的 Playwright 连接。
    await browser.close().catch(() => {})
    throw new Error(
      "The CDP browser has no default context. Start Chrome normally with --remote-debugging-port and make sure it has at least one window.",
    )
  }
  state.browser = browser
  state.owned = owned
  state.context = context
  state.channel = channel
  context.on("page", (page) => attach(state, page))
  context.pages().forEach((page) => attach(state, page))
  browser.on("disconnected", () => {
    if (state.browser !== browser) return
    state.context = undefined
    state.browser = undefined
    state.tabs.clear()
    // 不清理 state.owned：连接断开不等于自有进程已经退出，释放时仍须终止它。
  })
  return { context, channel }
}

/** SIGTERM 之后等待 Chrome 自行退出的宽限期，超时升级为 SIGKILL。 */
const KILL_GRACE_MS = 3_000

function signalProcess(pid: number | undefined, signal: NodeJS.Signals) {
  if (pid === undefined) return
  try {
    // POSIX 上 Chrome 以独立进程组启动，终止整个进程组以一并结束它派生的子进程。
    process.kill(platform() === "win32" ? pid : -pid, signal)
    return
  } catch {
    // 进程组可能已消失或平台不支持；退回到只终止主进程。
  }
  try {
    process.kill(pid, signal)
  } catch {
    // 进程已经退出。
  }
}

/** 终止自有 Chrome：先 SIGTERM，宽限期后仍存活则 SIGKILL，并等待 exit 事件。 */
function stopChild(child: ReturnType<typeof spawn>) {
  return new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve()
      return
    }
    let grace: ReturnType<typeof setTimeout> | undefined
    let hard: ReturnType<typeof setTimeout> | undefined
    const finish = () => {
      clearTimeout(grace)
      clearTimeout(hard)
      resolve()
    }
    child.once("exit", finish)
    signalProcess(child.pid, "SIGTERM")
    grace = setTimeout(() => {
      signalProcess(child.pid, "SIGKILL")
      // SIGKILL 之后仍不触发 exit 的极端情况也不能让清理永久挂起。
      hard = setTimeout(finish, 2_000)
    }, KILL_GRACE_MS)
  })
}

const START_TIMEOUT_MS = 15_000

/**
 * Start the installed Chrome with an ephemeral debugging port and read the port it picked. The port cannot be fixed
 * in advance because the user's other apps may already hold it, and Chrome itself may already be serving CDP.
 */
async function startChrome(chrome: string, profile: string, headless: boolean) {
  const portFile = join(profile, "DevToolsActivePort")
  rmSync(portFile, { force: true })
  const child = spawn(
    chrome,
    [
      `--user-data-dir=${profile}`,
      "--remote-debugging-port=0",
      "--no-first-run",
      "--no-default-browser-check",
      // 窗口被别的应用挡住时，Chrome 会停掉重绘并把渲染进程降级，页面里的 MutationObserver、
      // 定时器和同步计算都会拖到十几倍长的时间。自动化的页面本来就不该由可见性决定快慢。
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--disable-background-timer-throttling",
      ...(headless ? ["--headless=new"] : []),
    ],
    { detached: true, stdio: "ignore" },
  )
  // 监听 spawn/error：启动失败（权限不足、路径不可执行等）必须立即报错，不能留下未处理的 error 事件。
  await new Promise<void>((resolve, reject) => {
    const onSpawn = () => {
      child.off("error", onError)
      child.unref()
      resolve()
    }
    const onError = (error: Error) => {
      child.off("spawn", onSpawn)
      reject(error)
    }
    child.once("spawn", onSpawn)
    child.once("error", onError)
  })
  const pid = child.pid
  if (pid === undefined) throw new Error("Chrome was started without a process id")
  const deadline = Date.now() + START_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      const code = child.exitCode
      throw new Error(
        `Chrome exited before exposing a DevTools port${code === null ? "" : ` (exit code ${code})`}. ` +
          `If Chrome is already running with ${profile}, close it so Webright can start it with --remote-debugging-port.`,
      )
    }
    const port = readDevToolsPort(portFile)
    if (port !== undefined) return { port, owned: { pid, port, stop: () => stopChild(child) } }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  await stopChild(child)
  throw new Error(
    `Chrome did not expose a DevTools port within ${START_TIMEOUT_MS / 1_000}s. ` +
      `If Chrome is already running with ${profile}, close it so Webright can start it with --remote-debugging-port.`,
  )
}

function readDevToolsPort(file: string) {
  try {
    const line = readFileSync(file, "utf8").split("\n")[0]?.trim()
    const port = Number(line)
    return Number.isInteger(port) && port > 0 ? port : undefined
  } catch {
    return undefined
  }
}


function attach(state: State, page: Page) {
  if (state.tabs.has(page)) return
  state.tabs.set(page, state.next++)
  // Record surfaces and canvas text before the page's own scripts run, and re-run now for a page that was already
  // loading. Text is painted by fillText/strokeText, so an init script is the only way to keep it: hooking after the
  // fact only sees later frames.
  void page.addInitScript(surfaceRecorder).catch(() => {})
  void page.addInitScript(canvasTextRecorder).catch(() => {})
  void page.addInitScript(socketRecorder).catch(() => {})
  void page.evaluate(surfaceRecorder).catch(() => {})
  void page.evaluate(canvasTextRecorder).catch(() => {})
  void page.evaluate(socketRecorder).catch(() => {})
  const logs: Log[] = []
  state.logs.set(page, logs)
  page.on("console", (message) => {
    const type = message.type()
    const level: Log["level"] =
      type === "debug" ? "debug" : type === "info" ? "info" : type === "warning" ? "warning" : type === "error" ? "error" : "log"
    logs.push({ level, text: message.text().slice(0, 4_000) })
    if (logs.length > 200) logs.shift()
  })
  page.on("close", () => state.tabs.delete(page))
}

function tabID(state: State, page: Page) {
  const id = state.tabs.get(page)
  if (id !== undefined) return id
  attach(state, page)
  return state.tabs.get(page)!
}

async function page(state: State, id: number) {
  const { context } = await launch(state)
  for (const item of context.pages()) {
    attach(state, item)
    if (state.tabs.get(item) === id) return item
  }
  throw new Error(`No browser tab has id ${id}. Discard it and read webright.tabs.list; tab ids can change after a close.`)
}

async function tab(state: State, item: Page): Promise<Browser.Tab> {
  return {
    id: tabID(state, item),
    url: item.url(),
    title: await item.title().catch(() => ""),
    active: await item.evaluate(() => document.visibilityState === "visible").catch(() => false),
  }
}

/** about:blank and Chrome's startup new-tab page carry no content, so they are never real targets. */
function isBlankUrl(url: string) {
  const value = url.trim().toLowerCase()
  return (
    value === "about:blank" ||
    value.startsWith("about:blank#") ||
    value === "chrome://newtab/" ||
    value === "chrome://new-tab-page/"
  )
}

function untrusted(action: string, error: unknown) {
  const message = error instanceof Error ? error.message : String(error)
  return new Error(`${action} failed: ${message}`)
}

type Box = { x: number; y: number; width: number; height: number }

type Recorded = {
  key: string
  tag: string
  element: Element
  born: Box
  seen: Box
  updates: number
}

/**
 * Runs in every document before the page's own scripts. Canvas UIs draw after layout, and a repaint can replace the
 * DOM around the canvas, so the only reliable moment to record where a surface sits — and where it sat when it was
 * created — is the frame it first appears. The recorder keeps that first-seen box alongside the live one.
 */
function surfaceRecorder() {
  const store = ((window as unknown as { __webright?: { surfaces: Recorded[]; installed?: boolean } }).__webright ??= {
    surfaces: [],
  })
  const box = (element: Element): Box => {
    const rect = element.getBoundingClientRect()
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
  }
  const keyOf = (element: Element) => {
    const parts: string[] = []
    let current: Element | null = element
    while (current && current !== document.documentElement) {
      const parent: Element | null = current.parentElement
      const index = parent ? Array.from(parent.children).indexOf(current) + 1 : 1
      parts.unshift(`${current.tagName.toLowerCase()}:nth-child(${index})`)
      current = parent
    }
    return parts.join(">")
  }
  const record = (element: Element) => {
    const seen = box(element)
    const existing = store.surfaces.find((entry) => entry.element === element)
    if (existing) {
      existing.seen = seen
      existing.updates += 1
      return
    }
    store.surfaces.push({
      key: keyOf(element),
      tag: element.tagName.toLowerCase(),
      element,
      born: seen,
      seen,
      updates: 0,
    })
  }
  const scan = () =>
    document
      .querySelectorAll("canvas,svg,video,iframe,object,embed,[data-webright-surface]")
      .forEach(record)
  if (store.installed) {
    scan()
    return
  }
  store.installed = true
  let scheduled = false
  const schedule = () => {
    if (scheduled) return
    scheduled = true
    requestAnimationFrame(() => {
      scheduled = false
      scan()
    })
  }
  const start = () => {
    scan()
    new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true })
  }
  if (document.documentElement) start()
  else document.addEventListener("DOMContentLoaded", start, { once: true })
  addEventListener("scroll", scan, { passive: true })
  addEventListener("resize", scan)
}

/**
 * Runs in every document before the page's own scripts. Canvas has no text of its own: a character exists only in the
 * fillText/strokeText call that painted it, so the only moment it can be kept is before the page draws it. Records live
 * in a per-canvas ring buffer, split into segments by clearRect and backing-store resizes. The same script keeps a
 * reference to an xterm.js terminal, whose buffer API is a far more accurate read than the pixel stream.
 *
 * Everything is wrapped in try/catch and guarded by flags: a page that breaks one hook must still load, and injecting
 * twice must not hook twice.
 */
export function canvasTextRecorder() {
  try {
    const w = window as any
    const store = (w.__webright ??= {})
    const limit = 5_000
    const all: Record<string, any> = (store.canvas ??= {})
    const owners: WeakMap<HTMLCanvasElement, string> = (store.canvasKeys ??= new WeakMap())
    const hooked: WeakSet<object> = (store.canvasContexts ??= new WeakSet())
    let seq: number = (store.canvasSeq ??= 0)

    const pathOf = (element: Element) => {
      const parts: string[] = []
      let current: Element | null = element
      while (current && current !== document.documentElement) {
        const parent: Element | null = current.parentElement
        const index = parent ? Array.from(parent.children).indexOf(current) + 1 : 1
        parts.unshift(`${current.tagName.toLowerCase()}:nth-child(${index})`)
        current = parent
      }
      return parts.join(">")
    }

    // The key is the same structural path readSurfaces reports, so a key from `surfaces` selects the same canvas here.
    const keyFor = (canvas: HTMLCanvasElement) => {
      const known = owners.get(canvas)
      if (known && all[known]) return known
      let key = pathOf(canvas) || `canvas#${(seq += 1)}`
      if (all[key] && all[key].canvas !== canvas) key = `${key}#${(seq += 1)}`
      all[key] = { key, canvas, records: [], epoch: 0, clears: 0, truncated: false }
      owners.set(canvas, key)
      store.canvasSeq = seq
      return key
    }

    const segment = (canvas: HTMLCanvasElement) => {
      const key = owners.get(canvas)
      const entry = key ? all[key] : undefined
      if (!entry) return
      entry.epoch += 1
      entry.clears += 1
      entry.records.length = 0
      entry.truncated = false
    }

    const isTerminal = (value: any) => {
      try {
        return (
          !!value &&
          typeof value === "object" &&
          value.buffer &&
          value.buffer.active &&
          typeof value.buffer.active.getLine === "function"
        )
      } catch {
        return false
      }
    }

    const hookContext = (canvas: HTMLCanvasElement, context: any) => {
      if (hooked.has(context)) return
      hooked.add(context)
      const key = keyFor(canvas)
      const entry = () => (all[key] && all[key].canvas === canvas ? all[key] : undefined)
      const push = (record: { text: string; x: number; y: number; font: string; fillStyle: string }) => {
        const current = entry()
        if (!current) return
        current.records.push({ ...record, epoch: current.epoch, t: Date.now() })
        if (current.records.length > limit) {
          current.records.splice(0, current.records.length - limit)
          current.truncated = true
        }
      }
      try {
        const fillText = context.fillText
        if (typeof fillText === "function")
          context.fillText = function (text: unknown, x: number, y: number, ...rest: unknown[]) {
            try {
              push({
                text: String(text),
                x: Number(x) || 0,
                y: Number(y) || 0,
                font: String(context.font ?? ""),
                fillStyle: String(context.fillStyle ?? ""),
              })
            } catch {}
            return fillText.call(this, text, x, y, ...rest)
          }
        const strokeText = context.strokeText
        if (typeof strokeText === "function")
          context.strokeText = function (text: unknown, x: number, y: number, ...rest: unknown[]) {
            try {
              push({
                text: String(text),
                x: Number(x) || 0,
                y: Number(y) || 0,
                font: String(context.font ?? ""),
                fillStyle: String(context.strokeStyle ?? ""),
              })
            } catch {}
            return strokeText.call(this, text, x, y, ...rest)
          }
        // measureText paints nothing, so it is wrapped only to keep the context's public shape intact.
        const measureText = context.measureText
        if (typeof measureText === "function")
          context.measureText = function (text: unknown, ...rest: unknown[]) {
            return measureText.call(this, text, ...rest)
          }
        const clearRect = context.clearRect
        if (typeof clearRect === "function")
          context.clearRect = function (x: number, y: number, width: number, height: number) {
            try {
              if (x <= 0 && y <= 0 && width >= canvas.width && height >= canvas.height) segment(canvas)
            } catch {}
            return clearRect.call(this, x, y, width, height)
          }
      } catch {
        // A hostile or exotic context keeps working; it just is not recorded.
      }
    }

    const hookTerminal = () => {
      const Terminal = w.Terminal
      if (typeof Terminal !== "function") return
      const proto = Terminal.prototype
      if (!proto || proto.__webrightHooked) return
      try {
        Object.defineProperty(proto, "__webrightHooked", { value: true, configurable: true })
      } catch {
        return
      }
      // xterm's module does not expose created instances anywhere, so every public entry point captures `this`.
      for (const name of ["open", "write", "input", "reset", "focus"]) {
        const original = proto[name]
        if (typeof original !== "function" || original.__webrightWrapped) continue
        const wrapped: any = function (this: any, ...args: unknown[]) {
          try {
            if (isTerminal(this)) store.xterm = this
          } catch {}
          return original.apply(this, args)
        }
        try {
          wrapped.__webrightWrapped = true
          proto[name] = wrapped
        } catch {}
      }
    }

    const scan = () => {
      try {
        if (isTerminal(store.xterm)) return
        store.xterm = undefined
        for (const name of ["__xterm__", "xterm", "term", "terminal"]) {
          try {
            const value = w[name]
            if (isTerminal(value)) {
              store.xterm = value
              return
            }
          } catch {}
        }
        // One shallow pass over globals catches a terminal a host app parked under its own name.
        let seen = 0
        for (const name of Object.keys(w)) {
          if ((seen += 1) > 2_000) break
          let value: any
          try {
            value = w[name]
          } catch {
            continue
          }
          if (isTerminal(value)) {
            store.xterm = value
            return
          }
        }
      } catch {}
    }

    if (!store.canvasTextInstalled) {
      store.canvasTextInstalled = true
      try {
        const proto = HTMLCanvasElement.prototype as any
        const getContext = proto.getContext
        if (typeof getContext === "function" && !getContext.__webrightWrapped) {
          const wrapped = function (this: HTMLCanvasElement, ...args: any[]) {
            const context = getContext.apply(this, args)
            try {
              if (context && context.canvas instanceof HTMLCanvasElement) hookContext(this, context)
            } catch {}
            return context
          }
          wrapped.__webrightWrapped = true
          proto.getContext = wrapped
        }
      } catch {}
      // Setting canvas.width/height resets the backing store, so the recorded text belongs to an older frame.
      for (const prop of ["width", "height"]) {
        try {
          const descriptor = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, prop)
          if (!descriptor || typeof descriptor.set !== "function" || descriptor.configurable === false) continue
          const set = descriptor.set
          Object.defineProperty(HTMLCanvasElement.prototype, prop, {
            ...descriptor,
            set(this: HTMLCanvasElement, value: number) {
              set.call(this, value)
              try {
                segment(this)
              } catch {}
            },
          })
        } catch {}
      }
      // A UMD xterm assigns window.Terminal after this script; the accessor hooks it the moment it appears.
      try {
        let terminal = w.Terminal
        Object.defineProperty(w, "Terminal", {
          configurable: true,
          enumerable: true,
          get() {
            return terminal
          },
          set(next) {
            terminal = next
            try {
              hookTerminal()
            } catch {}
          },
        })
        hookTerminal()
      } catch {}
    }

    // attach() runs this recorder again on a page that is already loaded. Those canvases took their contexts
    // before the getContext hook existed, so the contexts were never wrapped and every later fillText is lost.
    // getContext returns the context a canvas already owns, so wrapping it here catches the live ones; a canvas
    // that already initialized WebGL returns null for "2d" and is left alone.
    const adopt = () => {
      for (const canvas of Array.from(document.querySelectorAll("canvas"))) {
        try {
          const context = canvas.getContext("2d")
          if (context) hookContext(canvas, context)
        } catch {}
      }
    }

    // Re-scan on each injection: a terminal created before this run is found now, one created later by a timer.
    const attempt = () => {
      try {
        hookTerminal()
        scan()
        adopt()
      } catch {}
    }
    attempt()
    for (const delay of [50, 250, 1_000, 2_500, 5_000, 10_000])
      setTimeout(() => {
        attempt()
      }, delay)
  } catch {
    // The recorder must never break page load.
  }
}

/**
 * Records raw WebSocket frames before the page opens its sockets. A page that paints a protocol's payload into a
 * canvas — a terminal, a remote desktop, a collaborative editor — keeps the original bytes in this traffic, so the
 * model can read them with `evaluate` instead of OCR-ing pixels. It deliberately parses nothing: which frames carry
 * text and how to decode them stays with the caller, which keeps this tool free of site-specific handling.
 */
function socketRecorder() {
  try {
    const w = window as any
    const store = (w.__webright ??= {})
    if (store.socketInstalled) return
    const Native = w.WebSocket
    if (typeof Native !== "function") return
    store.socketInstalled = true
    const sockets: any[] = (store.sockets ??= [])
    const MAX_FRAMES = 4_000
    const MAX_TEXT = 8_000
    const MAX_SOCKETS = 20
    let seq: number = (store.socketSeq ??= 0)
    const describe = (data: unknown) => {
      if (typeof data === "string") return data.length > MAX_TEXT ? data.slice(0, MAX_TEXT) : data
      if (data instanceof ArrayBuffer) return `[ArrayBuffer ${data.byteLength}]`
      if (ArrayBuffer.isView(data)) return `[${data.constructor.name} ${data.byteLength}]`
      if (typeof Blob !== "undefined" && data instanceof Blob) return `[Blob ${data.size}]`
      return `[${typeof data}]`
    }
    const push = (entry: any, dir: "in" | "out", data: unknown) => {
      entry.frames.push({ dir, t: Date.now(), data: describe(data) })
      if (entry.frames.length > MAX_FRAMES) entry.frames.splice(0, entry.frames.length - MAX_FRAMES)
    }
    const Wrapped = new Proxy(Native, {
      construct(target, args) {
        const socket = Reflect.construct(target, args) as any
        const entry = { id: (seq += 1), url: String(args[0] ?? ""), frames: [] as any[] }
        sockets.push(entry)
        if (sockets.length > MAX_SOCKETS) sockets.shift()
        store.socketSeq = seq
        try {
          socket.addEventListener("message", (event: any) => push(entry, "in", event.data))
        } catch {}
        try {
          const send = socket.send
          socket.send = function (this: any, data: unknown) {
            try {
              push(entry, "out", data)
            } catch {}
            return send.call(this, data)
          }
        } catch {}
        return socket
      },
    })
    Object.defineProperty(Wrapped, "__webrightWrapped", { value: true })
    w.WebSocket = Wrapped
  } catch {
    // The recorder must never break page load.
  }
}

/** Read the canvas characters of this tab, preferring the xterm buffer over the pixel stream. */
export function readCanvasText(item: Page, input: { canvasKey?: string; mode: "auto" | "xterm" | "canvas"; maxLines: number }) {
  return item.evaluate(({ canvasKey, mode, maxLines }) => {
    const w = window as any
    const store = w.__webright ?? {}
    const none = { mode: "none" as const, lines: [] as string[], text: "", truncated: false }
    const isTerminal = (value: any) => {
      try {
        return (
          !!value &&
          typeof value === "object" &&
          value.buffer &&
          value.buffer.active &&
          typeof value.buffer.active.getLine === "function"
        )
      } catch {
        return false
      }
    }
    const find = () => {
      if (isTerminal(store.xterm)) return store.xterm
      for (const name of ["__xterm__", "xterm", "term", "terminal"]) {
        try {
          const value = w[name]
          if (isTerminal(value)) return value
        } catch {}
      }
      let seen = 0
      for (const name of Object.keys(w)) {
        if ((seen += 1) > 2_000) break
        let value: any
        try {
          value = w[name]
        } catch {
          continue
        }
        if (isTerminal(value)) return value
      }
      return undefined
    }
    const fromXterm = (terminal: any) => {
      const buffer = terminal.buffer.active
      const length: number = buffer.length
      const total = Math.max(0, Math.min(length, maxLines))
      const start = Math.max(0, length - total)
      const lines: string[] = []
      for (let index = start; index < length; index += 1) {
        const line = buffer.getLine(index)
        lines.push((line ? line.translateToString(true) : "").slice(0, 4_000))
      }
      while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop()
      return {
        mode: "xterm" as const,
        ...(canvasKey === undefined ? {} : { canvasKey }),
        lines,
        text: lines.join("\n"),
        cursor: {
          x: Number(buffer.cursorX) || 0,
          y: Number(buffer.cursorY) || 0,
          cols: Number(terminal.cols) || 0,
          rows: Number(terminal.rows) || 0,
        },
        viewportY: Number(buffer.viewportY) || 0,
        truncated: length > total || start > 0,
      }
    }
    const fontSize = (font: string) => {
      const match = /([0-9]+(?:\.[0-9]+)?)px/u.exec(font ?? "")
      return match ? Number(match[1]) : 12
    }
    const fromCanvas = (entry: any) => {
      const records: any[] = entry.records.filter((record: any) => record.epoch === entry.epoch)
      // One row per baseline, joined left to right; a gap wider than a character becomes a space.
      type Row = { y: number; size: number; items: Array<{ x: number; text: string; size: number }> }
      const rows: Row[] = []
      for (const record of records) {
        const size = fontSize(record.font)
        const row = rows.find((item) => Math.abs(item.y - record.y) <= Math.max(2, Math.min(size, item.size) * 0.5))
        const bucket: Row = row ?? { y: record.y, size, items: [] }
        if (!row) rows.push(bucket)
        bucket.items.push({ x: Number(record.x) || 0, text: String(record.text), size })
      }
      rows.sort((a, b) => a.y - b.y)
      const lines = rows.map((row) => {
        row.items.sort((a, b) => a.x - b.x)
        let text = ""
        let end: number | undefined
        for (const item of row.items) {
          if (end !== undefined && item.x - end > item.size * 0.4) text += " "
          text += item.text
          end = item.x + item.text.length * item.size * 0.6
        }
        return text.slice(0, 4_000)
      })
      while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop()
      const shown = maxLines > 0 ? lines.slice(Math.max(0, lines.length - maxLines)) : lines
      return {
        mode: "canvas" as const,
        canvasKey: entry.key,
        lines: shown,
        text: shown.join("\n"),
        truncated: lines.length > shown.length || entry.truncated === true,
      }
    }
    const pick = () => {
      const all: Record<string, any> = store.canvas ?? {}
      // An explicit key that is not recorded returns none instead of silently reading another canvas.
      if (canvasKey !== undefined) return all[canvasKey]
      let best: any
      let bestScore = 0
      for (const entry of Object.values(all) as any[]) {
        const score = entry.records.filter((record: any) => record.epoch === entry.epoch).length
        if (score > bestScore) {
          best = entry
          bestScore = score
        }
      }
      return best
    }
    if (mode !== "canvas") {
      const terminal = find()
      if (terminal) {
        try {
          return fromXterm(terminal)
        } catch {}
      }
      if (mode === "xterm") return none
    }
    const entry = pick()
    if (!entry) return none
    return fromCanvas(entry)
  }, input)
}

/** Read the recorded surfaces, refreshing the live box and canvas backing-store scale. */
function readSurfaces(item: Page) {
  return item.evaluate(() => {
    const store = (window as unknown as { __webright?: { surfaces: Recorded[] } }).__webright
    const surfaces = (store?.surfaces ?? []).map((entry) => {
      const rect = entry.element.getBoundingClientRect()
      const connected = entry.element.isConnected
      const canvas = entry.element instanceof HTMLCanvasElement ? entry.element : undefined
      const centerX = rect.x + rect.width / 2
      const centerY = rect.y + rect.height / 2
      const inside =
        centerX >= 0 && centerY >= 0 && centerX <= window.innerWidth && centerY <= window.innerHeight
      // A surface that is not the topmost element at its own center is painted over, so a click there reaches
      // something else; report it instead of letting the agent guess.
      const covered = inside && document.elementFromPoint(centerX, centerY) !== entry.element
      return {
        tag: entry.tag,
        key: entry.key,
        name: (
          entry.element.getAttribute("aria-label") ??
          entry.element.getAttribute("title") ??
          entry.element.getAttribute("class") ??
          ""
        ).slice(0, 120),
        box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        born: entry.born,
        ...(canvas
          ? {
              backing: { width: canvas.width, height: canvas.height },
              scale: { x: canvas.width / (rect.width || 1), y: canvas.height / (rect.height || 1) },
            }
          : {}),
        inViewport: inside,
        updates: entry.updates,
        connected,
        covered,
      }
    })
    return {
      url: location.href,
      title: document.title,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      devicePixelRatio: window.devicePixelRatio,
      surfaces,
    }
  })
}

async function locator(state: State, id: number, ref: string) {
  const item = await page(state, id)
  const found = item.locator(`[data-ocref="${ref}"]`)
  if ((await found.count()) === 0)
    throw new Error(
      `Element ref ${ref} is not on the page. Refs expire on navigation and on the next snapshot; call webright.snapshot again and use a current ref.`,
    )
  return { item, found }
}

const defaultDeps: RuntimeDeps = {
  probePorts: probeConfiguredPorts,
  runningBrowsers: runningBrowsers,
  chromePath,
  startChrome,
}

export function create(options: Options, overrides: Partial<RuntimeDeps> = {}) {
  const state: State = {
    profile: profilePath(options),
    options,
    deps: { ...defaultDeps, ...overrides },
    channel: "",
    tabs: new Map(),
    next: 1,
    logs: new WeakMap(),
  }

  /** Every page operation starts by resolving the tab, so a closed or replaced browser reports clearly. */
  async function withPage<T>(id: number, action: string, run: (item: Page) => Promise<T>) {
    try {
      return await run(await page(state, id))
    } catch (error) {
      throw untrusted(action, error)
    }
  }

  return {
    async status(): Promise<{
      ready: boolean
      browser: string
      version: string
      profile: string
      tabs: number
      error?: string
      note?: string
    }> {
      try {
        const { context, channel } = await launch(state)
        state.error = undefined
        return {
          ready: true,
          browser: channel,
          version: context.browser()?.version() ?? "",
          profile: state.profile,
          tabs: context.pages().length,
          ...(state.note === undefined ? {} : { note: state.note }),
        }
      } catch (error) {
        state.error = error instanceof Error ? error.message : String(error)
        return { ready: false, browser: "", version: "", profile: state.profile, tabs: 0, error: state.error }
      }
    },

    async tabs() {
      const { context } = await launch(state)
      return {
        tabs: await Promise.all(context.pages().map((item) => tab(state, item))),
        ...(state.note === undefined ? {} : { note: state.note }),
      }
    },

    async open(input: { url?: string; active?: boolean }) {
      try {
        const url = input.url?.trim()
        if (!url || isBlankUrl(url))
          throw new Error("tabs.open needs an http(s) URL; about:blank tabs are not allowed")
        const { context } = await launch(state)
        // Reuse the blank page Chrome opened on startup instead of stacking another blank tab on top of it.
        const item = context.pages().find((page) => isBlankUrl(page.url())) ?? (await context.newPage())
        attach(state, item)
        await item.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 })
        if (input.active !== false) await item.bringToFront()
        return tab(state, item)
      } catch (error) {
        throw untrusted("webright.tabs.open", error)
      }
    },

    async close(id: number) {
      return withPage(id, "webright.tabs.close", async (item) => {
        await item.close()
        state.tabs.delete(item)
        return { ok: true }
      })
    },

    async focus(id: number) {
      return withPage(id, "webright.tabs.focus", async (item) => {
        await item.bringToFront()
        return tab(state, item)
      })
    },

    async navigate(id: number, url: string) {
      return withPage(id, "webright.navigate", async (item) => {
        await item.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 })
        return tab(state, item)
      })
    },

    async back(id: number) {
      return withPage(id, "webright.back", async (item) => {
        await item.goBack({ waitUntil: "domcontentloaded", timeout: 30_000 })
        return tab(state, item)
      })
    },

    async forward(id: number) {
      return withPage(id, "webright.forward", async (item) => {
        await item.goForward({ waitUntil: "domcontentloaded", timeout: 30_000 })
        return tab(state, item)
      })
    },

    async reload(id: number) {
      return withPage(id, "webright.reload", async (item) => {
        await item.reload({ waitUntil: "domcontentloaded", timeout: 30_000 })
        return tab(state, item)
      })
    },

    async snapshot(id: number, maxNodes = 2_000, includeHidden = false) {
      return withPage(id, "webright.snapshot", async (item) => read(item, { maxNodes, includeHidden }))
    },

    async find(id: number, text: string) {
      return withPage(id, "webright.find", async (item) => {
        const result = await read(item, { maxNodes: 10_000, includeHidden: false })
        const needle = text.toLowerCase()
        const lines = result.content.split("\n").filter((line) => line.toLowerCase().includes(needle))
        const refs = lines.flatMap((line) => line.match(/\[(e[1-9][0-9]*)\]/u)?.[1] ?? []).length
        return {
          content: lines.length > 0 ? lines.join("\n") : `No line contains ${JSON.stringify(text)}.`,
          truncated: result.truncated,
          refs,
          url: result.url,
          title: result.title,
        }
      })
    },

    async surfaces(id: number) {
      return withPage(id, "webright.surfaces", async (item) => {
        // A page that loaded before this tool attached still needs the recorder; the store makes it idempotent.
        await item.evaluate(surfaceRecorder).catch(() => {})
        return readSurfaces(item)
      })
    },

    async canvasText(id: number, input: { canvasKey?: string; mode?: "auto" | "xterm" | "canvas"; maxLines?: number }) {
      return withPage(id, "webright.canvas_text", async (item) => {
        // Idempotent: re-running the recorder catches a terminal created before this call and keeps existing records.
        await item.evaluate(canvasTextRecorder).catch(() => {})
        return readCanvasText(item, {
          ...(input.canvasKey === undefined ? {} : { canvasKey: input.canvasKey }),
          mode: input.mode ?? "auto",
          maxLines: Math.max(1, Math.min(input.maxLines ?? 200, 5_000)),
        })
      })
    },

    async canvasInput(id: number, input: { canvasKey?: string; text: string; submit?: boolean }) {
      return withPage(id, "webright.canvas_input", async (item) => {
        await item.evaluate(canvasTextRecorder).catch(() => {})
        const submit = input.submit !== false
        const result = await item.evaluate(
          ({ text, submit }) => {
            const w = window as any
            const store = w.__webright ?? {}
            const isTerminal = (value: any) => {
              try {
                return (
                  !!value &&
                  typeof value === "object" &&
                  value.buffer &&
                  value.buffer.active &&
                  typeof value.buffer.active.getLine === "function"
                )
              } catch {
                return false
              }
            }
            const find = () => {
              if (isTerminal(store.xterm)) return store.xterm
              for (const name of ["__xterm__", "xterm", "term", "terminal"]) {
                try {
                  const value = w[name]
                  if (isTerminal(value)) return value
                } catch {}
              }
              let seen = 0
              for (const name of Object.keys(w)) {
                if ((seen += 1) > 2_000) break
                let value: any
                try {
                  value = w[name]
                } catch {
                  continue
                }
                if (isTerminal(value)) return value
              }
              return undefined
            }
            const terminal = find()
            if (!terminal) return { ok: false, via: "" }
            const data = submit ? `${text}\r` : text
            try {
              // input() is the public path that emits onData, exactly like typing.
              if (typeof terminal.input === "function") {
                terminal.input(data, true)
                return { ok: true, via: "input" }
              }
              const core = terminal._core && terminal._core.coreService
              if (typeof terminal.paste === "function") {
                if (text) terminal.paste(text)
                if (submit && core && typeof core.triggerDataEvent === "function") core.triggerDataEvent("\r", true)
                return { ok: true, via: submit ? "paste+enter" : "paste" }
              }
              if (core && typeof core.triggerDataEvent === "function") {
                core.triggerDataEvent(data, true)
                return { ok: true, via: "triggerDataEvent" }
              }
            } catch {
              return { ok: false, via: "" }
            }
            return { ok: false, via: "" }
          },
          { text: input.text, submit },
        )
        if (result.ok) return result
        // No terminal object: type with real key events so the focused control receives them.
        const box = input.canvasKey
          ? await item
              .evaluate(({ canvasKey }) => {
                const store = (window as any).__webright
                const canvas: HTMLCanvasElement | undefined = store?.canvas?.[canvasKey]?.canvas
                if (!canvas) return null
                const rect = canvas.getBoundingClientRect()
                return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
              }, { canvasKey: input.canvasKey })
              .catch(() => null)
          : null
        if (box) await item.mouse.click(box.x, box.y).catch(() => {})
        else await item.locator(".xterm").first().click({ timeout: 2_000 }).catch(() => {})
        await item.keyboard.type(input.text)
        if (submit) await item.keyboard.press("Enter")
        return { ok: true, via: "keyboard" }
      })
    },

    async clickAt(
      id: number,
      x: number,
      y: number,
      input: { button?: "left" | "right" | "middle"; count?: 1 | 2; modifiers?: ReadonlyArray<"Alt" | "Control" | "Meta" | "Shift"> },
    ) {
      return withPage(id, "webright.click_at", async (item) => {
        const modifiers = [...(input.modifiers ?? [])]
        for (const key of modifiers) await item.keyboard.down(key)
        try {
          await item.mouse.click(x, y, { button: input.button ?? "left", clickCount: input.count ?? 1 })
        } finally {
          for (const key of modifiers) await item.keyboard.up(key).catch(() => {})
        }
        return { ok: true }
      })
    },

    async drag(
      id: number,
      input: { fromX: number; fromY: number; toX: number; toY: number; steps?: number; button?: "left" | "right" | "middle" },
    ) {
      return withPage(id, "webright.drag", async (item) => {
        const button = input.button ?? "left"
        await item.mouse.move(input.fromX, input.fromY)
        await item.mouse.down({ button })
        try {
          await item.mouse.move(input.toX, input.toY, { steps: input.steps ?? 12 })
        } finally {
          await item.mouse.up({ button })
        }
        return { ok: true }
      })
    },

    async click(
      id: number,
      ref: string,
      input: { button?: "left" | "right" | "middle"; count?: 1 | 2; modifiers?: ReadonlyArray<"Alt" | "Control" | "Meta" | "Shift"> },
    ) {
      const { found } = await locator(state, id, ref)
      try {
        await found.click({
          button: input.button ?? "left",
          clickCount: input.count ?? 1,
          modifiers: [...(input.modifiers ?? [])],
        })
        return { ok: true }
      } catch (error) {
        throw untrusted("webright.click", error)
      }
    },

    async hover(id: number, ref: string) {
      const { found } = await locator(state, id, ref)
      try {
        await found.hover()
        return { ok: true }
      } catch (error) {
        throw untrusted("webright.hover", error)
      }
    },

    async fill(id: number, ref: string, text: string) {
      const { found } = await locator(state, id, ref)
      try {
        await found.fill(text)
        return { ok: true, value: await found.inputValue().catch(() => text) }
      } catch (error) {
        throw untrusted("webright.fill", error)
      }
    },

    async fillForm(
      id: number,
      fields: ReadonlyArray<
        | { type: "text"; ref: string; value: string }
        | { type: "select"; ref: string; values: readonly string[] }
        | { type: "check"; ref: string; checked: boolean }
      >,
    ) {
      for (const field of fields) {
        const { found } = await locator(state, id, field.ref)
        try {
          if (field.type === "text") await found.fill(field.value)
          else if (field.type === "select") await found.selectOption([...field.values])
          else await found.setChecked(field.checked)
        } catch (error) {
          throw untrusted(`webright.fill_form at ${field.ref}`, error)
        }
      }
      return { ok: true }
    },

    async select(id: number, ref: string, values: readonly string[]) {
      const { found } = await locator(state, id, ref)
      try {
        return { ok: true, values: await found.selectOption([...values]) }
      } catch (error) {
        throw untrusted("webright.select", error)
      }
    },

    async check(id: number, ref: string, checked: boolean) {
      const { found } = await locator(state, id, ref)
      try {
        await found.setChecked(checked)
        return { ok: true }
      } catch (error) {
        throw untrusted("webright.check", error)
      }
    },

    async press(id: number, key: string, ref?: string) {
      try {
        if (ref) {
          const { found } = await locator(state, id, ref)
          await found.press(key)
        } else await (await page(state, id)).keyboard.press(key)
        return { ok: true }
      } catch (error) {
        throw untrusted("webright.press", error)
      }
    },

    /**
     * 直接把一段文本插进当前焦点，不按键。
     * 富文本编辑器（Slate/wangEditor 这类）只吃这条路上的 input 事件，中文也没有按键名可用。
     */
    async insertText(id: number, text: string) {
      try {
        await (await page(state, id)).keyboard.insertText(text)
        return { ok: true }
      } catch (error) {
        throw untrusted("webright.insertText", error)
      }
    },

    async scroll(id: number, deltaY: number, ref?: string) {
      return withPage(id, "webright.scroll", async (item) => {
        if (ref) await item.locator(`[data-ocref="${ref}"]`).scrollIntoViewIfNeeded()
        await item.mouse.wheel(0, deltaY)
        return { ok: true, scrollY: await item.evaluate(() => window.scrollY) }
      })
    },

    async evaluate(id: number, script: string, ref?: string) {
      return withPage(id, "webright.evaluate", async (item) => {
        const value = await item.evaluate(
          ({ script, ref }) => {
            const target = ref ? document.querySelector(`[data-ocref="${ref}"]`) : document
            if (!target) throw new Error(`Element ref ${ref} is not on the page.`)
            // CSP can block Function construction; the error is reported instead of being hidden.
            return new Function("element", `return (${script})`)(target)
          },
          { script, ref },
        )
        return { value: value ?? null }
      })
    },

    async html(id: number, selector?: string) {
      return withPage(id, "webright.html", async (item) => {
        const html = selector
          ? await item.locator(selector).first().evaluate((element) => element.outerHTML)
          : await item.content()
        const limit = 100_000
        return {
          html: html.slice(0, limit),
          truncated: html.length > limit,
          url: item.url(),
          title: await item.title().catch(() => ""),
        }
      })
    },

    async screenshot(id: number, fullPage = false) {
      return withPage(id, "webright.screenshot", async (item) => {
        const bytes = await item.screenshot({ fullPage, type: "png" })
        return { dataUrl: `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`, mime: "image/png" }
      })
    },

    async wait(id: number, input: { text?: string; selector?: string; timeoutMs?: number }) {
      return withPage(id, "webright.wait", async (item) => {
        const timeout = input.timeoutMs ?? 30_000
        if (input.selector) await item.waitForSelector(input.selector, { timeout })
        else if (input.text)
          await item.waitForFunction(
            (needle) => (document.body?.innerText ?? "").toLowerCase().includes(needle),
            input.text.toLowerCase(),
            { timeout },
          )
        else throw new Error("webright.wait needs text or selector.")
        return { ok: true }
      })
    },

    async console(id: number) {
      return withPage(id, "webright.console", async (item) => ({ messages: state.logs.get(item) ?? [] }))
    },

    async dispose() {
      state.disposed = true
      // 等待进行中的启动结束，避免关闭后才挂上新的连接或进程。
      await state.launching?.catch(() => undefined)
      const browser = state.browser
      const owned = state.owned
      state.context = undefined
      state.browser = undefined
      state.owned = undefined
      state.tabs.clear()
      // CDP 连接与自有进程分开清理：连接断开后自有进程仍需终止；只有本工具启动的 Chrome 才会被停止，
      // 通过用户提供的 `cdp` 端点或已运行浏览器建立的连接只断开 Playwright 连接，不影响浏览器进程。
      if (browser) await browser.close().catch(() => {})
      if (owned) await owned.stop()
    },
  }
}

/** Read the page as a compact tree and stamp fresh refs, so actions can target stable data attributes. */
function read(item: Page, input: { maxNodes: number; includeHidden: boolean }) {
  return item.evaluate(({ maxNodes, includeHidden }) => {
    document.querySelectorAll("[data-ocref]").forEach((element) => element.removeAttribute("data-ocref"))
    const clean = (value: string | null | undefined) =>
      (value ?? "").replace(/\s+/g, " ").trim().slice(0, 160)
    const visible = (element: Element) => {
      if (includeHidden) return true
      const style = getComputedStyle(element)
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false
      const rect = element.getBoundingClientRect()
      return rect.width > 0 || rect.height > 0
    }
    const interactive =
      "a,button,input,select,textarea,summary,[role],[contenteditable],label,[onclick],[tabindex]"
    const nodes = Array.from(
      document.querySelectorAll(`${interactive},h1,h2,h3,h4,h5,h6,p,li,td,th,pre,code`),
    )
    const lines: string[] = []
    let refs = 0
    let truncated = false
    for (const element of nodes) {
      if (refs >= maxNodes) {
        truncated = true
        break
      }
      if (!visible(element)) continue
      const text = clean(element.textContent)
      if (element.matches(interactive)) {
        refs += 1
        const ref = `e${refs}`
        element.setAttribute("data-ocref", ref)
        const role = element.getAttribute("role") ?? element.tagName.toLowerCase()
        const name =
          clean(
            element.getAttribute("aria-label") ??
              element.getAttribute("alt") ??
              element.getAttribute("title") ??
              (element instanceof HTMLInputElement ? element.value || element.placeholder : ""),
          ) || text.slice(0, 80)
        const extra =
          element instanceof HTMLInputElement
            ? ` type=${element.type}${element.type === "checkbox" || element.type === "radio" ? ` checked=${element.checked}` : ""}`
            : element instanceof HTMLSelectElement
              ? ` options=${element.options.length}`
              : ""
        lines.push(`[${ref}] ${role} "${name}"${extra}`)
      } else if (text) lines.push(`${element.tagName.toLowerCase()}: ${text.slice(0, 200)}`)
    }
    // Painted surfaces have no DOM inside them. Name them here so a caller knows to read coordinates from
    // webright.surfaces instead of looking for element refs that cannot exist.
    for (const element of document.querySelectorAll("canvas,svg,video,iframe,object,embed")) {
      if (!visible(element)) continue
      const rect = element.getBoundingClientRect()
      const tag = element.tagName.toLowerCase()
      const hint =
        tag === "canvas"
          ? "— no DOM inside, use webright.canvas_text to read its characters, or use webright.surfaces and webright.click_at for coordinates"
          : "— no DOM inside, use webright.surfaces and webright.click_at"
      lines.push(
        `surface ${tag} ${Math.round(rect.width)}x${Math.round(rect.height)} at ${Math.round(rect.x)},${Math.round(rect.y)} ${hint}`,
      )
    }
    return {
      content: lines.join("\n"),
      truncated,
      refs,
      url: location.href,
      title: document.title,
    }
  }, input)
}
