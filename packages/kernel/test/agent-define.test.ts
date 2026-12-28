import { describe, expect } from "bun:test"
import { Agent } from "@vulkara/kernel/agent"
import { Bus } from "@vulkara/kernel/bus"
import { AppNodeBuilder } from "@vulkara/kernel/effect/app-node-builder"
import { Image } from "@vulkara/kernel/image"
import { Location } from "@vulkara/kernel/location"
import { Permission } from "@vulkara/kernel/permission"
import { defineAgent } from "@vulkara/kernel/plugin/host"
import { PluginHooks } from "@vulkara/kernel/plugin/hooks"
import { AbsolutePath } from "@vulkara/kernel/schema"
import { Tool } from "@vulkara/kernel/tool"
import { LayerNode } from "@vulkara/util/effect/layer-node"
import { Effect, Layer, Schema } from "effect"
import { location } from "./fixture/location"
import { codeModeListings } from "./lib/tool"
import { testEffect } from "./lib/effect"
import { permissionLayer } from "./lib/permission"

const testLocation = location({ directory: AbsolutePath.make("/project") })
const locationLayer = Layer.succeed(Location.Service, Location.Service.of(testLocation))
const imageLayer = Layer.mock(Image.Service, {
  normalize: () => Effect.die("unused image"),
})
const layer = AppNodeBuilder.build(
  LayerNode.group([Agent.node, Bus.node, Tool.node, PluginHooks.node, Location.node]),
  [
    Image.node.replace(imageLayer),
    Permission.node.replace(permissionLayer()),
    Location.node.replace(locationLayer),
  ],
)
const it = testEffect(layer)

describe("Agent.define", () => {
  it.effect("registers a dedicated agent with namespaced tools, whitelist, and deny-by-default permissions", () =>
    Effect.gen(function* () {
      const agents = yield* Agent.Service
      const tools = yield* Tool.Service
      const registration = yield* defineAgent(
        {
          id: "plot",
          name: "Plot",
          description: "Edits plot panels",
          system: "Edit plot documents only.",
          codemode: { fetch: false },
          tools: [
            {
              name: "read",
              description: "Read the bound panel",
              input: Schema.Struct({}),
              output: Schema.String,
              execute: () => Effect.succeed({ output: "panel" }),
            },
          ],
          shared: [],
        },
        agents,
        tools,
      )

      const info = yield* agents.get(Agent.ID.make("plot"))
      if (info === undefined) return yield* Effect.die(new Error("plot agent was not registered"))
      expect(info).toMatchObject({
        id: "plot",
        name: "Plot",
        description: "Edits plot panels",
        system: "Edit plot documents only.",
        hidden: true,
        mode: "primary",
        tools: ["plot_read"],
        codemode: { fetch: false },
      })
      expect(info.permissions).toEqual([
        { action: "*", resource: "*", effect: "deny" },
        { action: "plot_read", resource: "*", effect: "allow" },
        { action: "execute", resource: "*", effect: "allow" },
      ])
      expect((yield* tools.list()).map((tool) => tool.id)).toEqual(["plot_read"])

      const snapshot = yield* tools.snapshot({
        permissions: info.permissions,
        tools: info.tools,
        codemode: info.codemode,
      })
      expect(snapshot.definitions.map((tool) => tool.name)).toEqual(["execute"])
      expect(codeModeListings(snapshot.codeModeCatalog!).map((item) => item.path)).toEqual(["plot.read"])
      expect(snapshot.definitions[0]?.description).toContain("`fetch` is unavailable")

      yield* registration.dispose
      expect(yield* agents.get(Agent.ID.make("plot"))).toBeUndefined()
      expect((yield* tools.list()).map((tool) => tool.id)).toEqual([])
    }),
  )

  it.effect("exposes only the shared tools named by the agent", () =>
    Effect.gen(function* () {
      const agents = yield* Agent.Service
      const tools = yield* Tool.Service
      yield* tools.transform((editor) => {
        editor.add({
          name: "shared",
          description: "Shared",
          input: Schema.Struct({}),
          output: Schema.String,
          execute: () => Effect.succeed({ output: "shared" }),
          options: { codemode: false, permission: "shared_action" },
        })
        editor.add({
          name: "unlisted",
          description: "Unlisted",
          input: Schema.Struct({}),
          output: Schema.String,
          execute: () => Effect.succeed({ output: "unlisted" }),
          options: { codemode: false },
        })
      })
      yield* defineAgent({ id: "helper", tools: [], shared: ["shared"], codemode: { enabled: false } }, agents, tools)

      const info = yield* agents.get(Agent.ID.make("helper"))
      if (info === undefined) return yield* Effect.die(new Error("helper agent was not registered"))
      expect(info.tools).toEqual(["shared"])
      expect(info.permissions).toEqual([
        { action: "*", resource: "*", effect: "deny" },
        { action: "shared_action", resource: "*", effect: "allow" },
      ])

      const snapshot = yield* tools.snapshot({
        permissions: info.permissions,
        tools: info.tools,
        codemode: info.codemode,
      })
      expect(snapshot.definitions.map((tool) => tool.name)).toEqual(["shared"])
    }),
  )

  it.effect("narrows snapshots by tool whitelist and Code Mode capabilities", () =>
    Effect.gen(function* () {
      const tools = yield* Tool.Service
      yield* tools.transform((editor) => {
        editor.add({
          name: "echo",
          description: "Echo",
          input: Schema.Struct({}),
          output: Schema.String,
          execute: () => Effect.succeed({ output: "echo" }),
        })
        editor.add({
          name: "other",
          description: "Other",
          input: Schema.Struct({}),
          output: Schema.String,
          execute: () => Effect.succeed({ output: "other" }),
        })
      })

      const narrowed = yield* tools.snapshot({ tools: ["echo"], codemode: { fetch: false } })
      expect(codeModeListings(narrowed.codeModeCatalog!).map((item) => item.path)).toEqual(["echo"])
      expect(narrowed.definitions.map((tool) => tool.name)).toEqual(["execute"])
      expect(narrowed.definitions[0]?.description).toContain("`fetch` is unavailable")

      const withFetch = yield* tools.snapshot({ tools: ["echo"] })
      expect(withFetch.definitions[0]?.description).toContain("`fetch` is available")

      const direct = yield* tools.snapshot({ tools: ["echo"], codemode: { enabled: false } })
      expect(direct.definitions.map((tool) => tool.name)).toEqual(["echo"])
      expect(direct.codeModeCatalog).toBeUndefined()
    }),
  )
})
