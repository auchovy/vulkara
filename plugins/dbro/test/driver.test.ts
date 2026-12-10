import { describe, expect, test } from "bun:test"
import { budget, Cancelled, Timeout, type Request } from "../src/driver.js"

function request(timeout = 0.05, signal?: AbortSignal): Request {
  return {
    connection: { host: "127.0.0.1", port: 1, user: "u", timeout },
    statement: "select 1",
    maxRows: 1,
    signal,
  }
}

describe("budget", () => {
  test("stops at the connection timeout", async () => {
    const started = Date.now()
    await expect(budget(request(), () => {}, () => new Promise(() => {}))).rejects.toBeInstanceOf(Timeout)
    expect(Date.now() - started).toBeLessThan(1_000)
  })

  test("honours the abort signal even when the driver ignores close", async () => {
    const controller = new AbortController()
    const running = budget(request(30, controller.signal), () => {}, () => new Promise(() => {}))
    controller.abort()
    await expect(running).rejects.toBeInstanceOf(Cancelled)
  })

  test("returns the work result before the deadline", async () => {
    await expect(budget(request(), () => {}, async () => "ok")).resolves.toBe("ok")
  })
})
