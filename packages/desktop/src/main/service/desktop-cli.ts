export * as DesktopCli from "./desktop-cli"

import { execFile } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { promisify } from "node:util"
import { app } from "electron"
import { Context, Effect, FileSystem, Layer, Option, Path, Schema } from "effect"
import { DesktopPaths } from "../paths"
import { BUNDLED_CLI_VERSION_KEY } from "../storage/keys"
import { getStore } from "../storage/store"
import { parseCliVersion, stageDirectoryName } from "./cli-version"
import { DesktopCliState } from "./desktop-cli-state"

const execFileAsync = promisify(execFile)

// The first `--version` after an update can take several seconds while antivirus scans the executable.
const RUN_TIMEOUT_MS = 30_000

export interface Resolved {
  readonly version: string
  readonly command: readonly string[]
  readonly binary?: string
  /** The bundled executable the staged copy came from, absent when the CLI runs from the source tree. */
  readonly source?: string
}

export interface Interface {
  readonly resolve: Effect.Effect<Resolved>
  /**
   * Rewrites the staged copy from the bundled executable when a start failed. Runs at most once per launch:
   * a second failure is not a bad copy, so repeating the work would only delay the error the user needs.
   */
  readonly reinstall: Effect.Effect<Resolved>
}

export class Service extends Context.Service<Service, Interface>()("vulkara/desktop/DesktopCli") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>()
    // A failed lookup (for example a stage copy that antivirus held open) runs again on the next use.
    const resolve = yield* DesktopCliState.make(make().pipe(Effect.provide(context), Effect.orDie))

    const reinstall = yield* Effect.cached(
      resolve.pipe(Effect.flatMap(reinstallCli), Effect.provide(context), Effect.orDie),
    )

    return Service.of({ resolve, reinstall })
  }),
)

const make = Effect.fn("DesktopCli.resolve")(function* () {
  const development = !app.isPackaged && process.env.VULKARA_DESKTOP_CLI_DEV
  const version = process.env.VULKARA_VERSION ?? "local"

  const cli = development
    ? {
        version,
        // Bun's transpiler cache key includes the define table, and the dev version changes on every
        // run. Reading it from the inherited environment keeps the define fixed and the cache warm.
        command: [
          // Electron's executable is not Bun, and Windows may not resolve the Bun shim through PATH.
          process.env.VULKARA_DESKTOP_BUN ?? "bun",
          "run",
          "--cwd",
          development,
          "--define=VULKARA_VERSION=process.env.VULKARA_VERSION",
          "src/index.ts",
        ],
        binary: undefined,
      }
    : yield* resolveBundledCli(!app.isPackaged && process.env.VULKARA_DESKTOP_ISOLATED_SERVER === "1")

  return cli satisfies Resolved
})

const resolveBundledCli = Effect.fn("DesktopCli.resolveBundled")(function* (isolated: boolean) {
  const path = yield* Path.Path
  const paths = yield* DesktopPaths.resolve

  const bundled = app.isPackaged
    ? path.join(process.resourcesPath, executableName())
    : path.join(paths.developmentResourcesRoot, isolated ? developmentExecutableName() : executableName())

  yield* Effect.logInfo("v2 CLI executable resolved", { bundled, packaged: app.isPackaged })
  const version = yield* bundledVersion(bundled)
  const identity = yield* bundleIdentity(bundled)
  const binary = app.isPackaged || isolated ? yield* installCli(bundled, version, identity) : bundled

  return { version, binary, command: [binary], source: bundled }
})

// Identifies the bundled executable by size and mtime: cheap enough to run before the first window, and a
// rebuilt CLI always differs in at least one of them.
const bundleIdentity = Effect.fn("DesktopCli.bundleIdentity")(function* (bundled: string) {
  const fs = yield* FileSystem.FileSystem
  const stat = yield* fs.stat(bundled).pipe(Effect.orElseSucceed(() => undefined))

  return stat ? `${stat.size}:${Option.getOrUndefined(stat.mtime)?.getTime() ?? ""}` : ""
})

// Spawning the bundled executable for `--version` costs ~400 ms of startup on a 200 MB binary (and
// several seconds on the first launch after an update, while the antivirus scans it). The build
// writes the version next to the executable, so a packaged app never spawns; the per-identity cache
// covers executables that arrived without that file.
const bundledVersion = Effect.fn("DesktopCli.bundledVersion")(function* (bundled: string) {
  const path = yield* Path.Path

  // Synchronous on purpose: this sits on the path to the first window's IPC port, and a queued
  // async read waits behind everything else the main thread is doing at that moment.
  const shipped = yield* Effect.sync(() => {
    try {
      return readFileSync(path.join(path.dirname(bundled), "vulkara-cli.version"), "utf8").trim()
    } catch {
      return ""
    }
  })

  if (shipped) {
    yield* Effect.logInfo("v2 CLI version bundled", { version: shipped })

    return shipped
  }

  const identity = yield* bundleIdentity(bundled)
  const store = getStore()
  const cached = Option.getOrUndefined(Schema.decodeUnknownOption(VersionCache)(store.get(BUNDLED_CLI_VERSION_KEY)))

  if (identity && cached?.path === bundled && cached.identity === identity) {
    yield* Effect.logInfo("v2 CLI version reused", { version: cached.version })

    return cached.version
  }

  const version = parseCliVersion(yield* run(bundled, ["--version"]))

  if (identity)
    store.set(BUNDLED_CLI_VERSION_KEY, { path: bundled, identity, version } satisfies typeof VersionCache.Type)

  return version
})

const VersionCache = Schema.Struct({ path: Schema.String, identity: Schema.String, version: Schema.String })

const ExecFailure = Schema.Struct({ stdout: Schema.optional(Schema.String), stderr: Schema.optional(Schema.String) })

const installCli = Effect.fn("DesktopCli.install")(function* (
  source: string,
  version: string,
  identity: string,
  force = false,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const cli = path.join(app.getPath("userData"), "cli")
  // A repair never writes over the copy it is repairing: the server it might still run keeps that file.
  const name = stageDirectoryName(version, identity)
  const directory = path.join(cli, force ? `${name}-repair-${crypto.randomUUID()}` : name)
  const destination = path.join(directory, executableName())

  if (!force && existsSync(destination)) {
    yield* Effect.logInfo("v2 CLI staged executable reused", { path: destination, version })

    return destination
  }

  // The copy is complete before it gets its final name, so a directory with that name is never half-written.
  const staging = path.join(cli, `${name}.partial-${crypto.randomUUID()}`)
  yield* fs.makeDirectory(staging, { recursive: true })
  yield* fs.copyFile(source, path.join(staging, executableName()))

  if (process.platform !== "win32") yield* fs.chmod(path.join(staging, executableName()), 0o755)
  // Another launch may have finished the same copy first; its directory is complete, so this one can be dropped.
  yield* fs
    .rename(staging, directory)
    .pipe(
      Effect.catch((error) => (existsSync(destination) ? Effect.void : Effect.fail(error))),
      Effect.ensuring(fs.remove(staging, { recursive: true, force: true }).pipe(Effect.ignore)),
    )
  yield* Effect.logInfo("v2 CLI executable staged", { source, path: destination, version })

  return destination
})

// The staged copy is the only cache this app owns, and it can be unusable even though its name matches: a build
// whose bundled runtime never shipped. Copying it again from the bundle into a new directory is the one repair that
// does not depend on knowing what broke.
const reinstallCli = Effect.fn("DesktopCli.reinstall")(function* (current: Resolved) {
  if (!current.source || !current.binary) return current

  const identity = yield* bundleIdentity(current.source)
  const binary = yield* installCli(current.source, current.version, identity, true)
  yield* Effect.logInfo("v2 CLI staged executable replaced", { source: current.source, path: binary })

  return { ...current, binary, command: [binary] } satisfies Resolved
})

const run = Effect.fn("DesktopCli.run")(function* (binary: string, args: string[]) {
  yield* Effect.logInfo("v2 CLI command started", { binary, args })

  const result = yield* Effect.tryPromise(() =>
    execFileAsync(binary, args, { windowsHide: true, timeout: RUN_TIMEOUT_MS }),
  ).pipe(
    Effect.tapError((error) => {
      const output = Option.getOrUndefined(Schema.decodeUnknownOption(ExecFailure)(error.cause))

      return Effect.logError("v2 CLI command failed", {
        args,
        error: error.cause instanceof Error ? error.cause.message : String(error.cause),
        stdout: output?.stdout?.trim() ?? "",
        stderr: output?.stderr?.trim() ?? "",
      })
    }),
  )

  const stdout = result.stdout.trim()
  const stderr = result.stderr.trim()
  yield* Effect.logInfo("v2 CLI command completed", { args, stdout, stderr })

  return stdout
})

function executableName() {
  return process.platform === "win32" ? "vulkara-cli.exe" : "vulkara-cli"
}

function developmentExecutableName() {
  return process.platform === "win32" ? "vulkara-cli-dev.exe" : "vulkara-cli-dev"
}
