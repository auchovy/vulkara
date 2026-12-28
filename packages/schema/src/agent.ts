export * as Agent from "./agent.js"

import { Schema } from "effect"
import { ephemeral, inventory } from "./event.js"
import { optional } from "./schema.js"
import { Model } from "./model.js"
import { Permission } from "./permission.js"
import { Provider } from "./provider.js"
import { PositiveInt, statics } from "./schema.js"

const Updated = ephemeral({ type: "agent.updated", schema: {} })

export const ID = Schema.String.pipe(Schema.brand("Agent.ID"), Schema.annotate({ identifier: "Agent.ID" }))
export type ID = typeof ID.Type

export const Name = Schema.String.pipe(Schema.brand("Agent.Name"))
export type Name = typeof Name.Type

export const Color = Schema.String.annotate({ identifier: "Agent.Color" })
export type Color = typeof Color.Type

// PMT ISSUE [261228]: dedicated agents must declare their own Code Mode capabilities so a restricted agent can disable fetch.
export interface Codemode extends Schema.Schema.Type<typeof Codemode> {}
export const Codemode = Schema.Struct({
  enabled: optional(Schema.Boolean).annotate({
    description: "Whether this agent can use Code Mode's execute tool. Defaults to true.",
  }),
  fetch: optional(Schema.Boolean).annotate({
    description: "Whether Code Mode programs in this agent can call fetch. Defaults to true.",
  }),
}).annotate({ identifier: "Agent.Codemode" })

export interface Info extends Schema.Schema.Type<typeof Info> {}
export const Info = Schema.Struct({
  id: ID,
  name: Name,
  model: Model.Ref.pipe(optional),
  request: Provider.Request,
  system: Schema.String.pipe(optional),
  description: Schema.String.pipe(optional),
  mode: Schema.Literals(["subagent", "primary", "all"]),
  hidden: Schema.Boolean,
  color: Color.pipe(optional),
  steps: PositiveInt.pipe(optional),
  permissions: Permission.Ruleset,
  // PMT ISSUE [261228]: agents own a tool whitelist so dedicated agents see only the tools registered for them.
  tools: optional(Schema.Array(Schema.String)).annotate({
    description: "Effective tool names this agent can use. Omit to allow every tool the permissions permit.",
  }),
  // PMT ISSUE [261228]: Code Mode capabilities are declared per agent instead of inferred from execute permissions.
  codemode: optional(Codemode),
})
  .annotate({ identifier: "Agent.Info" })
  .pipe(
    statics(() => ({
      default: (id: ID) =>
        ({
          id,
          name: Name.make(id),
          request: { settings: {}, headers: {}, body: {} },
          mode: "primary",
          hidden: false,
          permissions: [
            { action: "*", resource: "*", effect: "allow" },
            { action: "read", resource: "*.env", effect: "ask" },
            { action: "read", resource: "*.env.*", effect: "ask" },
            { action: "read", resource: "*.env.example", effect: "allow" },
          ],
        }) satisfies Info,
    })),
  )

export const Event = {
  Updated,
  Definitions: inventory(Updated),
}
