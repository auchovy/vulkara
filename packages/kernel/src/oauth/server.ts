export * as OauthCallbackServer from "./server.js"

import type { IncomingMessage, Server, ServerResponse } from "node:http"
import { Effect, Exit } from "effect"

export type Handler = (request: IncomingMessage, response: ServerResponse) => void

/**
 * 关闭回调服务；未开始监听的 server 也能安全关闭。server.close() 会停止监听并关闭空闲 keep-alive 连接，
 * 同时让正在写回的回调响应完成；失败或中断时才强制断开挂起的连接。
 */
export const close = (server: Server, force = false) => {
  server.close()
  if (force) server.closeAllConnections()
}

/**
 * 创建由作用域托管的 OAuth 回调 HTTP 服务。清理在监听前注册，监听失败、缺地址、取消或中断都会关闭监听
 * 套接字与连接；node:http 延迟加载，workerd 等没有 loopback listener 的运行时不会求值它。
 */
export const acquire = (handler: Handler) =>
  Effect.acquireRelease(
    Effect.promise(() => import("node:http")).pipe(Effect.map(({ createServer }) => createServer(handler))),
    (server, exit) => Effect.sync(() => close(server, Exit.isFailure(exit))),
  )

export const listen = (
  server: Server,
  input: {
    readonly host: string
    readonly port: number
    readonly mapError?: (error: Error) => Error
  },
): Effect.Effect<number, Error> =>
  Effect.callback<number, Error>((resume) => {
    const mapError = input.mapError ?? ((error: Error) => error)
    let settled = false
    const onError = (error: Error) => settle(Effect.fail(mapError(error)))
    const onListening = () => {
      const address = server.address()
      if (!address || typeof address === "string")
        return settle(Effect.fail(new Error("Missing OAuth callback port")))
      settle(Effect.succeed(address.port))
    }
    const cleanup = () => {
      server.off("error", onError)
      server.off("listening", onListening)
    }
    const settle = (result: Effect.Effect<number, Error>) => {
      if (settled) return
      settled = true
      cleanup()
      resume(result)
    }
    server.once("error", onError)
    server.once("listening", onListening)
    try {
      server.listen(input.port, input.host)
    } catch (error) {
      settle(Effect.fail(mapError(error instanceof Error ? error : new Error(String(error)))))
    }
    return Effect.sync(cleanup)
  })
