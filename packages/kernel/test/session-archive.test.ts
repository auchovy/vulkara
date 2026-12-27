import { describe, expect } from "bun:test"
import { Bus } from "@vulkara/kernel/bus"
import { Database } from "@vulkara/kernel/database/database"
import { AppNodeBuilder } from "@vulkara/kernel/effect/app-node-builder"
import { EventTable } from "@vulkara/kernel/event/sql"
import { Location } from "@vulkara/kernel/location"
import { Project } from "@vulkara/kernel/project"
import { AbsolutePath } from "@vulkara/kernel/schema"
import { Session } from "@vulkara/kernel/session"
import { SessionEvent } from "@vulkara/kernel/session/event"
import { SessionExecution } from "@vulkara/kernel/session/execution"
import { SessionProjector } from "@vulkara/kernel/session/projector"
import { SessionStore } from "@vulkara/kernel/session/store"
import { LayerNode } from "@vulkara/util/effect/layer-node"
import { Effect, Layer } from "effect"
import { eq } from "drizzle-orm"
import { SessionModelTransport } from "@vulkara/kernel/session/model-transport"
import { testEffect } from "./lib/effect"
import { globalProjectNode } from "./lib/project"

const running = new Set<Session.ID>()
const interrupted: Array<{ sessionID: Session.ID; resume?: boolean }> = []
const idled: Session.ID[] = []
// Archive must stop the run without asking for it back: `resume` is what the Stop button sets, and a sealed session
// has to stay sealed.
const execution = Layer.succeed(
  SessionExecution.Service,
  SessionExecution.Service.of({
    active: Effect.sync(() => new Set(running)),
    isActive: (sessionID) => Effect.sync(() => running.has(sessionID)),
    resume: (sessionID) =>
      Effect.sync(() => {
        running.add(sessionID)
      }),
    interrupt: (sessionID, options) =>
      Effect.sync(() => {
        interrupted.push({ sessionID, resume: options?.resume })
        return running.delete(sessionID)
      }),
    wake: (sessionID) =>
      Effect.sync(() => {
        running.add(sessionID)
      }),
    awaitIdle: (sessionID) => Effect.sync(() => idled.push(sessionID)),
  }),
)
const closed: Session.ID[] = []
const transport = Layer.succeed(
  SessionModelTransport.Service,
  SessionModelTransport.Service.of({
    bind: () => ({ execute: () => Effect.die("Unexpected WebSocket execution") }),
    close: (sessionID) => Effect.sync(() => closed.push(sessionID)),
    closeAll: Effect.void,
  }),
)

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([Database.node, Bus.node, SessionProjector.node, SessionStore.node, Session.node]),
    [
      Bus.node.replace(Bus.configured({ persist: true })),
      Project.node.replace(globalProjectNode),
      SessionExecution.node.replace(execution),
      SessionModelTransport.node.replace(transport),
    ],
  ),
)
const location = Location.Ref.make({ directory: AbsolutePath.make("/project") })

describe("Session.archive", () => {
  it.effect("archives and unarchives through one durable event each", () =>
    Effect.gen(function* () {
      const session = yield* Session.Service
      const { db } = yield* Database.Service
      const created = yield* session.create({ location })
      expect(created.time.archived).toBeUndefined()

      yield* session.archive(created.id)
      yield* session.archive(created.id)
      expect((yield* session.get(created.id)).time.archived).toBeDefined()

      yield* session.unarchive(created.id)
      yield* session.unarchive(created.id)
      expect((yield* session.get(created.id)).time.archived).toBeUndefined()

      const types = (yield* db
        .select({ type: EventTable.type })
        .from(EventTable)
        .where(eq(EventTable.aggregate_id, created.id))
        .all()).map((event) => event.type)
      expect(types.filter((type) => type === Bus.versionedType(SessionEvent.Archived.type, 1))).toHaveLength(1)
      expect(types.filter((type) => type === Bus.versionedType(SessionEvent.Unarchived.type, 1))).toHaveLength(1)
    }),
  )

  it.effect("filters listed sessions by archive state", () =>
    Effect.gen(function* () {
      const session = yield* Session.Service
      const active = yield* session.create({ location })
      const archived = yield* session.create({ location })
      yield* session.archive(archived.id)

      const ids = (input?: Session.ListInput) =>
        session.list(input).pipe(Effect.map((page) => page.data.map((item) => item.id).toSorted()))
      expect(yield* ids()).toEqual([active.id, archived.id].toSorted())
      expect(yield* ids({ archived: false })).toEqual([active.id])
      expect(yield* ids({ archived: true })).toEqual([archived.id])
    }),
  )

  it.effect("interrupts the running call and seals the session against new input", () =>
    Effect.gen(function* () {
      const session = yield* Session.Service
      const created = yield* session.create({ location })
      interrupted.length = 0
      idled.length = 0
      closed.length = 0

      yield* session.archive(created.id)

      expect(interrupted).toEqual([{ sessionID: created.id, resume: undefined }])
      expect(idled).toEqual([created.id])
      expect(closed).toEqual([created.id])
      expect(yield* Effect.flip(session.prompt({ sessionID: created.id, text: "sealed", resume: false }))).toEqual(
        new Session.ArchivedError({ sessionID: created.id }),
      )
    }),
  )

  it.effect("rejects an unknown session", () =>
    Effect.gen(function* () {
      const session = yield* Session.Service
      const sessionID = Session.ID.make("ses_missing_archive")
      expect(yield* Effect.flip(session.archive(sessionID))).toEqual(new Session.NotFoundError({ sessionID }))
      expect(yield* Effect.flip(session.unarchive(sessionID))).toEqual(new Session.NotFoundError({ sessionID }))
    }),
  )
})

describe("Session.trash", () => {
  it.effect("takes a session and every child out of the lists until all of them are restored", () =>
    Effect.gen(function* () {
      const session = yield* Session.Service
      const parent = yield* session.create({ location })
      const child = yield* session.create({ parentID: parent.id })
      const grandchild = yield* session.create({ parentID: child.id })
      interrupted.length = 0
      idled.length = 0
      closed.length = 0

      yield* session.trash(parent.id)

      // A trashed session is sealed as well, so its archived mark is what keeps new input out while it waits.
      const trashed = yield* session.get(child.id)
      expect(trashed.time.trashed).toBeDefined()
      expect(trashed.time.archived).toBeDefined()
      // Unarchiving a trashed session is a no-op: its archived mark is the seal that keeps new work out.
      yield* session.unarchive(child.id)
      expect((yield* session.get(child.id)).time.archived).toBeDefined()
      expect(interrupted.map((item) => item.sessionID)).toEqual([parent.id, child.id, grandchild.id])
      expect(closed).toEqual([parent.id, child.id, grandchild.id])
      expect((yield* session.list()).data).toEqual([])
      expect((yield* session.list({ trashed: true })).data.map((item) => item.id).toSorted()).toEqual(
        [parent.id, child.id, grandchild.id].toSorted(),
      )

      yield* session.restore(parent.id)

      expect((yield* session.get(child.id)).time.trashed).toBeUndefined()
      expect((yield* session.get(child.id)).time.archived).toBeUndefined()
      expect((yield* session.list()).data.map((item) => item.id).toSorted()).toEqual(
        [parent.id, child.id, grandchild.id].toSorted(),
      )
    }),
  )

  it.effect("rejects an unknown session", () =>
    Effect.gen(function* () {
      const session = yield* Session.Service
      const sessionID = Session.ID.make("ses_missing_trash")
      expect(yield* Effect.flip(session.trash(sessionID))).toEqual(new Session.NotFoundError({ sessionID }))
      expect(yield* Effect.flip(session.restore(sessionID))).toEqual(new Session.NotFoundError({ sessionID }))
    }),
  )
})
