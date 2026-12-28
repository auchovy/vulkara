import type { AgentApi } from "@vulkara/client/promise/api"
import type { Agent } from "@vulkara/schema/agent"
import type { Model } from "@vulkara/schema/model"
import type { Permission } from "@vulkara/schema/permission"
import type { Types } from "effect"
import type { Registration, Transform } from "./registration.js"
import type { Info } from "./tool.js"

export interface AgentEditor {
  list(): readonly Types.DeepMutable<Agent.Info>[]
  get(id: string): Types.DeepMutable<Agent.Info> | undefined
  default(id: string | undefined): void
  update(id: string, update: (agent: Types.DeepMutable<Agent.Info>) => void): void
  remove(id: string): void
}

// PMT ISSUE [261228]: a dedicated agent declares its instructions, Code Mode policy and exclusive tools in one call.
export interface AgentDefinition {
  /** Agent ID and tool namespace. Dedicated tools register under it as `<id>_<name>`. */
  readonly id: string
  readonly name?: string
  readonly description?: string
  readonly system?: string
  readonly model?: Model.Ref
  readonly mode?: "subagent" | "primary" | "all"
  readonly hidden?: boolean
  readonly color?: string
  readonly steps?: number
  readonly codemode?: Agent.Codemode
  /** Tools registered under this agent's namespace and exposed only to this agent. */
  readonly tools?: ReadonlyArray<Info>
  /** Effective names of shared tools this agent may also call. */
  readonly shared?: ReadonlyArray<string>
  /** Extra permission rules appended after the generated allowlist. */
  readonly permissions?: Permission.Ruleset
}

export interface AgentDomain extends AgentApi {
  readonly transform: Transform<AgentEditor>
  /** Defines a dedicated agent and registers its exclusive tools together, scoped to the plugin. */
  readonly define: (input: AgentDefinition) => Promise<Registration>
  readonly reload: () => Promise<void>
}
