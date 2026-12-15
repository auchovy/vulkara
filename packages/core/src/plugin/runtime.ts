export * as PluginRuntime from "./runtime.js"

import { createHash, randomUUID } from "node:crypto"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { inflateRawSync } from "node:zlib"
import type { Plugin } from "@vulkara/schema/plugin"
import type { PluginManifest } from "@vulkara/schema/plugin-manifest"
import { Effect } from "effect"
import { compareVersions } from "@vulkara/vkx/local"
import { PluginPaths } from "@vulkara/vkx/paths"

/**
 * The uv release the host downloads when the machine has none. Pinned so one code revision prepares one environment;
 * `VULKARA_UV_VERSION` picks another.
 */
const UV_VERSION = "0.13.8"

/** 探测类命令（解释器版本检查等）的等待上限，防止卡死的子进程无限挂起准备流程。 */
const PROBE_TIMEOUT_MS = 15_000

/** 创建 venv 与安装依赖的等待上限；网络慢可以等，但绝不无限等待。 */
const INSTALL_TIMEOUT_MS = 10 * 60_000

/** SIGTERM 之后等待进程自行退出的宽限期，超时升级为 SIGKILL。 */
const KILL_GRACE_MS = 3_000

/**
 * The release target for a platform and architecture. uv publishes no build for the rest, and guessing one would
 * download a binary that cannot run there, so those combinations use the system interpreter instead.
 */
const UV_TARGETS: Readonly<Record<string, string>> = {
  "darwin-arm64": "aarch64-apple-darwin",
  "darwin-x64": "x86_64-apple-darwin",
  "linux-arm64": "aarch64-unknown-linux-gnu",
  "linux-x64": "x86_64-unknown-linux-gnu",
  "win32-x64": "x86_64-pc-windows-msvc",
}

/** Mirrors the GitHub release assets, tried first so a machine in China never needs the official host. */
const UV_MIRROR = "https://mirrors.ustc.edu.cn"

/** Stands in for the official download host, so uv fetches CPython from China too. */
const PYTHON_MIRROR = "https://mirrors.ustc.edu.cn/github-release/astral-sh/python-build-standalone"

/** The package index, which is also what the fallback `pip` installs from. */
const PYPI_INDEX = "https://mirrors.ustc.edu.cn/pypi/simple"

/**
 * Each plugin's interpreter environments live under the same `~/.vulkara` root as installed bundles, one root per id,
 * next to the other per-plugin directories so uninstall removes it with them. Nothing here touches the system's
 * site-packages.
 */
export function root(input: { readonly home: string; readonly id: string }) {
  return PluginPaths.make(input).runtime
}

/**
 * The identity of an environment: the interpreter constraint and the normalized dependency list. A manifest edit that
 * changes either one makes the existing environment stale, so the host prepares it again.
 */
export function requirementHash(runtime: PluginManifest.Runtime) {
  const dependencies = (runtime.dependencies ?? [])
    .map((item) => item.trim())
    .filter(Boolean)
    .sort()
  return createHash("sha256")
    .update(JSON.stringify({ python: runtime.python?.trim() ?? "", dependencies }))
    .digest("hex")
}

/**
 * An environment that satisfies the requirement, or undefined when none does. A healthy environment lives in the
 * deterministic directory named after the requirement hash. A generation suffix is only used when that directory is
 * unusable but a running plugin may still execute from it.
 */
export function environment(input: {
  readonly home: string
  readonly id: string
  readonly runtime: PluginManifest.Runtime
}): string | undefined {
  const hash = requirementHash(input.runtime)
  const base = root(input)
  const prefix = hash.slice(0, 16)
  const generations = listDirectories(base)
    .filter((entry) => entry.startsWith(`${prefix}-`))
    .sort()

  for (const entry of [prefix, ...generations]) {
    const directory = path.join(base, entry)
    if (!existsSync(venvPython(directory))) continue
    if (markerOf(directory)?.hash !== hash) continue
    return directory
  }

  return undefined
}

function listDirectories(directory: string) {
  try {
    return readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
  } catch {
    return []
  }
}

/** Whether the plugin's environment can be used as it is. A `missing` answer is what prompts `prepare`. */
export const detect = (input: {
  readonly home: string
  readonly id: string
  readonly runtime: PluginManifest.Runtime
}): Effect.Effect<"ready" | "missing"> =>
  cancellable(async (signal) => {
    throwIfAborted(signal)
    const directory = environment(input)
    if (!directory) return "missing"
    const python = venvPython(directory)
    const marker = await readMarker(directory)
    if (!marker || marker.hash !== requirementHash(input.runtime)) return "missing"
    const actual = await version(python, signal)
    if (!actual || !satisfies(actual, input.runtime.python)) return "missing"
    return "ready"
  })

/**
 * Creates the plugin's environment: its own venv, then its dependencies. `uv` is preferred because it resolves and
 * installs quickly; the platform's `python3` is the fallback, and its version is checked against the manifest first.
 *
 * `pip install` runs each package's build steps, so installing a plugin's declared dependencies executes whatever
 * that package ships. This is the same trust the plugin itself already has: a plugin runs with the host's
 * permissions, and its dependencies are part of what installing it means.
 */
type PrepareInput = {
  readonly home: string
  readonly id: string
  readonly runtime: PluginManifest.Runtime
  /** Reports each step as it starts, so a list can show progress instead of one long "preparing". */
  readonly onPhase?: (phase: "runtime" | "dependencies") => void
  /**
   * Test seam: what this machine appears to have and where a release asset comes from, so a test can exercise every
   * branch without touching `PATH` or the network. Production callers omit it.
   */
  readonly uv?: UvSeam
}

/**
 * Creates the plugin's environment: its own venv, then its dependencies. `uv` is preferred because it resolves and
 * installs quickly; the platform's `python3` is the fallback, and its version is checked against the manifest first.
 *
 * `pip install` runs each package's build steps, so installing a plugin's declared dependencies executes whatever
 * that package ships. This is the same trust the plugin itself already has: a plugin runs with the host's
 * permissions, and its dependencies are part of what installing it means.
 */
export const prepare = (input: PrepareInput): Effect.Effect<Plugin.Runtime> =>
  cancellable((signal) => prepareRuntime(input, signal))

async function prepareRuntime(input: PrepareInput, signal: AbortSignal): Promise<Plugin.Runtime> {
  throwIfAborted(signal)
  // Announced before anything else: acquiring uv can download a release and fall back through two mirrors, which is
  // the longest quiet stretch of a first install. A failure that follows still reported the step it was on.
  input.onPhase?.("runtime")
  const target = input.runtime.python
  const resolved = await findUv(input, signal)
  const uv = "command" in resolved ? resolved.command : undefined
  const fallback = uv ? undefined : await python3(signal)
  const mismatch = fallback && !satisfies(fallback.version, target) ? fallback : undefined
  if (!uv && (!fallback || mismatch))
    return failure(
      input,
      `Plugin ${input.id} needs Python ${target ?? "any"}; this machine has ${fallback?.version ?? "no python3"}, and uv could not be used: ${"error" in resolved ? resolved.error : "not found"}. Install a matching Python or let the host download uv, then retry.`,
    )

  const hash = requirementHash(input.runtime)
  const runtimeRoot = root(input)
  const existing = environment(input)

  if (existing) {
    await pruneEnvironment(input, existing)
    return { status: "ready" }
  }

  const staging = path.join(runtimeRoot, `.staging-${randomUUID()}`)
  await mkdir(runtimeRoot, { recursive: true })

  try {
    throwIfAborted(signal)
    // `uv --python` takes a version request, not a comparison, so it gets the constraint's minimum.
    const created = uv
      ? await exec(uv, ["venv", "--python", minimum(target) ?? "python3", staging], uvEnvironment(), {
          signal,
          timeoutMs: INSTALL_TIMEOUT_MS,
        })
      : await exec(fallback!.file, ["-m", "venv", staging], undefined, {
          signal,
          timeoutMs: INSTALL_TIMEOUT_MS,
        })
    throwIfAborted(signal)
    if (!created.ok) {
      const system = fallback ?? (await python3(signal))
      return failure(
        input,
        `Plugin ${input.id} needs Python ${target ?? "any"}; this machine has ${system?.version ?? "no python3"}. ${created.message}`,
      )
    }

    const python = venvPython(staging)
    const actual = await version(python, signal)
    if (!actual || !satisfies(actual, target))
      return failure(
        input,
        `Plugin ${input.id} needs Python ${target ?? "any"}, but its environment has ${actual ?? "no working python"}.`,
      )

    const dependencies = (input.runtime.dependencies ?? []).map((item) => item.trim()).filter(Boolean)
    if (dependencies.length > 0) {
      throwIfAborted(signal)
      input.onPhase?.("dependencies")
      const installed = uv
        ? await exec(uv, ["pip", "install", "--python", python, ...dependencies], uvEnvironment(), {
            signal,
            timeoutMs: INSTALL_TIMEOUT_MS,
          })
        : await exec(python, ["-m", "pip", "install", ...dependencies], { PIP_INDEX_URL: pypiIndex() }, {
            signal,
            timeoutMs: INSTALL_TIMEOUT_MS,
          })
      throwIfAborted(signal)
      if (!installed.ok)
        return failure(input, `Could not install dependencies for ${input.id}: ${installed.message}`)
    }

    throwIfAborted(signal)
    await writeFile(
      path.join(staging, "runtime.json"),
      JSON.stringify(
        {
          hash,
          version: actual,
          interpreter: uv ? "uv" : fallback?.file,
          preparedAt: Date.now(),
        },
        null,
        2,
      ) + "\n",
    )
    throwIfAborted(signal)
    const deterministic = path.join(runtimeRoot, hash.slice(0, 16))
    let final: string

    try {
      // The deterministic name lets a healthy environment be reused without a lookup.
      await rename(staging, deterministic)
      final = deterministic
    } catch {
      throwIfAborted(signal)
      // A broken environment with that name may still be held by a running plugin; a generation leaves it alone.
      final = path.join(runtimeRoot, `${hash.slice(0, 16)}-${randomUUID()}`)
      await rename(staging, final)
    }

    await pruneEnvironment(input, final)

    return { status: "ready" }
  } finally {
    await rm(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined)
  }
}

/**
 * Removes environments a manifest no longer asks for, leftover staging directories, and the old layout where the
 * plugin root itself held the venv. A directory a running plugin still uses is left for the next prune.
 */
export async function prune(input: {
  readonly home: string
  readonly id: string
  readonly runtime: PluginManifest.Runtime
}) {
  await pruneEnvironment(input, environment(input))
}

async function pruneEnvironment(input: { readonly home: string; readonly id: string }, keep: string | undefined) {
  const base = root(input)
  const current = keep === undefined ? undefined : path.basename(keep)
  const legacy = new Set([
    "bin",
    "Scripts",
    "lib",
    "Lib",
    "include",
    "Include",
    "lib64",
    "pyvenv.cfg",
    "runtime.json",
  ])

  for (const name of listEntries(base)) {
    if (name === current) continue
    if (!/^[0-9a-f]{16}(-[0-9a-f-]+)?$/.test(name) && !name.startsWith(".staging-") && !legacy.has(name)) continue
    await rm(path.join(base, name), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(
      () => undefined,
    )
  }
}

function listEntries(directory: string) {
  try {
    return readdirSync(directory)
  } catch {
    return []
  }
}

function failure(input: { readonly id: string }, error: string): Plugin.Runtime {
  return { status: "failed", error, ref: `err_${createHash("sha256").update(input.id + error).digest("hex").slice(0, 8)}` }
}

type Marker = { hash?: unknown; version?: unknown; interpreter?: unknown; preparedAt?: unknown }

function readMarker(directory: string): Promise<Marker | undefined> {
  return readFile(path.join(directory, "runtime.json"), "utf8").then(
    (text) => JSON.parse(text) as Marker,
    () => undefined,
  )
}

function markerOf(directory: string): Marker | undefined {
  try {
    return JSON.parse(readFileSync(path.join(directory, "runtime.json"), "utf8")) as Marker
  } catch {
    return undefined
  }
}

function venvPython(directory: string) {
  return process.platform === "win32" ? path.join(directory, "Scripts", "python.exe") : path.join(directory, "bin", "python")
}

/**
 * The prepared interpreter for a plugin, or undefined when there is none to hand out. The caller only needs a path it
 * can spawn, so an environment that is missing or still being prepared answers undefined rather than a broken path.
 */
export function python(input: {
  readonly home: string
  readonly id: string
  readonly runtime: PluginManifest.Runtime
}): string | undefined {
  const directory = environment(input)
  return directory === undefined ? undefined : venvPython(directory)
}

/** Test seam: what the machine appears to have, and where a release asset comes from. Production callers omit it. */
type UvSeam = {
  /** Same question as looking up a command: can this executable name or path run? */
  readonly which?: (command: string) => Promise<boolean>
  /** Serves a URL instead of downloading it. */
  readonly download?: (url: string) => Promise<Uint8Array>
  /** The machine to fetch a release for, so a test can exercise another platform's asset. */
  readonly platform?: NodeJS.Platform
  readonly arch?: string
}

/**
 * Removes the interpreter environment and cache a previous drive left behind. Only the rebuildable half moves, so
 * `data` and the log are never touched.
 */
export async function discard(input: {
  readonly home: string
  readonly id: string
  /** Test seam. Defaults to `process.platform`. */
  readonly platform?: NodeJS.Platform
  /** Test seam. Defaults to probing `D:\`. */
  readonly drive?: boolean
}) {
  const previous = PluginPaths.legacy(input)
  if (!previous) return
  await discardPaths(previous)
}

/** Removes the two rebuildable directories a drive change left behind. */
export async function discardPaths(previous: { readonly cache: string; readonly runtime: string }) {
  await Promise.all([
    rm(previous.cache, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined),
    rm(previous.runtime, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined),
  ])
}

/**
 * The `uv` to prepare with. A copy the user already has always wins: an explicit path, then `PATH`, then a release the
 * host downloads once. The last step is what lets a machine with neither `uv` nor a matching `python3` still prepare a
 * runtime, and it answers the reason instead of throwing so the caller can fall back to the system interpreter.
 */
async function findUv(
  input: {
    readonly home: string
    readonly uv?: UvSeam
  },
  signal: AbortSignal,
): Promise<{ readonly command: string } | { readonly error: string }> {
  const seamWhich = input.uv?.which
  const which = seamWhich
    ? (command: string) => raceSignal(seamWhich(command), signal)
    : (command: string) => available(command, signal)
  const explicit = process.env.VULKARA_UV_PATH?.trim()
  if (explicit && (await which(explicit))) return { command: explicit }
  if (await which("uv")) return { command: "uv" }
  return download(input, signal)
}

async function download(
  input: {
    readonly home: string
    readonly uv?: UvSeam
  },
  signal: AbortSignal,
): Promise<{ readonly command: string } | { readonly error: string }> {
  throwIfAborted(signal)
  const platform = input.uv?.platform ?? process.platform
  const arch = input.uv?.arch ?? process.arch
  const asset = uvAsset(platform, arch)
  if (!asset) return { error: `uv publishes no release for ${platform}/${arch}` }
  const directory = path.join(input.home, ".vulkara", "bin")
  const target = path.join(directory, asset.executable)
  // A finished binary is the only answer needed, so two plugins preparing at once download once.
  if (await available(target, signal)) return { command: target }

  const version = process.env.VULKARA_UV_VERSION?.trim() || UV_VERSION
  const seamDownload = input.uv?.download
  const get = seamDownload
    ? (url: string) => raceSignal(seamDownload(url), signal)
    : (url: string) => release(url, signal)
  const staging = path.join(directory, `.uv-${crypto.randomUUID()}`)
  const failures: string[] = []

  // Executing what the host downloads carries the same trust as installing a plugin's declared dependencies: that is
  // what installing a plugin with a `runtime` means. The archive is unpacked and the binary is checked by running it,
  // so a truncated or wrong-architecture download answers a failure instead of leaving a path that cannot spawn.
  try {
    for (const url of uvUrls(version, asset.name)) {
      try {
        const bytes = await get(url)
        if (bytes.byteLength === 0) throw new Error("the download was empty")
        // A mirror that publishes a checksum must match it; one that does not is trusted by transport alone.
        const expected = await checksum(url, get, signal)
        if (expected && createHash("sha256").update(bytes).digest("hex") !== expected)
          throw new Error(`sha256 mismatch, expected ${expected}`)
        await mkdir(staging, { recursive: true })
        // `Bun.Archive` reads tar only, so a Windows zip goes through the central directory instead.
        if (asset.name.endsWith(".zip")) {
          const data = unzipEntry(bytes, `scripts/${asset.executable}`) ?? unzipEntry(bytes, asset.executable)
          if (!data) throw new Error(`the archive has no ${asset.executable}`)
          await writeFile(path.join(staging, asset.executable), data)
        } else await new Bun.Archive(bytes).extract(staging)
        // The archive keeps its own top-level directory, like `uv-x86_64-apple-darwin/uv`.
        const nested = path.join(staging, `uv-${asset.target}`, asset.executable)
        const file = (await Bun.file(nested).exists()) ? nested : path.join(staging, asset.executable)
        if (!(await Bun.file(file).exists())) throw new Error(`the archive has no ${asset.executable}`)
        throwIfAborted(signal)
        await mkdir(directory, { recursive: true })
        // Runnable on the machine that asked for it, whichever platform this process happens to run on.
        await chmod(file, 0o755)
        // A rename is atomic, so a concurrent prepare that finishes first leaves the same binary behind.
        await rename(file, target).catch(() => undefined)
        if (!(await available(target, signal))) throw new Error(`${target} did not run`)
        return { command: target }
      } catch (cause) {
        if (signal.aborted) throw abortReason(signal)
        failures.push(`${new URL(url).host}: ${cause instanceof Error ? cause.message : String(cause)}`)
      }
    }

    return { error: `no mirror or official release delivered uv (${failures.join("; ")})` }
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** Where a release asset comes from, in order: the mirror, a proxy, then GitHub itself. */
function uvUrls(version: string, asset: string) {
  const mirror = uvMirror()
  return [
    ...(mirror ? [`${mirror}/github-release/astral-sh/uv/${version}/${asset}`] : []),
    `https://gh-proxy.com/https://github.com/astral-sh/uv/releases/download/${version}/${asset}`,
    `https://github.com/astral-sh/uv/releases/download/${version}/${asset}`,
  ]
}

/** The mirror to download from. An empty override asks for the proxy and the official host only. */
function uvMirror() {
  const override = process.env.VULKARA_UV_MIRROR
  if (override === undefined) return UV_MIRROR
  return override.trim() || undefined
}

/** The checksum the source advertises for an asset, or undefined when it advertises none. */
async function checksum(url: string, get: (url: string) => Promise<Uint8Array>, signal: AbortSignal) {
  try {
    const text = new TextDecoder().decode(await get(`${url}.sha256`)).trim()
    return /^[0-9a-f]{64}/i.exec(text)?.[0].toLowerCase()
  } catch {
    if (signal.aborted) throw abortReason(signal)
    return undefined
  }
}

/** The release asset for a machine, or undefined when uv publishes none it can run. */
function uvAsset(platform: NodeJS.Platform, arch: string) {
  const target = UV_TARGETS[`${platform}-${arch}`]
  if (!target) return undefined
  const windows = platform === "win32"
  return { target, name: `uv-${target}.${windows ? "zip" : "tar.gz"}`, executable: windows ? "uv.exe" : "uv" }
}

/**
 * Reads one entry out of a zip. A Windows uv release is a zip and `Bun.Archive` reads only tar, so the central
 * directory is walked by hand. The entry stores a deflated byte range rather than a path `Bun.Archive` could open.
 */
function unzipEntry(bytes: Uint8Array, endsWith: string): Uint8Array | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const decoder = new TextDecoder()
  let end = -1
  for (let offset = bytes.byteLength - 22; offset >= Math.max(0, bytes.byteLength - 65557); offset--) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      end = offset
      break
    }
  }
  if (end < 0) return undefined
  const count = view.getUint16(end + 10, true)
  let entry = view.getUint32(end + 16, true)
  for (let index = 0; index < count; index++) {
    if (view.getUint32(entry, true) !== 0x02014b50) return undefined
    const method = view.getUint16(entry + 10, true)
    const compressed = view.getUint32(entry + 20, true)
    const nameLength = view.getUint16(entry + 28, true)
    const extraLength = view.getUint16(entry + 30, true)
    const commentLength = view.getUint16(entry + 32, true)
    const local = view.getUint32(entry + 42, true)
    const name = decoder.decode(bytes.subarray(entry + 46, entry + 46 + nameLength))
    entry += 46 + nameLength + extraLength + commentLength
    if (!name.endsWith(endsWith)) continue
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true)
    const raw = bytes.subarray(start, start + compressed)
    if (method === 0) return raw
    if (method === 8) return new Uint8Array(inflateRawSync(raw))
    return undefined
  }
  return undefined
}

/** The package index handed to uv and `pip`. An empty override asks for the official services instead. */
function pypiIndex() {
  const override = process.env.VULKARA_PYPI_INDEX
  if (override === undefined) return PYPI_INDEX
  return override.trim() || undefined
}

function pythonMirror() {
  const override = process.env.VULKARA_PYTHON_INSTALL_MIRROR
  if (override === undefined) return PYTHON_MIRROR
  return override.trim() || undefined
}

/** What uv needs to fetch CPython and packages from China. An old uv on `PATH` reads the older index name. */
function uvEnvironment() {
  const index = pypiIndex()
  return {
    UV_PYTHON_INSTALL_MIRROR: pythonMirror(),
    UV_DEFAULT_INDEX: index,
    UV_INDEX_URL: index,
  }
}

async function release(url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal })
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`downloading ${new URL(url).pathname} answered ${response.status} ${response.statusText}`)
  }
  return new Uint8Array(await response.arrayBuffer())
}

/** The version a constraint names, without its operator. Only a lower bound is checked, as `requires.vulkara` does. */
function minimum(constraint: string | undefined) {
  if (!constraint) return undefined
  return pad(constraint.replace(/^[\^~>=v\s]+/, ""))
}

/** `compareVersions` only orders three-part versions; a two-part constraint such as `>=3.9` needs its patch. */
function pad(version: string) {
  const [major = "0", minor = "0", patch = "0"] = version.split(".")
  return `${major}.${minor}.${patch}`
}

function satisfies(actual: string, constraint: string | undefined) {
  const least = minimum(constraint)
  if (!least) return true
  return compareVersions(pad(actual), least) >= 0
}

async function version(python: string, signal: AbortSignal) {
  const result = await exec(python, ["--version"], undefined, { signal, timeoutMs: PROBE_TIMEOUT_MS })
  if (!result.ok) return undefined
  const match = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(result.stdout || result.stderr)
  return match ? match[0] : undefined
}

async function python3(signal: AbortSignal) {
  for (const candidate of process.platform === "win32" ? ["python", "python3"] : ["python3", "python"]) {
    const found = await exec(candidate, ["--version"], undefined, { signal, timeoutMs: PROBE_TIMEOUT_MS })
    if (!found.ok) continue
    const match = /(\d+\.\d+(?:\.\d+)?)/.exec(found.stdout || found.stderr)
    if (match) return { file: candidate, version: match[1] }
  }
  return undefined
}

async function available(command: string, signal: AbortSignal) {
  return (await exec(command, ["--version"], undefined, { signal, timeoutMs: PROBE_TIMEOUT_MS })).ok
}

type Executed = { ok: boolean; stdout: string; stderr: string; message: string }

type ExecOptions = { readonly signal?: AbortSignal; readonly timeoutMs?: number }

/**
 * Runs one command and captures both streams. A missing executable is a normal answer here: the caller is choosing
 * between an optional tool and a fallback, so it must not fail the whole preparation.
 *
 * 子进程关闭标准输入，超时或外部取消时先 SIGTERM，宽限期后仍未退出则 SIGKILL；同时取消管道读取，
 * 避免子进程派生的孙进程仍持有管道导致等待永不结束。
 */
async function exec(
  command: string,
  args: string[],
  environment?: Readonly<Record<string, string | undefined>>,
  options?: ExecOptions,
): Promise<Executed> {
  const signal = options?.signal
  if (signal?.aborted) throw abortReason(signal)
  const timeoutMs = options?.timeoutMs ?? PROBE_TIMEOUT_MS
  // A spawned process gets either the inherited environment or exactly what is passed, never a merge, so the added
  // values are layered on top; an undefined one means "use the default of the tool", as an empty override does.
  const env = environment && {
    ...process.env,
    ...Object.fromEntries(
      Object.entries(environment).filter((entry): entry is [string, string] => entry[1] !== undefined),
    ),
  }
  let proc: Bun.Subprocess<"ignore", "pipe", "pipe">
  try {
    // A host without a console (the desktop app) would otherwise give every probe, venv and install its own console
    // window. Hidden here rather than only on uv, because pip and the interpreter's build steps spawn in turn.
    proc = Bun.spawn([command, ...args], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      // POSIX 上独立进程组，终止时能连同 uv/pip 派生的子进程一起清理；Windows 仍按单个进程终止。
      detached: process.platform !== "win32",
      windowsHide: true,
      ...(env ? { env } : {}),
    })
  } catch (cause) {
    return { ok: false, stdout: "", stderr: "", message: cause instanceof Error ? cause.message : String(cause) }
  }

  const state = { timedOut: false, terminating: false }
  let forceTimer: ReturnType<typeof setTimeout> | undefined
  const kill = (value: NodeJS.Signals) => {
    try {
      if (process.platform !== "win32") process.kill(-proc.pid, value)
      else proc.kill(value)
    } catch {
      try {
        // 进程组可能已消失，或平台不支持进程组；退回到只终止直接子进程。
        proc.kill(value)
      } catch {
        // 进程可能已退出；终止只是尽力而为，后续由 proc.exited 决定结果。
      }
    }
  }
  const cancelPipe = (stream: unknown) => {
    if (stream instanceof ReadableStream) void stream.cancel().catch(() => undefined)
  }
  const terminate = () => {
    if (state.terminating || proc.exitCode !== null) return
    state.terminating = true
    kill("SIGTERM")
    forceTimer = setTimeout(() => {
      if (proc.exitCode === null) kill("SIGKILL")
    }, KILL_GRACE_MS)
    cancelPipe(proc.stdout)
    cancelPipe(proc.stderr)
  }
  const onAbort = () => terminate()
  signal?.addEventListener("abort", onAbort, { once: true })
  if (signal?.aborted) terminate()
  const timeoutTimer = setTimeout(() => {
    state.timedOut = true
    terminate()
  }, timeoutMs)

  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text().catch(() => ""),
      new Response(proc.stderr).text().catch(() => ""),
      proc.exited,
    ])
    if (signal?.aborted) throw abortReason(signal)
    return {
      ok: code === 0 && !state.timedOut,
      stdout,
      stderr,
      message: state.timedOut
        ? `${command} timed out after ${timeoutMs}ms`
        : (stderr || stdout).trim() || `${command} exited with ${code}`,
    }
  } finally {
    clearTimeout(timeoutTimer)
    if (forceTimer) clearTimeout(forceTimer)
    signal?.removeEventListener("abort", onAbort)
  }
}

/** 把 Promise 桥接为可中断的 Effect；中断时先中止底层操作，并等待它真正结束（含子进程击杀与暂存目录清理）再返回。 */
function cancellable<A>(operation: (signal: AbortSignal) => Promise<A>): Effect.Effect<A> {
  return Effect.suspend(() => {
    const controller = new AbortController()
    const running = operation(controller.signal)
    return Effect.promise(() => running).pipe(
      Effect.onInterrupt(() =>
        Effect.promise(async () => {
          controller.abort()
          await running.catch(() => undefined)
        }),
      ),
    )
  })
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error("Plugin runtime preparation was cancelled")
}

function throwIfAborted(signal: AbortSignal) {
  if (signal.aborted) throw abortReason(signal)
}

/** 让测试 seam 的 Promise 也响应取消；生产 fetch/exec 自己监听 signal。 */
function raceSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortReason(signal))
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortReason(signal))
    signal.addEventListener("abort", onAbort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort))
  })
}
