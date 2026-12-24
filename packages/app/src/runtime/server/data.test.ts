import { expect, test } from "bun:test"
import type { Data } from "@vulkara/client/solid"
import type { SessionInfo } from "@vulkara/client/promise"
import { createRoot } from "solid-js"
import { createDesktopData, createSessionMutations } from "./data"

const session: SessionInfo = {
  id: "ses_test",
  projectID: "project",
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 0, updated: 0 },
  location: { directory: "/project" },
}

/** The removal cases below never trash, so the call under test stands in for `remove` alone. */
const mutationsFor = (remove: (sessionID: string) => Promise<void>) =>
  createSessionMutations({ remove, trash: async () => {} })

test("keeps a removed session hidden after its deletion event, for lists cached before it", async () => {
  const release = Promise.withResolvers<void>()
  const mutation = mutationsFor(async () => release.promise)

  const request = mutation.remove(session.id)
  expect(mutation.apply([session])).toEqual([])
  release.resolve()
  await request
  expect(mutation.apply([session])).toEqual([])

  mutation.deleted(session.id)
  expect(mutation.apply([session])).toEqual([])
})

test("hides a session another client deleted", () => {
  const mutation = mutationsFor(async () => {})
  mutation.deleted(session.id)
  expect(mutation.apply([session])).toEqual([])
})

test("rolls back a failed removal", async () => {
  const release = Promise.withResolvers<void>()

  const mutation = mutationsFor(async () => {
    await release.promise
    throw new Error("offline")
  })

  const request = mutation.remove(session.id)
  expect(mutation.apply([session])).toEqual([])
  release.resolve()
  await expect(request).rejects.toThrow("offline")
  expect(mutation.apply([session])).toEqual([session])
})

test("treats SessionNotFoundError on removal as already deleted", async () => {
  const mutation = mutationsFor(async () => {
    throw JSON.parse('{"_tag":"SessionNotFoundError","sessionID":"ses_test","message":"Session not found: ses_test"}')
  })

  await expect(mutation.remove(session.id)).resolves.toBeUndefined()
  expect(mutation.apply([session])).toEqual([])
})

test("keeps a trashed session hidden until it is restored", async () => {
  const mutation = createSessionMutations({ remove: async () => {}, trash: async () => {} })

  await mutation.trash(session.id)
  expect(mutation.apply([session])).toEqual([])

  mutation.restored(session.id)
  expect(mutation.apply([session])).toEqual([session])
})

type Listener = (event: { created: number; data: { sessionID: string; reason?: string } }) => void

const mountDesktop = (list: () => SessionInfo[]) => {
  const listeners = new Map<string, Listener[]>()

  const stub = {
    on(type: string, listener: Listener) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener])

      return () => {}
    },
    session: { list },
  }

  // SAFETY: createDesktopData reads only `on` and `session.list`; the rest of Data is never touched.
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- see SAFETY above
  const data = stub as unknown as Data

  const desktop = createRoot(() =>
    createDesktopData({
      data,
      remove: async () => {},
      trash: async () => {},
    }),
  )

  return {
    desktop,
    emit(type: string, event: { created: number; data: { sessionID: string; reason?: string } }) {
      listeners.get(type)?.forEach((listener) => listener(event))
    },
  }
}

test("advances a cached session's idle marker when its run finishes", () => {
  const { desktop, emit } = mountDesktop(() => [session])

  emit("session.execution.succeeded", { created: 100, data: { sessionID: session.id } })

  const [applied] = desktop.session.apply([session])
  expect(applied?.outcome).toBe("succeeded")
  expect(applied?.time).toEqual({ created: 0, updated: 100, idle: 100 })
})

test("keeps the idle marker ahead on repeated terminals within one millisecond", () => {
  const { desktop, emit } = mountDesktop(() => [session])

  emit("session.execution.succeeded", { created: 100, data: { sessionID: session.id } })
  emit("session.execution.failed", { created: 100, data: { sessionID: session.id } })

  expect(desktop.session.apply([session])[0]?.time.idle).toBe(101)
})

test("leaves a shutdown interruption and a newer snapshot untouched", () => {
  const { desktop, emit } = mountDesktop(() => [session])

  emit("session.execution.interrupted", { created: 100, data: { sessionID: session.id, reason: "shutdown" } })
  expect(desktop.session.apply([session])[0]).toBe(session)

  emit("session.execution.succeeded", { created: 100, data: { sessionID: session.id } })
  const newer: SessionInfo = { ...session, time: { ...session.time, idle: 150, updated: 150 } }
  expect(desktop.session.apply([newer])[0]).toBe(newer)
})
