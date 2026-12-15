import { app } from "electron"
import type { Endpoint } from "@vulkara/client/service"
import { probeServer, resolveServerUrl } from "@vulkara/bge"
import { Context, Effect, FileSystem, Layer, Option, Path, Schema } from "effect"
import { SidecarChanged } from "../../shared/ipc-rpc/events"
import { CHANNEL } from "../constants"
import { emitIpcEvent } from "../ipc-events"
import { getMainWindows } from "../windows"
import { BackgroundServiceMachine } from "./background-service-machine"
import { cleanStages } from "./cli-stages"
import { heldServicePid, keptStages, serviceVersion, shouldRetryEnsure } from "./cli-version"
import { DesktopCli } from "./desktop-cli"
import { SidecarCredentials } from "./sidecar-credentials"
import { takeSidecarProbe } from "./sidecar-probe"

export * as BackgroundService from "./background-service"

const RegisteredService = Schema.Struct({ version: Schema.optional(Schema.String) })

export interface Interface {
  readonly connection: Effect.Effect<SidecarCredentials.Data, Error>
  readonly reconnect: Effect.Effect<SidecarCredentials.Data, Error>
}

export class Service extends Context.Service<Service, Interface>()("vulkara/desktop/BackgroundService") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const context = yield* Effect.context<FileSystem.FileSystem | Path.Path | DesktopCli.Service>()

    return Service.of(
      yield* BackgroundServiceMachine.make({
        probe: probe().pipe(Effect.provide(context)),
        ensure: (mode) => ensure(mode).pipe(Effect.provide(context)),
        publish: (data) => {
          SidecarCredentials.set(data)
          // Every window moves its requests and event stream to the new origin, not only the one that reconnected.
          const event = new SidecarChanged({ url: data.url })
          getMainWindows().forEach((win) => emitIpcEvent(win.webContents, event))
        },
      }),
    )
  }),
)

// A compatible service the entry module already found is adopted at once; the machine still verifies it with
// `ensure("initial")` (which also completes a terminal handoff), off the renderer's path.
const probe = Effect.fn("BackgroundService.probe")(function* () {
  const service = yield* Effect.promise(takeSidecarProbe)

  if (!service) return undefined
  const setup = yield* prepare("initial")

  return (yield* adopt(setup, service, true)).credentials
})

const ensure = Effect.fn("BackgroundService.ensure")(function* (mode: BackgroundServiceMachine.ConnectMode) {
  const runFork = Effect.runForkWith(yield* Effect.context<FileSystem.FileSystem | Path.Path>())
  const desktopCli = yield* DesktopCli.Service
  const setup = yield* prepare(mode)

  // The file the client will read is the first half of discovery; a start that times out can be told apart from a
  // registration that was never written by this line alone.
  yield* Effect.logInfo("v2 CLI service registration", {
    file: setup.file,
    xdgStateHome: process.env["XDG_STATE_HOME"],
  })

  let launched = setup.cli

  const start = (cli: DesktopCli.Resolved, version = setup.version) => {
    launched = cli

    return setup.client.Service.ensure({
      file: setup.file,
      version,
      // A fixed port makes a second contender fail to bind and back off; port 0 never collides, so two
      // services could boot against the same database.
      command: [
        ...cli.command,
        "serve",
        "--service",
        ...(setup.isolated
          ? ["--hostname", "0.0.0.0", "--port", String(process.env.VULKARA_DESKTOP_ISOLATED_PORT ?? 0x0c0c)]
          : []),
      ],
      onStart: (reason, previousVersion) =>
        runFork(Effect.logInfo("v2 CLI background service starting", { reason, previousVersion })),
    })
  }

  // The staged CLI is a cache the app owns, so a start failure gets one repair before the user sees it:
  // rewrite the copy from the bundle and try again. A failure that outlives that repair is not a cache
  // problem, so it reports instead of looping.
  const service = yield* Effect.tryPromise({
    try: () =>
      start(setup.cli).catch(async (error) => {
        const message = error instanceof Error ? error.message : String(error)
        const held = heldServicePid(message)

        // A service can keep the managed port while leaving no registration behind — a wiped state directory, a
        // killed app, or a test run with its own XDG root. Nothing can be using it, and the report names our own
        // CLI, so this attempt stops it and starts again.
        if (held !== undefined) {
          runFork(
            Effect.logWarning("stopping a background service that holds the port without a registration", { pid: held }),
          )
          await stopService(held)

          return start(setup.cli)
        }

        if (!app.isPackaged && !setup.isolated) throw error

        const cli = await Effect.runPromise(desktopCli.reinstall).catch((failure) => {
          runFork(Effect.logError("failed to replace the staged v2 CLI", { failure }))

          return setup.cli
        })

        return start(cli, shouldRetryEnsure(setup.version, message) ? setup.cli.version : setup.version)
      }),
    // Without this, a rejection becomes Effect's "An error occurred in Effect.tryPromise", and the reason the
    // service failed — a crashed process, a locked binary, its stderr — never reaches the user's error page.
    catch: (error) => (error instanceof Error ? error : new Error(String(error))),
  })

  const ready = yield* adopt(setup, service, false)

  // Only packaged and isolated builds run a staged copy; any other binary sits in the source tree.
  // Keep the stage that was actually launched and every identity of the running server's version, so an adopted or
  // repaired server stays on disk. This runs only once `Service.ensure` settled which server runs, never for a probed
  // one it may still replace.
  if (mode === "initial" && (app.isPackaged || setup.isolated) && launched.binary && ready.runningVersion)
    runFork(
      cleanStages(launched.binary, { keep: keptStages(ready.runningVersion) }).pipe(
        Effect.catch((error) => Effect.logError("failed to clean staged v2 CLIs", { error })),
      ),
    )

  return ready.credentials
})

const prepare = Effect.fn("BackgroundService.prepare")(function* (mode: BackgroundServiceMachine.ConnectMode) {
  yield* Effect.logInfo("starting v2 background service")
  const desktopCli = yield* DesktopCli.Service
  const isolated = !app.isPackaged && process.env.VULKARA_DESKTOP_ISOLATED_SERVER === "1"
  const cli = yield* desktopCli.resolve
  const version = serviceVersion({ channel: CHANNEL, isolated, mode, version: cli.version })

  if (isolated) process.env.XDG_STATE_HOME = app.getPath("userData")
  const client = yield* Effect.promise(() => import("@vulkara/client/service"))

  // The service registers under its channel's file name, so a client that reads the default one only finds a
  // release-channel service. A source build of the CLI runs the `local` channel while this app reports `dev`, and
  // only that unstaged pair should ever ask for the local file: a packaged app always bundles its own channel.
  const channel = !app.isPackaged && process.env.VULKARA_DESKTOP_SERVER_CHANNEL === "local" ? "local" : CHANNEL
  const file = client.fallback(channel)

  return { cli, client, file, isolated, version }
})

const adopt = Effect.fn("BackgroundService.adopt")(function* (
  setup: Effect.Success<ReturnType<typeof prepare>>,
  service: Endpoint,
  probed: boolean,
) {
  const fs = yield* FileSystem.FileSystem

  if (service.auth?.type !== "basic") throw new Error("V2 CLI background service did not provide authentication")
  const url = new URL(service.url)

  if (url.hostname === "0.0.0.0") url.hostname = "127.0.0.1"

  const runningVersion = yield* fs.readFileString(setup.file ?? setup.client.fallback()).pipe(
    Effect.map(
      (text) =>
        Option.getOrUndefined(Schema.decodeUnknownOption(Schema.fromJsonString(RegisteredService))(text))?.version,
    ),
    Effect.orElseSucceed(() => undefined),
  )

  yield* Effect.logInfo("v2 CLI background service ready", {
    version: setup.version,
    runningVersion,
    probed,
    ...endpoint(url.origin),
  })

  // The embedding server is spawned inside the sidecar by MemoryService, so it may still be loading
  // when the HTTP endpoint answers. Keep watching for a bounded window and make a failure loud: a
  // client that runs without a vector channel must not look healthy.
  yield* Effect.forkDetach(
    Effect.gen(function* () {
      const embeddingUrl = resolveServerUrl()
      const deadline = Date.now() + 30_000

      while (Date.now() < deadline) {
        if (yield* Effect.promise(() => probeServer(embeddingUrl, 2_000))) {
          yield* Effect.logInfo("embedding server ready", { url: embeddingUrl })

          return
        }

        yield* Effect.sleep("1 second")
      }

      yield* Effect.logError(
        "embedding server never became reachable; memory and knowledge stay on the lexical channel",
        { url: embeddingUrl },
      )
    }),
  )

  return {
    credentials: { url: url.origin, password: service.auth.password } satisfies SidecarCredentials.Data,
    runningVersion,
  }
})

/** Stops a stray service this launch identified by its own port report: SIGTERM, then SIGKILL if it outlives it. */
async function stopService(pid: number) {
  const running = () => {
    try {
      process.kill(pid, 0)

      return true
    } catch {
      return false
    }
  }

  const signal = (name: NodeJS.Signals) => {
    try {
      process.kill(pid, name)
    } catch {
      // Already gone is the outcome this waits for.
    }
  }

  signal("SIGTERM")

  for (let attempt = 0; attempt < 40; attempt++) {
    if (!running()) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }

  signal("SIGKILL")

  for (let attempt = 0; attempt < 20; attempt++) {
    if (!running()) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

function endpoint(url: string | undefined) {
  if (!url || !URL.canParse(url)) return {}
  const parsed = new URL(url)

  return { url, hostname: parsed.hostname, port: parsed.port }
}
