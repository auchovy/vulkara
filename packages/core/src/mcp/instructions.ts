export * as McpInstructions from "./instructions.js"

import { makeLocationNode } from "@vulkara/util/effect/app-node"
import { and, eq } from "drizzle-orm"
import { Context, Effect, Layer, Schema } from "effect"
import { Database } from "../database/database.js"
import { Instructions } from "../instructions/index.js"
import { Permission } from "../permission.js"
import { InstructionState } from "../session/instruction-state.js"
import type { SessionSchema } from "../session/schema.js"
import { McpInstructionTable } from "../session/sql.js"
import { McpTool } from "../tool/mcp.js"
import { Mcp } from "./index.js"

/** The value of one loaded server's instruction source. */
export const Loaded = Schema.Struct({ server: Schema.String, instructions: Schema.String })
export type Loaded = typeof Loaded.Type

/** One reachable server, as the guidance block lists it before its instructions are loaded. */
const Server = Schema.Struct({
  server: Schema.String,
  tools: Schema.Int,
  namespace: Schema.String,
  codemode: Schema.Boolean,
})
type Server = typeof Server.Type

export const guidanceKey = Instructions.Key.make("core/mcp-guidance")

/** The ledger key one server's instructions live under once the model has loaded them. */
export const key = (server: string) => Instructions.Key.make(`mcp/${server}`)

const serverBlock = (value: Loaded) =>
  [`<mcp_instructions server="${value.server}">`, value.instructions, "</mcp_instructions>"].join("\n")

const changedBlock = (value: Loaded) =>
  [
    `<mcp_instructions server="${value.server}" changed="true">`,
    "The instructions below supersede the previous text for this server.",
    "",
    value.instructions,
    "</mcp_instructions>",
  ].join("\n")

/**
 * The catalogue, not the instructions themselves. A server's own text is fetched only when the model asks
 * for it, so a server that this Session never touches costs one line instead of its whole banner.
 */
const guidance = (servers: ReadonlyArray<Server>) =>
  servers.length === 0
    ? "Every MCP server reachable in this Session has had its instructions loaded already."
    : [
        "# MCP servers",
        "",
        "These servers are reachable in this Session. Their instructions are loaded on demand: call `vulkara.mcp_instructions` with a server name to read one. A loaded server drops off this list, and a later change to its instructions arrives as a notice.",
        "",
        ...servers.map(
          (entry) =>
            `- ${entry.server}: ${entry.tools} ${entry.tools === 1 ? "tool" : "tools"} in \`${entry.namespace}\`${entry.codemode ? "" : " (direct tools)"}`,
        ),
      ].join("\n")

export interface Interface {
  /** Lists server guidance under the given ruleset; callers pass the merged agent and Session permissions. */
  readonly load: (permissions: Permission.Ruleset, sessionID: SessionSchema.ID) => Effect.Effect<Instructions.List>
  /**
   * Loads one server's instructions for the given Session. `loaded` is false when they were already loaded,
   * in which case no text is returned and nothing is recorded twice. Undefined means no such server.
   */
  readonly server: (input: {
    readonly sessionID: SessionSchema.ID
    readonly name: string
  }) => Effect.Effect<{ readonly server: string; readonly instructions: string; readonly loaded: boolean } | undefined>
}

export class Service extends Context.Service<Service, Interface>()("@vulkara/McpInstructions") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const mcp = yield* Mcp.Service
    const db = (yield* Database.Service).db

    const loaded = (sessionID: SessionSchema.ID) =>
      db
        .select({ server: McpInstructionTable.server })
        .from(McpInstructionTable)
        .where(eq(McpInstructionTable.session_id, sessionID))
        .all()
        .pipe(Effect.orDie)

    return Service.of({
      server: Effect.fn("McpInstructions.server")(function* (input) {
        const catalog = yield* mcp.instructions()
        const item = catalog.find((entry) => entry.server === input.name)
        if (!item) return undefined
        const existing = yield* db
          .select()
          .from(McpInstructionTable)
          .where(
            and(eq(McpInstructionTable.session_id, input.sessionID), eq(McpInstructionTable.server, item.server)),
          )
          .get()
          .pipe(Effect.orDie)
        if (existing) return { server: item.server, instructions: item.instructions, loaded: false }
        yield* db
          .insert(McpInstructionTable)
          .values({ session_id: input.sessionID, server: item.server })
          .onConflictDoNothing()
          .run()
          .pipe(Effect.orDie)
        // The tool result is the delivery: the same value is recorded as already notified so the next Step
        // does not restate the text as an L4 notice.
        yield* InstructionState.recordValue(db, input.sessionID, key(item.server), {
          server: item.server,
          instructions: item.instructions,
        })
        return { server: item.server, instructions: item.instructions, loaded: true }
      }),
      load: Effect.fn("McpInstructions.load")(function* (permissions, sessionID) {
        const [catalog, tools, rows] = yield* Effect.all([mcp.instructions(), mcp.tools(), loaded(sessionID)], {
          concurrency: "unbounded",
        })
        const canExecute = Permission.evaluate("execute", "*", permissions).effect !== "deny"
        const visible = catalog
          .flatMap((item) => {
            const owned = tools.filter((tool) => tool.server === item.server)
            const allowed = owned.filter(
              (tool) => Permission.evaluate(McpTool.name(tool.server, tool.name), "*", permissions).effect !== "deny",
            )
            // Instructions are useful only when this Session can reach at least one server tool.
            if (allowed.length === 0) return []
            return [
              {
                server: item.server,
                instructions: item.instructions,
                tools: allowed.length,
                namespace: McpTool.namespace(item.server),
                // Without execute, Code Mode server tools are exposed directly.
                codemode: canExecute && owned[0]?.codemode !== false,
              },
            ]
          })
          .toSorted((a, b) => a.server.localeCompare(b.server))
        if (visible.length === 0)
          return Instructions.combine([
            Instructions.make<ReadonlyArray<Server>>({
              key: guidanceKey,
              codec: Schema.toCodecJson(Schema.Array(Server)),
              read: Effect.succeed(Instructions.removed),
              render: {
                initial: guidance,
                changed: (_previous, current) => guidance(current),
                removed: () => "MCP server instructions are no longer available.",
              },
            }),
          ])

        const names = new Set(rows.map((row) => row.server))
        return Instructions.combine([
          Instructions.make<ReadonlyArray<Server>>({
            key: guidanceKey,
            // No turn layer: the catalogue is a frozen baseline source. Loading a server changes it once, and
            // that change reaches the model as a notice rather than a restated block on every later step.
            codec: Schema.toCodecJson(Schema.Array(Server)),
            read: Effect.succeed(visible.filter((item) => !names.has(item.server))),
            render: {
              initial: guidance,
              changed: (_previous, current) => guidance(current),
            },
          }),
          ...visible
            .filter((item) => names.has(item.server))
            .map((item) =>
              Instructions.make<Loaded>({
                key: key(item.server),
                codec: Schema.toCodecJson(Loaded),
                read: Effect.succeed({ server: item.server, instructions: item.instructions }),
                render: {
                  // `initial` runs when the epoch baseline is rebuilt (compaction): by then the tool result
                  // that first delivered this text has been folded into history, so it returns to the prefix.
                  initial: serverBlock,
                  changed: (_previous, current) => changedBlock(current),
                  removed: () => `Instructions for MCP server "${item.server}" are no longer available.`,
                },
              }),
            ),
        ])
      }),
    })
  }),
)

export const node = makeLocationNode({ service: Service, layer, deps: [Mcp.node, Database.node] })
