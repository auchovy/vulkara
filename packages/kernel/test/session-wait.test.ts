import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { Database } from "@vulkara/kernel/database/database"
import { AppNodeBuilder } from "@vulkara/kernel/effect/app-node-builder"
import { LayerNode } from "@vulkara/util/effect/layer-node"
import { Bus } from "@vulkara/kernel/bus"
import { Location } from "@vulkara/kernel/location"
import { Project } from "@vulkara/kernel/project"
import { AbsolutePath } from "@vulkara/kernel/schema"
import { Session } from "@vulkara/kernel/session"
import { SessionProjector } from "@vulkara/kernel/session/projector"
import { SessionExecution } from "@vulkara/kernel/session/execution"
import { SessionStore } from "@vulkara/kernel/session/store"
import { testEffect } from "./lib/effect"
import { globalProjectNode } from "./lib/project"

const location = Location.Ref.make({ directory: AbsolutePath.make("/project") })
const awaited: Session.ID[] = []
const execution = Layer.mock(SessionExecution.Service, {
  awaitIdle: (sessionID) => Effect.sync(() => awaited.push(sessionID)),
})
const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([Database.node, Bus.node, SessionProjector.node, SessionStore.node, Session.node]),
    [Project.node.replace(globalProjectNode), SessionExecution.node.replace(execution)],
  ),
)

describe("Session.wait", () => {
  it.effect("delegates to SessionExecution.awaitIdle", () =>
    Effect.gen(function* () {
      awaited.length = 0
      const sessions = yield* Session.Service
      const session = yield* sessions.create({ location })

      yield* sessions.wait(session.id)

      expect(awaited).toEqual([session.id])
    }),
  )
})
