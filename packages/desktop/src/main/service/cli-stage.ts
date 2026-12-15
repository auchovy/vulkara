import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { chmod, copyFile, mkdir, rename, rm } from "node:fs/promises"
import path from "node:path"
import { Option, Schema } from "effect"
import type { SettingsStore } from "../storage/store"
import { ACTIVE_CLI_STAGE_KEY } from "../storage/keys"
import { stageDirectoryName } from "./cli-version"

const ActiveStage = Schema.Struct({
  version: Schema.String,
  identity: Schema.String,
  binary: Schema.String,
})

type Store = Pick<SettingsStore, "get" | "set">

/**
 * The staged copy the app is supposed to run. A repair writes a new generation directory and points here, so the next
 * launch reuses the repaired copy instead of the broken one it replaced.
 */
export function activeStage(input: {
  readonly root: string
  readonly version: string
  readonly identity: string
  readonly executable: string
  readonly store: Store
}) {
  const active = Option.getOrUndefined(Schema.decodeUnknownOption(ActiveStage)(input.store.get(ACTIVE_CLI_STAGE_KEY)))

  if (!active || active.version !== input.version || active.identity !== input.identity) return undefined

  if (path.basename(active.binary) !== input.executable) return undefined

  if (path.dirname(path.dirname(active.binary)) !== input.root) return undefined

  if (!existsSync(active.binary)) return undefined

  return active.binary
}

export async function installStage(input: {
  readonly root: string
  readonly source: string
  readonly version: string
  readonly identity: string
  readonly executable: string
  readonly store: Store
  readonly repair?: boolean
}) {
  const name = stageDirectoryName(input.version, input.identity)
  const canonicalDir = path.join(input.root, name)
  const canonical = path.join(canonicalDir, input.executable)

  if (!input.repair) {
    const active = activeStage(input)

    if (active) return active

    if (existsSync(canonical)) return canonical
  }

  // A repair, or a canonical directory that exists without its executable, gets a generation of its own: the broken
  // copy may still be running, and Windows would refuse to remove or replace it.
  const generation = input.repair || existsSync(canonicalDir)
  const finalDir = generation ? path.join(input.root, `${name}-${randomUUID().slice(0, 8)}`) : canonicalDir
  const binary = path.join(finalDir, input.executable)
  const staging = path.join(input.root, `.staging-${randomUUID()}`)

  try {
    await mkdir(staging, { recursive: true })
    await copyFile(input.source, path.join(staging, input.executable))

    if (process.platform !== "win32") await chmod(path.join(staging, input.executable), 0o755)

    try {
      await rename(staging, finalDir)
    } catch (error) {
      // Another launch finished the same canonical copy first; its directory is complete, so reuse it.
      if (!generation && existsSync(canonical)) return canonical
      throw error
    }

    if (generation) input.store.set(ACTIVE_CLI_STAGE_KEY, { version: input.version, identity: input.identity, binary })

    return binary
  } finally {
    await rm(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined)
  }
}
