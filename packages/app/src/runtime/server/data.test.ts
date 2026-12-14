import { expect, test } from "bun:test"
import type { SessionInfo } from "@vulkara/client/promise"
import { createSessionMutations } from "./data"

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
