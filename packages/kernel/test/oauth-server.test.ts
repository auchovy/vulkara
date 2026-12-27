import { expect } from "bun:test"
import { OauthCallbackServer } from "@vulkara/kernel/oauth/server"
import { Deferred, Effect, Exit, Fiber, Scope } from "effect"
import { it } from "./lib/effect"

const reachable = (port: number) =>
  Effect.promise(() =>
    fetch(`http://127.0.0.1:${port}/`).then(
      () => true,
      () => false,
    ),
  )

it.live("closes the listener when the scope ends and leaves no dangling error listeners", () =>
  Effect.gen(function* () {
    const scope = yield* Scope.make()
    const server = yield* OauthCallbackServer.acquire((_request, response) => {
      response.writeHead(200, { "Content-Type": "text/plain" }).end("ok")
    }).pipe(Scope.provide(scope))
    const port = yield* OauthCallbackServer.listen(server, { host: "127.0.0.1", port: 0 }).pipe(
      Scope.provide(scope),
    )
    expect(server.listening).toBe(true)
    expect(server.listenerCount("error")).toBe(0)
    expect(yield* Effect.promise(() => fetch(`http://127.0.0.1:${port}/`).then((response) => response.text()))).toBe(
      "ok",
    )

    yield* Scope.close(scope, Exit.void)
    expect(server.listening).toBe(false)
    expect(yield* reachable(port)).toBe(false)
  }),
)

it.live("maps listen failures and releases the server when listening never succeeds", () =>
  Effect.gen(function* () {
    const firstScope = yield* Scope.make()
    const first = yield* OauthCallbackServer.acquire((_request, response) => {
      response.writeHead(200).end("first")
    }).pipe(Scope.provide(firstScope))
    const port = yield* OauthCallbackServer.listen(first, { host: "127.0.0.1", port: 0 }).pipe(
      Scope.provide(firstScope),
    )

    const secondScope = yield* Scope.make()
    const second = yield* OauthCallbackServer.acquire((_request, response) => {
      response.writeHead(200).end("second")
    }).pipe(Scope.provide(secondScope))
    const error = yield* OauthCallbackServer.listen(second, {
      host: "127.0.0.1",
      port,
      mapError: (cause) => new Error(`mapped: ${cause.message}`),
    }).pipe(Scope.provide(secondScope), Effect.flip)
    expect(error.message).toStartWith("mapped:")
    expect(second.listening).toBe(false)
    expect(second.listenerCount("error")).toBe(0)
    yield* Scope.close(secondScope, Exit.void)

    expect(yield* Effect.promise(() => fetch(`http://127.0.0.1:${port}/`).then((response) => response.text()))).toBe(
      "first",
    )
    yield* Scope.close(firstScope, Exit.void)
  }),
)

it.live("lets an in-flight response finish before closing the listener", () =>
  Effect.gen(function* () {
    const scope = yield* Scope.make()
    const received = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()
    const server = yield* OauthCallbackServer.acquire((_request, response) => {
      Effect.runFork(
        Deferred.succeed(received, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.andThen(Effect.sync(() => response.writeHead(200, { "Content-Type": "text/plain" }).end("partial"))),
        ),
      )
    }).pipe(Scope.provide(scope))
    const port = yield* OauthCallbackServer.listen(server, { host: "127.0.0.1", port: 0 }).pipe(
      Scope.provide(scope),
    )

    const pending = yield* Effect.forkChild(
      Effect.promise(() => fetch(`http://127.0.0.1:${port}/`).then((response) => response.text())),
      { startImmediately: true },
    )
    yield* Deferred.await(received)

    yield* Scope.close(scope, Exit.void)
    yield* Deferred.succeed(release, undefined)
    expect(yield* Fiber.join(pending).pipe(Effect.timeout("2 seconds"))).toBe("partial")
    expect(server.listening).toBe(false)
  }),
)

it.live("force-closes connections that keep a callback response pending", () =>
  Effect.gen(function* () {
    const scope = yield* Scope.make()
    const server = yield* OauthCallbackServer.acquire((_request, response) => {
      response.writeHead(200, { "Content-Type": "text/plain" })
      response.write("partial")
    }).pipe(Scope.provide(scope))
    const port = yield* OauthCallbackServer.listen(server, { host: "127.0.0.1", port: 0 }).pipe(
      Scope.provide(scope),
    )

    const response = yield* Effect.promise(() => fetch(`http://127.0.0.1:${port}/`))
    const reader = response.body!.getReader()
    expect((yield* Effect.promise(() => reader.read())).done).toBe(false)
    const pending = yield* Effect.forkChild(
      Effect.promise(() => reader.read().then(
        (chunk) => chunk.done,
        () => true,
      )),
      { startImmediately: true },
    )
    yield* Effect.yieldNow

    OauthCallbackServer.close(server, true)
    expect(yield* Fiber.join(pending).pipe(Effect.timeout("2 seconds"))).toBe(true)
    yield* Scope.close(scope, Exit.void)
  }),
)
