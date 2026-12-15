import { app, shell } from "electron"
import { createWriteStream, existsSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { mkdir, rename, rm } from "node:fs/promises"
import path from "node:path"
import type { UpdateState } from "../shared/ipc-rpc/update"
import { REGISTRY_URL } from "./constants"

/**
 * The installer this build can move to, read from the distribution service. A packaged app launched from Finder has
 * no environment of its own, so the store ships in the binary; the channel is the one directory the store publishes.
 *
 * The download runs here rather than through `electron-updater`: Squirrel.Mac verifies the new bundle's signature
 * before it installs, and this build is not signed, so an in-app download handed to the system installer is the path
 * that works today. When signing lands, this module is what gets replaced.
 */

const CHANNEL = "latest"

/** A store that is down must not turn into a visible error; the next check tries again. */
const STALE = 5 * 60_000

type Release = {
  platform: string
  channel?: string
  version: string
  file: string
  url: string
  size?: number
}

let state: UpdateState = { status: "idle" }

let release: Release | undefined

let checkedAt = 0

let installer: string | undefined

let running = false

export async function check(force = false): Promise<UpdateState> {
  // A development run reports a version the store has never published; offering it an installer would be a lie.
  if (!app.isPackaged) return state

  // A check that lands mid-download must not overwrite the progress the renderer is watching.
  if (running || state.status === "downloading" || state.status === "ready") return state

  if (!force && Date.now() - checkedAt < STALE) return state

  checkedAt = Date.now()

  try {
    const response = await fetch(new URL("/api/v1/apps/latest", REGISTRY_URL), {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    })

    if (!response.ok) throw new Error(`the store answered ${response.status}`)

    const releases: unknown = await response.json()
    const platform = currentPlatform()

    // SAFETY: the store is our own service and `/api/v1/apps/latest` is the contract it publishes; an entry that
    // lacks these fields never matches the platform or the channel and is never offered.
    const next = Array.isArray(releases)
      ? (releases as Release[]).find(
          (item) => item.platform === platform && (item.channel === undefined || item.channel === CHANNEL),
        )
      : undefined

    if (!next || compare(next.version, app.getVersion()) <= 0) {
      release = undefined

      return (state = { status: "idle" })
    }

    release = next

    return (state = { status: "available", version: next.version })
  } catch {
    return state
  }
}

export async function download(): Promise<UpdateState> {
  if (running || !release) return state

  running = true
  state = { status: "downloading", version: release.version, percent: 0 }

  let watchdog: ReturnType<typeof setInterval> | undefined

  try {
    // A fixed total timeout cuts a large installer on a slow link; a transfer that stops moving is the real failure.
    const controller = new AbortController()
    let lastByteAt = Date.now()

    watchdog = setInterval(() => {
      if (Date.now() - lastByteAt > 60_000) controller.abort()
    }, 5_000)

    const response = await fetch(release.url, { signal: controller.signal })

    if (!response.ok || !response.body) throw new Error(`the store answered ${response.status}`)

    const total = Number(response.headers.get("content-length")) || release.size || 0
    const directory = app.getPath("downloads")
    await mkdir(directory, { recursive: true })

    // An installer that an earlier download started may still be open, and Windows will not replace it. A taken
    // name gets a unique one instead, so nothing that exists is ever removed.
    const { name, ext } = path.parse(release.file)

    const file = existsSync(path.join(directory, release.file))
      ? `${name}-${randomUUID().slice(0, 8)}${ext}`
      : release.file

    const destination = path.join(directory, file)
    const partial = `${destination}.part`
    const stream = createWriteStream(partial)
    const reader = response.body.getReader()

    let received = 0

    try {
      for (;;) {
        const { done, value } = await reader.read()

        if (done) break

        lastByteAt = Date.now()
        received += value.byteLength

        // Without a length there is no honest percentage, so the state keeps the last one it could measure.
        if (total > 0) state = { ...state, percent: Math.min(100, Math.round((received / total) * 100)) }

        if (!stream.write(value)) await new Promise<void>((resolve) => stream.once("drain", () => resolve()))
      }

      await new Promise<void>((resolve, reject) =>
        stream.end((error?: Error | null) => (error ? reject(error) : resolve())),
      )
    } catch (error) {
      stream.destroy()
      await rm(partial, { force: true })
      throw error
    }

    await rename(partial, destination)

    installer = destination

    return (state = { status: "ready", version: release.version, percent: 100 })
  } catch (error) {
    installer = undefined

    return (state = { status: "error", error: error instanceof Error ? error.message : String(error) })
  } finally {
    clearInterval(watchdog)
    running = false
  }
}

export async function open(): Promise<boolean> {
  if (!installer) return false

  return (await shell.openPath(installer)) === ""
}

export function current(): UpdateState {
  return state
}

function currentPlatform() {
  if (process.platform === "win32") return process.arch === "x64" ? "win-x64" : undefined

  if (process.platform === "darwin") return process.arch === "arm64" ? "darwin-arm64" : "darwin-x64"

  return undefined
}

/** Semver-ish ordering, matching the store: numeric segments compare numerically, a prerelease sorts below its release. */
export function compare(a: string, b: string) {
  const left = a.split(/[.+-]/)
  const right = b.split(/[.+-]/)
  const length = Math.max(left.length, right.length)

  for (let index = 0; index < length; index++) {
    const compared = comparePart(index < left.length ? left[index] : "0", index < right.length ? right[index] : "0")

    if (compared !== 0) return compared
  }

  return 0
}

function comparePart(a: string, b: string) {
  const leftNumeric = /^\d+$/.test(a)
  const rightNumeric = /^\d+$/.test(b)

  if (leftNumeric && rightNumeric) return Number(a) - Number(b)

  if (leftNumeric) return 1

  if (rightNumeric) return -1

  return a < b ? -1 : a > b ? 1 : 0
}
