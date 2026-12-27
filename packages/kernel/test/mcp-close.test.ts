import { expect } from "bun:test"
import { McpClose } from "@vulkara/kernel/mcp/close"
import { Effect, Fiber } from "effect"
import { TestClock } from "effect/testing"
import { it } from "./lib/effect"

it.effect("shares one underlying close across duplicate and concurrent calls", () =>
  Effect.gen(function* () {
    let calls = 0
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const transport = {
      close: () => {
        calls++
        return gate
      },
    }

    const first = yield* Effect.forkChild(McpClose.close(transport), { startImmediately: true })
    const second = yield* Effect.forkChild(McpClose.close(transport), { startImmediately: true })
    yield* Effect.yieldNow
    expect(calls).toBe(1)

    release()
    yield* Fiber.join(first)
    yield* Fiber.join(second)
    yield* McpClose.close(transport)
    expect(calls).toBe(1)
  }),
)

it.effect("swallows rejected and synchronous close failures", () =>
  Effect.gen(function* () {
    let calls = 0
    const rejecting = {
      close: () => {
        calls++
        return Promise.reject(new Error("already closed"))
      },
    }
    yield* McpClose.close(rejecting)
    yield* McpClose.close(rejecting)
    expect(calls).toBe(1)

    const throwing = {
      close: (): Promise<void> => {
        throw new Error("close failed")
      },
    }
    yield* McpClose.close(throwing)
  }),
)

it.effect("stops waiting for a close that never settles", () =>
  Effect.gen(function* () {
    let calls = 0
    const stuck = {
      close: () => {
        calls++
        return new Promise<void>(() => {})
      },
    }

    const fiber = yield* Effect.forkChild(McpClose.close(stuck), { startImmediately: true })
    yield* Effect.yieldNow
    expect(calls).toBe(1)

    yield* TestClock.adjust("5 seconds")
    yield* Fiber.join(fiber)
  }),
)
