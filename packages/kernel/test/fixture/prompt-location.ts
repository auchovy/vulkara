import type { FileSystem } from "@vulkara/kernel/filesystem"
import { Bus } from "@vulkara/kernel/bus"
import { Image } from "@vulkara/kernel/image"
import { LocationServiceMap } from "@vulkara/kernel/location-service-map"
import type { LocationServices } from "@vulkara/kernel/location-services"
import { Plugin } from "@vulkara/kernel/plugin"
import { PluginHooks } from "@vulkara/kernel/plugin/hooks"
import { Skill } from "@vulkara/kernel/skill"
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
