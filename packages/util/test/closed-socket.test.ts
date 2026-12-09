import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http"
import { retryClosedSocket } from "../src/effect/app-node-platform.js"

/** The error Bun raises when it reuses a pooled socket the remote end already closed. */
const closedSocket = (request: HttpClientRequest) =>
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

type HttpClientRequest = Parameters<HttpClient.HttpClient["execute"]>[0]

describe("retryClosedSocket", () => {
  test("reissues the request once when the pooled socket was closed", async () => {
    let attempts = 0
    const client = retryClosedSocket(
      HttpClient.make((request) => {
        attempts += 1
        if (attempts === 1) return Effect.fail(closedSocket(request))
        return Effect.succeed(HttpClientResponse.fromWeb(request, new Response("ok")))
      }),
    )

    const response = await Effect.runPromise(client.get("https://example.com/catalog.json"))

    expect(await Effect.runPromise(response.text)).toBe("ok")
    expect(attempts).toBe(2)
  })

  test("leaves other transport failures alone", async () => {
    let attempts = 0
    const client = retryClosedSocket(
      HttpClient.make((request) => {
        attempts += 1
        return Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, cause: new Error("fetch failed") }),
          }),
        )
      }),
    )

    const result = await Effect.runPromise(Effect.result(client.get("https://example.com/catalog.json")))

    expect(result._tag).toBe("Failure")
    expect(attempts).toBe(1)
  })
})
