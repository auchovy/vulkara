// Deep imports: the @effect/platform-node barrel eagerly pulls in undici,
// ioredis, and node:sqlite, which runtimes such as workerd cannot load.
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import * as NodePath from "@effect/platform-node/NodePath"
import { Effect, FileSystem, Layer, Path, Schedule } from "effect"
import { FetchHttpClient, HttpClient, HttpClientError } from "effect/http"
import { makeGlobalNode } from "./app-node.js"

export const filesystem = makeGlobalNode({ service: FileSystem.FileSystem, layer: NodeFileSystem.layer, deps: [] })
export const path = makeGlobalNode({ service: Path.Path, layer: NodePath.layer, deps: [] })
// `RequestInfo | URL`, spelled out because not every runtime declares `RequestInfo` globally.
export type Fetch = (input: Request | string | URL, init?: RequestInit) => Promise<Response>
/**
 * The fetch behind `httpClient`, AI SDK providers and remote MCP servers: `fetch` when given, so an embedder can route requests through
 * e.g. a Service Binding, otherwise the `FetchHttpClient.Fetch` in scope when the graph is built.
 */
export const fetchLayer = (fetch?: Fetch) =>
  Layer.effect(
    FetchHttpClient.Fetch,
    Effect.gen(function* () {
      // Bun's `typeof fetch` adds `preconnect`, which nothing here calls.
      return fetch ? (fetch as typeof globalThis.fetch) : yield* FetchHttpClient.Fetch
    }),
  )
export const httpFetch = makeGlobalNode({ service: FetchHttpClient.Fetch, layer: fetchLayer(), deps: [] })

// Bun keeps HTTP/1.1 connections alive and reuses them without checking that the remote end still has the socket
// open. After an idle gap the server (or a proxy in front of it) has closed the connection, the next request is
// written into it and fails before any response header arrives: `ECONNRESET` or `ConnectionClosed: The socket
// connection was closed unexpectedly. For more information, pass `verbose: true` ...` (oven-sh/bun#9881, still open).
// Nothing reached the provider, so a fresh connection is safe; only that request-phase failure is retried once,
// and a body that dies while being read still surfaces as an error instead of silently repeating the call.
const CLOSED_SOCKET_CODES = new Set(["ECONNRESET", "ConnectionClosed"])

export const isClosedSocket = (error: unknown) => {
  if (!HttpClientError.isHttpClientError(error) || error.reason._tag !== "TransportError") return false
  const cause = error.reason.cause
  if (!(cause instanceof Error)) return false
  const code = "code" in cause ? cause.code : undefined
  if (typeof code === "string" && CLOSED_SOCKET_CODES.has(code)) return true
  return /socket connection was closed unexpectedly/i.test(cause.message)
}

/** Reissue a request once when its pooled socket was already closed; the retry gets a fresh connection. */
export const retryClosedSocket = (client: HttpClient.HttpClient) =>
  HttpClient.retry(client, { times: 1, while: isClosedSocket, schedule: Schedule.spaced("200 millis") })

// Provided per request, so a caller's context can't swap `httpFetch` for another fetch.
export const httpClient = makeGlobalNode({
  service: HttpClient.HttpClient,
  layer: Layer.effect(
    HttpClient.HttpClient,
    Effect.gen(function* () {
      const fetch = yield* FetchHttpClient.Fetch
      const client = yield* HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer))
      return HttpClient.transformResponse(client, Effect.provideService(FetchHttpClient.Fetch, fetch))
    }),
  ),
  deps: [httpFetch],
})

export * as LayerNodePlatform from "./app-node-platform.js"
