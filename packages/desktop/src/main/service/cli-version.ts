import { createHash } from "node:crypto"

export function parseCliVersion(output: string) {
  const marker = output.lastIndexOf(" v")
  const version = marker === -1 ? output : output.slice(marker + 2)

  if (!version) throw new Error("V2 CLI did not provide a version")

  return version
}

export function serviceVersion(input: {
  readonly channel: "local" | "dev" | "beta" | "prod"
  readonly isolated?: boolean
  readonly mode: "initial" | "reconnect"
  readonly version: string
}) {
  if (input.mode === "reconnect") return undefined

  if (input.channel === "beta" && !input.isolated) return undefined

  return input.version
}

// Retrying on timeout can also replace a server stuck in a migration longer than 120 s, which is accepted.
// A timeout that carries the attempts' stderr is still a timeout, so it is matched by its prefix.
export function shouldRetryEnsure(version: string | undefined, message: string) {
  if (version !== undefined) return false

  return (
    message === "Background service failed to start" ||
    message.startsWith("Timed out waiting for the background service to start")
  )
}

/**
 * The pid a failed start named as the stray server holding the managed port or the database lease, when the process
 * is ours. A service that keeps either one and leaves no registration behind blocks every later start while no
 * window can be using it: a state directory that was wiped, an app that was killed, or a run with its own XDG root.
 * A foreign process that happens to hold the port is left alone.
 */
export function heldServicePid(message: string) {
  const port = /already in use by PID (\d+) \((.+)\)/.exec(message)
  const oneOf = /Another vulkara server is already running for this environment[^\n]*?\bpid (\d+)/.exec(message)

  if (port === null && oneOf === null) return undefined

  if (port !== null) {
    const [, pid, command] = port

    if (!/vulkara-cli(\.exe)?\b/.test(command) && !/src[\\/]index\.ts serve/.test(command)) return undefined

    return Number(pid)
  }

  return Number(oneOf?.[1])
}

export function stageName(version: string, arch = process.arch) {
  return `${version}-${arch}`.replace(/[^a-zA-Z0-9._-]/g, "-")
}

// A stage directory is named after the bundled executable it copies. A rebuild of the same version gets a new
// directory instead of overwriting the old executable: Windows refuses to replace or delete an image that is still
// running, and a detached server keeps running from its stage after the app quits.
export function stageDirectoryName(version: string, identity: string, arch = process.arch) {
  const digest = createHash("sha256").update(identity).digest("hex").slice(0, 16)

  return `${stageName(version, arch)}-${digest}`
}

// The running server's version is kept as a name prefix (every identity of it), because an adopted or repaired
// server may run from a directory other than the current one. The current directory itself is always kept by
// cleanStages.
export function keptStages(runningVersion?: string, arch = process.arch) {
  return runningVersion ? [stageName(runningVersion, arch)] : []
}
