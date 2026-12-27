import { expect, test } from "bun:test"
import { RequestExecutor } from "@vulkara/ai/route"
import { AppNodeBuilder } from "@vulkara/kernel/effect/app-node-builder"
import { httpClient } from "@vulkara/util/effect/app-node-platform"
import { Effect, Layer } from "effect"
import { HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http"
import { requestExecutor } from "../src/effect/app-node-platform.js"

/** The error Bun raises when it reuses a pooled socket the remote end already closed. */
const closedSocket = (request: HttpClientRequest.HttpClientRequest) =>
  new HttpClientError.HttpClientError({
    reason: new HttpClientError.TransportError({
      request,
      cause: Object.assign(
        new Error(
          "ECONNRESET: The socket connection was closed unexpectedly. For more information, pass `verbose: true` in the second argument to fetch()",
        ),
        { code: "ECONNRESET" },
      ),
    }),
  })

test("a model call reissues once when Bun reused a closed socket", async () => {
  let attempts = 0
  const transport = HttpClient.make((request) => {
    attempts += 1
    if (attempts === 1) return Effect.fail(closedSocket(request))
    return Effect.succeed(HttpClientResponse.fromWeb(request, new Response("ok")))
  })

  const body = await Effect.runPromise(
    Effect.gen(function* () {
      const executor = yield* RequestExecutor.Service
      const response = yield* executor.execute(HttpClientRequest.get("https://example.test/v1/chat/completions"))
      return yield* response.text
    }).pipe(
      Effect.provide(
        AppNodeBuilder.build(requestExecutor, [
          httpClient.replace(Layer.succeed(HttpClient.HttpClient, transport)),
        ]),
      ),
    ),
  )

  expect(body).toBe("ok")
  expect(attempts).toBe(2)
})
