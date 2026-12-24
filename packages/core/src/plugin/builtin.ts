export * as PluginBuiltin from "./builtin.js"

import type { PluginInternal } from "./internal.js"
import { Context, Layer } from "effect"
import { makeGlobalNode } from "@vulkara/util/effect/app-node"

/**
 * Built-in plugins contributed by the composition root. Core owns the plugin supervision and service
 * context, so packages that implement built-ins (tools, providers, prompts, webright) depend on core —
 * never the other way around. `list()` merges these definitions into its built-in generations.
 */
export interface Interface {
  readonly pre: readonly PluginInternal.InternalPlugin[]
  readonly post: readonly PluginInternal.InternalPlugin[]
}

export class Service extends Context.Service<Service, Interface>()("@vulkara/PluginBuiltin") {}

export const configured = (builtin: {
  readonly pre?: readonly PluginInternal.InternalPlugin[]
  readonly post?: readonly PluginInternal.InternalPlugin[]
}): Layer.Layer<Service> =>
  Layer.succeed(Service, Service.of({ pre: builtin.pre ?? [], post: builtin.post ?? [] }))

export const layer = configured({})

export const node = makeGlobalNode({ service: Service, layer, deps: [] })
