import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test"
import { createRootWatchers, type WatchHandle } from "./watch"

type FakeWatcher = WatchHandle & {
  closed: boolean
  emit(event: string, ...args: Array<unknown>): void
}

function fakeWatcher(): FakeWatcher {
  const listeners = new Map<string, Array<(...args: Array<unknown>) => void>>()

  const watcher: FakeWatcher = {
    closed: false,
    close() {
      watcher.closed = true
    },
    on(event, listener) {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)

      return watcher
    },
    emit(event, ...args) {
      for (const listener of [...(listeners.get(event) ?? [])]) listener(...args)
    },
  }

  return watcher
}

beforeEach(() => jest.useFakeTimers())

afterEach(() => {
  jest.clearAllTimers()
  jest.useRealTimers()
})

describe("knowledge root watchers", () => {
  test("rebinds a failed root with backoff and routes changes only from the live handle", () => {
    const opened: Array<FakeWatcher> = []
    let changes = 0

    const watchers = createRootWatchers((_root, onChange) => {
      const watcher = fakeWatcher()
      watcher.on("change", onChange)
      opened.push(watcher)

      return watcher
    })

    watchers.sync("lib", ["/docs"], () => {
      changes++
    })
    expect(opened).toHaveLength(1)

    opened[0].emit("change")
    expect(changes).toBe(1)

    // 监视器失效时关闭旧句柄并按一秒退避重绑，旧句柄之后的事件不能再触发扫描。
    opened[0].emit("error", new Error("gone"))
    expect(opened[0].closed).toBe(true)
    opened[0].emit("change")
    expect(changes).toBe(1)

    jest.advanceTimersByTime(999)
    expect(opened).toHaveLength(1)
    jest.advanceTimersByTime(1)
    expect(opened).toHaveLength(2)

    opened[1].emit("change")
    expect(changes).toBe(2)

    // 底层主动关闭也按失效处理，重新绑定后新句柄继续工作。
    opened[1].emit("close")
    jest.advanceTimersByTime(999)
    expect(opened).toHaveLength(2)
    jest.advanceTimersByTime(1)
    expect(opened).toHaveLength(3)

    opened[2].emit("change")
    expect(changes).toBe(3)
    watchers.close()
  })

  test("doubles the retry delay after repeated failures", () => {
    let attempts = 0
    const opened: Array<FakeWatcher> = []

    const watchers = createRootWatchers((_root, onChange) => {
      attempts++

      if (attempts <= 2) throw new Error("temporarily missing")
      const watcher = fakeWatcher()
      watcher.on("change", onChange)
      opened.push(watcher)

      return watcher
    })

    watchers.sync("lib", ["/docs"], () => {})
    expect(attempts).toBe(1)

    jest.advanceTimersByTime(999)
    expect(attempts).toBe(1)
    jest.advanceTimersByTime(1)
    expect(attempts).toBe(2)

    // 第二次失败后等待翻倍到两秒，不能让每次失败都高频重试。
    jest.advanceTimersByTime(1999)
    expect(attempts).toBe(2)
    jest.advanceTimersByTime(1)
    expect(attempts).toBe(3)
    expect(opened).toHaveLength(1)

    watchers.close()
  })

  test("removing one root closes only its handle, and close cancels all retries", () => {
    const byRoot = new Map<string, FakeWatcher>()
    let opens = 0

    const watchers = createRootWatchers((root, onChange) => {
      opens++
      const watcher = fakeWatcher()
      watcher.on("change", onChange)
      byRoot.set(root, watcher)

      return watcher
    })

    watchers.sync("lib", ["/one", "/two"], () => {})
    expect(opens).toBe(2)

    watchers.sync("lib", ["/two"], () => {})
    expect(byRoot.get("/one")?.closed).toBe(true)
    expect(byRoot.get("/two")?.closed).toBe(false)

    byRoot.get("/two")?.emit("error", new Error("lost"))
    watchers.close()
    watchers.close()
    watchers.sync("lib", ["/three"], () => {})
    jest.advanceTimersByTime(30_000)
    expect(opens).toBe(2)
  })

  test("stops in-flight watchers when their library is removed", () => {
    const opened: Array<FakeWatcher> = []
    let changes = 0

    const watchers = createRootWatchers((_root, onChange) => {
      const watcher = fakeWatcher()
      watcher.on("change", onChange)
      opened.push(watcher)

      return watcher
    })

    watchers.sync("lib", ["/docs"], () => {
      changes++
    })
    watchers.stopLibrary("lib")
    expect(opened[0].closed).toBe(true)
    opened[0].emit("change")
    expect(changes).toBe(0)
    watchers.close()
  })
})
