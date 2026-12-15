export * as McpClose from "./close.js"

import { Duration, Effect } from "effect"

/** 关闭等待上限：覆盖 stdio 的优雅退出与强制终止窗口，卡死的 transport 也不会拖住作用域清理。 */
const CLOSE_TIMEOUT = Duration.seconds(5)

interface Closeable {
  close(): Promise<void>
}

const closing = new WeakMap<Closeable, Promise<void>>()

// 同一个资源只启动一次底层 close，后续调用共享同一个 Promise；同步抛错与 rejection 都归一为完成。
const closeOnce = (resource: Closeable) => {
  const existing = closing.get(resource)
  if (existing) return existing
  const invoke = resource.close.bind(resource)
  const pending = Promise.resolve()
    .then(invoke)
    .catch(() => undefined)
  closing.set(resource, pending)
  return pending
}

/** 有界、幂等的关闭：吞掉重复关闭、关闭错误与超时，永不失败，保证作用域清理继续执行。 */
export const close = (resource: Closeable) =>
  Effect.promise(() => closeOnce(resource)).pipe(Effect.timeoutOption(CLOSE_TIMEOUT), Effect.ignore)
