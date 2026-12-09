import type { FileSystem } from "@vulkara/core/filesystem"
import { Bus } from "@vulkara/core/bus"
import { Image } from "@vulkara/core/image"
import { LocationServiceMap } from "@vulkara/core/location-service-map"
import type { LocationServices } from "@vulkara/core/location-services"
import { Plugin } from "@vulkara/core/plugin"
import { PluginHooks } from "@vulkara/core/plugin/hooks"
import { Skill } from "@vulkara/core/skill"
import type { Location } from "@vulkara/schema/location"
import { makeGlobalNode } from "@vulkara/util/effect/app-node"
import { LayerNode } from "@vulkara/util/effect/layer-node"
import { Effect, Layer, LayerMap } from "effect"

// Plain-prompt unit fixtures use virtual directories.
export const promptLocationNode = makeGlobalNode({
  service: LocationServiceMap.Service,
  layer: Layer.effect(
    LocationServiceMap.Service,
    Effect.gen(function* () {
      const bus = yield* Bus.Service
      return yield* LayerMap.make(
        (_ref: Location.Ref) =>
          LayerNode.compile(LayerNode.group([PluginHooks.node, Image.node, Skill.node, Plugin.node]), {
            replacements: [
              Bus.node.replace(Layer.succeed(Bus.Service, bus)),
              Plugin.node.replace(Layer.mock(Plugin.Service, { awaitActivation: Effect.void })),
            ],
          }) as unknown as Layer.Layer<LocationServices, FileSystem.DirectoryNotFoundError>,
      )
    }),
  ),
  deps: [Bus.node],
})
