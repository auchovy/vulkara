import { LLMClient, RequestExecutor } from "@vulkara/ai/route"
import { Effect, Layer } from "effect"
import { FetchHttpClient, HttpClient } from "effect/http"
import { Socket } from "effect/socket"
import { makeGlobalNode } from "@vulkara/util/effect/app-node"
import { httpClient, retryClosedSocket } from "@vulkara/util/effect/app-node-platform"
import { WebSocketConstructor } from "./websocket-constructor.js"

// Bun's fetch ends a request after five quiet minutes, before provider routes' own header and chunk timeouts.
// LLM traffic is also the one place a stale pooled socket surfaces as a failed model call: the request is a POST,
// so Bun's own idempotent retry leaves it alone. The failure is the reused socket being rejected before any
// response header exists, so one retry gets a fresh connection; a stream that dies mid-read is not retried. Other
// callers of `httpClient` (catalog sync, skill discovery, downloads) keep the single attempt.
const llmTransport = Layer.effect(
  HttpClient.HttpClient,
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    return retryClosedSocket(
      HttpClient.transformResponse(
        client,
        Effect.provideService(FetchHttpClient.RequestInit, { timeout: false } as BunFetchRequestInit),
      ),
    )
  }),
)

export const requestExecutor = makeGlobalNode({
  service: RequestExecutor.Service,
  layer: RequestExecutor.layer.pipe(Layer.provide(llmTransport)),
  deps: [httpClient],
})

export const llmClient = makeGlobalNode({ service: LLMClient.Service, layer: LLMClient.layer, deps: [requestExecutor] })

export const webSocketConstructor = makeGlobalNode({
  service: Socket.WebSocketConstructor,
  layer: WebSocketConstructor.layer,
  deps: [],
})

export * as LayerNodePlatform from "./app-node-platform.js"
