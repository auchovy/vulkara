import { describe, expect } from "bun:test"
import { sql } from "drizzle-orm"
import { Effect, Layer } from "effect"
import { AppNodeBuilder } from "@vulkara/kernel/effect/app-node-builder"
import { LayerNode } from "@vulkara/util/effect/layer-node"
import { Database } from "@vulkara/kernel/database/database"
import { Mcp } from "@vulkara/kernel/mcp/index"
import { McpInstructions } from "@vulkara/kernel/mcp/instructions"
import { SessionSchema } from "@vulkara/kernel/session/schema"
import { McpTool } from "@vulkara/kernel/tool/mcp"
import { it } from "./lib/effect"
import { readInitial, readUpdate } from "./lib/instructions"

const instructions = (server: string, text: string) =>
  ({ server: Mcp.ServerName.make(server), instructions: text }) satisfies Mcp.ServerInstructions

const schema = { type: "object" as const }
const tool = (server: string, name = "search") =>
  ({ server: Mcp.ServerName.make(server), name, inputSchema: schema }) satisfies Mcp.Tool

// Each case uses its own Session: the loaded-server rows are keyed by Session, and one Database backs them all.
const fresh = () => SessionSchema.ID.make(`ses_mcp_${crypto.randomUUID()}`)

const layer = (catalog: () => Mcp.ServerInstructions[], tools: () => Mcp.Tool[]) =>
  AppNodeBuilder.build(LayerNode.group([McpInstructions.node, Database.node]), [
    Mcp.node.replace(
      Layer.mock(Mcp.Service, {
        instructions: () => Effect.succeed(catalog()),
        tools: () => Effect.succeed(tools()),
      }),
    ),
  ])

const guidance = (lines: ReadonlyArray<string>) => ["# MCP servers", "", lines.join("\n")].join("\n")

const intro =
  "These servers are reachable in this Session. Their instructions are loaded on demand: call `vulkara.mcp_instructions` with a server name to read one. A loaded server drops off this list, and a later change to its instructions arrives as a notice."

describe("McpInstructions", () => {
  it.effect("lists servers without loading their instructions", () =>
    Effect.gen(function* () {
      const sessionID = fresh()
      yield* (yield* Database.Service).db.run(sql`PRAGMA foreign_keys = OFF`)
      const service = yield* McpInstructions.Service
      const generation = yield* service
        .load(
          [
            { action: McpTool.name("alpha", "restricted"), resource: "*", effect: "deny" },
            { action: McpTool.name("hidden", "search"), resource: "*", effect: "deny" },
          ],
          sessionID,
        )
        .pipe(Effect.flatMap(readInitial))

      expect(generation.text).toBe(guidance([intro, "", "- alpha: 1 tool in `alpha`", "- beta: 1 tool in `beta`"]))
    }).pipe(
      Effect.provide(
        layer(
          () => [
            instructions("beta", "Beta instructions"),
            instructions("unused", "No tools"),
            instructions("hidden", "Denied tool"),
            instructions("alpha", "Alpha line one\nAlpha line two"),
          ],
          () => [tool("alpha"), tool("alpha", "restricted"), tool("beta"), tool("hidden")],
        ),
      ),
    ),
  )

  it.effect("moves a server off the list and renders its text once it is loaded", () =>
    Effect.gen(function* () {
      const sessionID = fresh()
      yield* (yield* Database.Service).db.run(sql`PRAGMA foreign_keys = OFF`)
      const service = yield* McpInstructions.Service
      const loaded = yield* service.server({ sessionID, name: "alpha" })
      expect(loaded).toEqual({
        server: "alpha",
        instructions: "Alpha instructions",
        loaded: true,
      })

      const generation = yield* service.load([], sessionID).pipe(Effect.flatMap(readInitial))
      expect(generation.text).toBe(
        [
          guidance([intro, "", "- beta: 1 tool in `beta`"]),
          '<mcp_instructions server="alpha">\nAlpha instructions\n</mcp_instructions>',
        ].join("\n\n"),
      )

      // A second request for the same server returns no text and records nothing new.
      expect(yield* service.server({ sessionID, name: "alpha" })).toEqual({
        server: "alpha",
        instructions: "Alpha instructions",
        loaded: false,
      })
      const unchanged = yield* service.load([], sessionID).pipe(Effect.flatMap((list) => readUpdate(list, generation)))
      expect(unchanged.text).toBe("")
    }).pipe(
      Effect.provide(
        layer(
          () => [instructions("alpha", "Alpha instructions"), instructions("beta", "Beta instructions")],
          () => [tool("alpha"), tool("beta")],
        ),
      ),
    ),
  )

  it.effect("announces a changed server whose instructions were loaded", () => {
    let catalog = [instructions("alpha", "Alpha instructions")]
    return Effect.gen(function* () {
      const sessionID = fresh()
      yield* (yield* Database.Service).db.run(sql`PRAGMA foreign_keys = OFF`)
      const service = yield* McpInstructions.Service
      yield* service.server({ sessionID, name: "alpha" })
      const initial = yield* service.load([], sessionID).pipe(Effect.flatMap(readInitial))

      catalog = [instructions("alpha", "Updated alpha")]
      const changed = yield* readUpdate(yield* service.load([], sessionID), initial)
      expect(changed.text).toBe(
        [
          '<mcp_instructions server="alpha" changed="true">',
          "The instructions below supersede the previous text for this server.",
          "",
          "Updated alpha",
          "</mcp_instructions>",
        ].join("\n"),
      )
    }).pipe(
      Effect.provide(
        layer(
          () => catalog,
          () => [tool("alpha")],
        ),
      ),
    )
  })

  it.effect("lists Code Mode servers as direct tools when the agent cannot use execute", () =>
    Effect.gen(function* () {
      const sessionID = fresh()
      yield* (yield* Database.Service).db.run(sql`PRAGMA foreign_keys = OFF`)
      const service = yield* McpInstructions.Service
      const generation = yield* service
        .load([{ action: "execute", resource: "*", effect: "deny" }], sessionID)
        .pipe(Effect.flatMap(readInitial))

      expect(generation.text).toBe(guidance([intro, "", "- alpha: 1 tool in `alpha` (direct tools)"]))
    }).pipe(
      Effect.provide(
        layer(
          () => [instructions("alpha", "Alpha instructions")],
          () => [tool("alpha")],
        ),
      ),
    ),
  )

  it.effect("keeps guidance off the request when no server has a permitted tool", () =>
    Effect.gen(function* () {
      const sessionID = fresh()
      yield* (yield* Database.Service).db.run(sql`PRAGMA foreign_keys = OFF`)
      const service = yield* McpInstructions.Service
      const generation = yield* service
        .load([{ action: McpTool.name("hidden", "search"), resource: "*", effect: "deny" }], sessionID)
        .pipe(Effect.flatMap(readInitial))

      expect(generation.text).toBe("")
    }).pipe(
      Effect.provide(
        layer(
          () => [instructions("hidden", "Denied tool")],
          () => [tool("hidden")],
        ),
      ),
    ),
  )

  it.effect("keeps the catalogue stable instead of restating it every turn", () =>
    Effect.gen(function* () {
      const sessionID = fresh()
      yield* (yield* Database.Service).db.run(sql`PRAGMA foreign_keys = OFF`)
      const service = yield* McpInstructions.Service
      const initial = yield* service.load([], sessionID).pipe(Effect.flatMap(readInitial))
      const unchanged = yield* service.load([], sessionID).pipe(Effect.flatMap((list) => readUpdate(list, initial)))

      expect(unchanged.text).toBe("")
    }).pipe(
      Effect.provide(
        layer(
          () => [instructions("alpha", "Alpha instructions"), instructions("beta", "Beta instructions")],
          () => [tool("alpha"), tool("beta")],
        ),
      ),
    ),
  )
})
