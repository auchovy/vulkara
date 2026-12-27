import { Context, Effect, Layer } from "effect"
import { Info, Ref, response } from "@vulkara/schema/location"
import { FSUtil } from "@vulkara/util/fs-util"
import { Project } from "./project.js"
import { LayerNode } from "@vulkara/util/effect/layer-node"
import { makeLocationNode, tags } from "@vulkara/util/effect/app-node"

export * as Location from "./location.js"

export { Info, Ref, response }

export interface Interface extends Info {
  readonly vcs?: Project.Vcs
}

export class Service extends Context.Service<Service, Interface>()("@vulkara/Location") {}

export const node = LayerNode.unbound(Service, tags.values.location)

const layer = (ref: Ref) =>
  Layer.effect(
    Service,
    Effect.gen(function* () {
      const project = yield* Project.Service
      // Opening a location refreshes an existing Project but must not create one; only explicit creation registers it.
      const resolved = yield* project.open(ref.directory)
      return Service.of({
        directory: ref.directory,
        workspaceID: ref.workspaceID,
        project: { id: resolved.id, directory: resolved.directory, canonical: resolved.canonical },
        vcs: resolved.vcs,
      })
    }),
  )

export const boundNode = (ref: Ref) =>
  makeLocationNode({
    service: Service,
    layer: layer(ref),
    deps: [FSUtil.node, Project.node],
  })
