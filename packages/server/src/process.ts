export * as ServerProcess from "./process"

import { heapStats } from "bun:jsc"
import { NodeHttpServer } from "@effect/platform-node"
import { Bus } from "@vulkara/kernel/bus"
import { Embedding } from "@vulkara/kernel/embedding"
import { SessionRestart } from "@vulkara/kernel/session/execution/restart"
import { Fleet } from "./fleet/fleet"
import { Schedule } from "@vulkara/kernel/schedule"
import { InstallationEvent } from "@vulkara/schema/installation-event"
import { hasPtyConnectTicketURL } from "@vulkara/protocol/groups/pty"
import { hasPersistentPtyConnectTicketURL } from "@vulkara/protocol/groups/persistent-pty"
import { hasMcpClientTicketURL } from "@vulkara/protocol/groups/mcp"
import { isPairingConnectURL } from "@vulkara/protocol/groups/server"
import { Global } from "@vulkara/util/global"
import { Cause, Context, Effect, Exit, Latch, Layer, Option, Ref, Scope, Tracer } from "effect"
import { HttpMiddleware, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { NetAddress } from "effect/net"
import { createServer } from "node:http"
import { ServerAuth } from "./auth"
import { isAllowedCorsOrigin } from "./cors"
import { makeTracer } from "./diagnostics/spans"
import { authorizedRequest, unauthorizedResponse } from "./middleware/authorization"
import { requestTrace, withoutParentSpan } from "./request-tracing"
import { createRoutes } from "./routes"
import { ServerInfo } from "./server-info"
import { Status } from "./service-status"
import type { ServerOptions } from "./options"

export interface Lifecycle<E = never, R = never> {
  readonly onListen: (
    address: NetAddress.SocketAddress,
    shutdown: Effect.Effect<void>,
  ) => Effect.Effect<Effect.Effect<void>, E, R>
}

type App = Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  unknown,
  HttpServerRequest.HttpServerRequest | Scope.Scope
>

export type Transform = (app: App) => App

const requestLogger = HttpMiddleware.make((app) =>
  requestTrace(
    HttpMiddleware.logger(
      Effect.tap(app, (response) =>
        response.status < 400 ? HttpMiddleware.withLoggerDisabled(Effect.void) : Effect.void,
      ),
    ),
  ),
)

export const start = Effect.fn("ServerProcess.start")(function* <E, R>(
  options: ServerOptions,
  lifecycle?: Lifecycle<E, R>,
  transform?: Transform,
  remoteURLs?: () => ReadonlyArray<string>,
) {
  const password = options.password
  if (!password) return yield* Effect.fail(new Error("Missing server password"))
  const hostname = options.hostname ?? "127.0.0.1"
  const port = Option.fromNullishOr(options.port)
  const shutdown = yield* Latch.make()
  const status = yield* Status.make()
  const bound = yield* listen({ hostname, port })

  // The embedding runtime is a resident 100+ MB sidecar, so it starts with the API instead of on the
  // first retrieval: a client that boots and idles must still have a warm model. Configurations with
  // no runtime resolve to undefined, and the lexical channel keeps working; both states are logged
  // once here instead of failing silently on every later request.
  yield* Effect.forkDetach(
    Effect.gen(function* () {
      const ready = yield* Effect.promise(() => Embedding.ensureEmbedder())
      if (ready === undefined)
        yield* Effect.logInfo("embedding runtime not configured; memory and knowledge stay lexical")
      else yield* Effect.logInfo("embedding runtime ready", { dimensions: ready.embedder.dimensions })
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logError("embedding runtime failed to start; memory and knowledge stay lexical", {
          cause: Cause.pretty(cause),
        }),
      ),
    ),
  )
  const localURLs = () => {
    const address = bound.server.address()
    if (address === null || typeof address === "string") return []
    const host = address.family === "IPv6" ? `[${address.address}]` : address.address
    return ServerInfo.connectionURLs(`http://${host}:${address.port}`, hostname)
  }
  const urls = () => [...localURLs(), ...(remoteURLs?.() ?? [])]
  const application = yield* Ref.make(Option.none<App>())
  const app = dispatch(password, status, application, options.app?.version ?? "unknown", urls, Global.Path.tmp)
  // Keep the tracer that is already active (the OTel layer, when one is configured) and record a copy
  // of every span into this process's own buffer, which `diagnostics.server` serves.
  const tracer = makeTracer(yield* Effect.service(Tracer.Tracer))
  // Request fibers may continue inbound trace context, but must not inherit the server startup parent.
  yield* bound.http
    .serve(
      (transform ? transform(app) : app).pipe(
        HttpMiddleware.compression(),
        HttpMiddleware.cors({ allowedOrigins: (origin) => isAllowedCorsOrigin(origin, options), maxAge: 86_400 }),
      ),
      requestLogger,
    )
    .pipe(Effect.provide(NodeHttpServer.layerHttpServices), withoutParentSpan, Effect.withTracer(tracer))
  if (lifecycle)
    yield* lifecycle.onListen(bound.http.address, shutdown.open.pipe(Effect.asVoid)).pipe(
      Effect.flatMap((cleanup) =>
        Effect.addFinalizer(() => Scope.close(bound.scope, Exit.void).pipe(Effect.andThen(cleanup))),
      ),
      Effect.uninterruptible,
    )

  const parentScope = yield* Scope.Scope
  const applicationScope = yield* Scope.fork(parentScope)
  yield* Effect.addFinalizer(() =>
    status.beginStopping.pipe(
      Effect.andThen(Ref.set(application, Option.none())),
      Effect.andThen(Effect.sync(() => bound.server.closeAllConnections())),
    ),
  )

  // Built without the startup span: route handlers and background fibers capture this context, and would
  // otherwise nest every request and session turn for the life of the process under one trace.
  const boot = Effect.gen(function* () {
    const context = yield* Layer.buildWithScope(
      createRoutes(
        {
          ...options,
          password,
        },
        urls,
      ).pipe(Layer.provideMerge(NodeHttpServer.layerHttpServices)),
      applicationScope,
    )
    if (lifecycle) {
      yield* installRestartContinuity(Context.get(context, SessionRestart.Service)).pipe(
        Effect.provideService(Scope.Scope, applicationScope),
      )
    }
    // Schedules fire from any server process (`service`, `vulkara serve`, or `--standalone`); the table holds all their state.
    yield* Effect.forkIn(Context.get(context, Schedule.Service).run, applicationScope)
    // Fleet membership lives with the server process: the import needs the Session database, and the heartbeat must not
    // stop because a window was minimized.
    yield* Effect.forkIn(Context.get(context, Fleet.Service).run, applicationScope)
    yield* Effect.forkIn(trimHeap, applicationScope)
    yield* Ref.set(application, Option.some(Context.get(context, HttpRouter.HttpRouter).asHttpEffect()))
    yield* status.ready
    const bus = Context.get(context, Bus.Service)
    return {
      address: bound.http.address,
      shutdown: shutdown.await,
      updateAvailable: (version: string) =>
        bus.publish(InstallationEvent.UpdateAvailable, { version }).pipe(Effect.asVoid),
      updated: (version: string) => bus.publish(InstallationEvent.Updated, { version }).pipe(Effect.asVoid),
    }
  }).pipe(
    withoutParentSpan,
    // Background fibers forked from boot (schedules, resumed drains) inherit the recording tracer.
    Effect.withTracer(tracer),
    Effect.catchCause((cause) => {
      if (!lifecycle || Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause)
      return status.fail.pipe(
        Effect.andThen(
          Scope.close(applicationScope, Exit.failCause(cause)).pipe(
            Effect.catchCause((cleanupCause) =>
              Effect.logError("failed to clean up background service boot", { cause: cleanupCause }),
            ),
          ),
        ),
        Effect.andThen(Effect.logError("background service boot failed", { cause })),
        Effect.andThen(Effect.never),
      )
    }),
  )
  if (!lifecycle) return yield* boot
  return yield* Effect.raceFirst(boot, shutdown.await.pipe(Effect.andThen(Effect.interrupt)))
})

function listen(options: { readonly hostname: string; readonly port: Option.Option<number> }) {
  if (Option.isSome(options.port)) return bind(options.hostname, options.port.value)
  const next = (port: number): ReturnType<typeof bind> =>
    bind(options.hostname, port).pipe(
      Effect.catch((error) => (port < 65_535 && addressInUse(error) ? next(port + 1) : Effect.fail(error))),
    )
  return next(4096)
}

function bind(hostname: string, port: number) {
  return Effect.gen(function* () {
    const parentScope = yield* Scope.Scope
    const serverScope = yield* Scope.fork(parentScope)
    const server = createServer()
    return yield* Effect.gen(function* () {
      const http = yield* NodeHttpServer.make(() => server, { port, host: hostname })
      yield* Effect.addFinalizer(() => Effect.sync(() => server.closeAllConnections()))
      return { http, server, scope: serverScope }
    }).pipe(
      Effect.provideService(Scope.Scope, serverScope),
      Effect.onError((cause) => Scope.close(serverScope, Exit.failCause(cause))),
    )
  })
}

function addressInUse(error: unknown) {
  if (typeof error !== "object" || error === null || !("cause" in error)) return false
  const cause = error.cause
  return typeof cause === "object" && cause !== null && "code" in cause && cause.code === "EADDRINUSE"
}

function dispatch(
  password: string,
  status: Status.Interface,
  application: Ref.Ref<Option.Option<App>>,
  version: string,
  urls: () => ReadonlyArray<string>,
  tmp: string,
): App {
  const auth = ServerAuth.Config.of({ password: Option.some(password), username: "vulkara" })
  return Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const url = new URL(request.url, "http://localhost")
    const state = yield* status.current
    const app = yield* Ref.get(application)
    const ready = state.type === "ready" && Option.isSome(app)
    if (request.method === "GET" && url.pathname === "/api/info" && !ready) {
      if (!(yield* authorizedRequest(request, auth))) return unauthorizedResponse(request)
      return yield* infoResponse(status, version, urls, tmp)
    }
    if (
      !isPairingConnectURL(url) &&
      (!ready ||
        (!hasPtyConnectTicketURL(url) && !hasPersistentPtyConnectTicketURL(url) && !hasMcpClientTicketURL(url))) &&
      !(yield* authorizedRequest(request, auth))
    )
      return unauthorizedResponse(request)
    if (ready) return yield* app.value
    return unavailable(state)
  })
}

const infoResponse = Effect.fnUntraced(function* (
  status: Status.Interface,
  version: string,
  urls: () => ReadonlyArray<string>,
  tmp: string,
) {
  const state = yield* status.current
  return HttpServerResponse.jsonUnsafe(
    { version, pid: process.pid, urls: urls(), paths: { tmp } },
    {
      status: state.type === "ready" ? 200 : state.type === "failed" ? 500 : 503,
      headers: state.type === "starting" || state.type === "stopping" ? { "retry-after": "1" } : undefined,
    },
  )
})

function unavailable(status: Status.State) {
  if (status.type === "failed")
    return HttpServerResponse.jsonUnsafe(
      {
        code: "service_failed",
        message: "The background service could not start.",
        action: "Run `vulkara service restart` after checking the service logs.",
      },
      { status: 503 },
    )
  return HttpServerResponse.jsonUnsafe(
    { code: status.type === "stopping" ? "service_stopping" : "service_starting" },
    { status: 503, headers: { "retry-after": "1" } },
  )
}

const HEAP_CHECK_INTERVAL = "60 seconds"
const HEAP_SHRINK_GROWTH = 32 * 1024 * 1024
const HEAP_SHRINK_FLOOR = 48 * 1024 * 1024

/**
 * Bun's JSC heap keeps its capacity near the high-water mark, so one burst of large temporary objects
 * (a heap snapshot, catalog normalization, a long session history) leaves the service resident at that
 * peak long after the garbage became unreachable. Collect once a minute only when capacity has grown
 * 32 MB past the capacity left by the previous collection, or 48 MB past its live set. The first
 * collection records that baseline after the boot burst.
 */
const trimHeap = Effect.gen(function* () {
  let capacity = 0
  let live = 0
  while (true) {
    yield* Effect.sleep(HEAP_CHECK_INTERVAL)
    const before = heapStats()
    if (before.heapCapacity <= Math.max(capacity + HEAP_SHRINK_GROWTH, live + HEAP_SHRINK_FLOOR)) continue
    Bun.gc(true)
    const after = heapStats()
    capacity = after.heapCapacity
    live = after.heapSize
    yield* Effect.logInfo("trimmed server heap", {
      capacityMB: Math.round(before.heapCapacity / 1024 / 1024),
      liveMB: Math.round(after.heapSize / 1024 / 1024),
      capacityAfterMB: Math.round(after.heapCapacity / 1024 / 1024),
    })
  }
})

/**
 * The managed server owns restart continuity: at boot it resumes Sessions whose execution claim was
 * never released. Claims are written when execution starts (see SessionExecution), so recovery covers
 * graceful restarts and unclean deaths alike — no shutdown hook participates.
 */
const installRestartContinuity = Effect.fnUntraced(function* (restart: SessionRestart.Interface) {
  yield* Effect.forkScoped(restart.resumeSuspendedSessions)
})
