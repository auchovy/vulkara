// TODO: Keep additional network capabilities inside Schema and Protocol as the client grows; /effect must never import
// Core or Server. Preserve these datatype exports so internal model reorganizations do not require caller migrations.
import type { Effect } from "effect"
import type { Vulkara } from "./client.js"

export * from "./generated/index"
export { Vulkara } from "./client.js"
export type {
  AgentApi,
  AppApi,
  CommandApi,
  ConfigApi,
  EventApi,
  IntegrationApi,
  ModelApi,
  PluginApi,
  ProviderApi,
  ReferenceApi,
  RpcApi,
  RpcClient,
  WebSearchApi,
  SessionApi,
  SkillApi,
} from "./api.js"
export { Agent } from "@vulkara/schema/agent"
export { Command } from "@vulkara/schema/command"
export { Config } from "@vulkara/schema/config"
export { Credential } from "@vulkara/schema/credential"
export { Event } from "@vulkara/schema/event"
export { EventLog } from "@vulkara/schema/event-log"
export { FileSystem } from "@vulkara/schema/filesystem"
export { Form } from "@vulkara/schema/form"
export { Integration } from "@vulkara/schema/integration"
export { Location } from "@vulkara/schema/location"
export { Model } from "@vulkara/schema/model"
export { Permission } from "@vulkara/schema/permission"
export { PermissionSaved } from "@vulkara/schema/permission-saved"
export { Project } from "@vulkara/schema/project"
export { Worktree } from "@vulkara/schema/worktree"
export { Vcs } from "@vulkara/schema/vcs"
export { Provider } from "@vulkara/schema/provider"
export { Pty } from "@vulkara/schema/pty"
export { Question } from "@vulkara/schema/question"
export { Reference } from "@vulkara/schema/reference"
export { WebSearch } from "@vulkara/schema/websearch"
export { AbsolutePath, RelativePath } from "@vulkara/schema/schema"
export { Session } from "@vulkara/schema/session"
export { SessionInbox } from "@vulkara/schema/session-inbox"
export { SessionMessage } from "@vulkara/schema/session-message"
export { Skill } from "@vulkara/schema/skill"
export { Prompt } from "@vulkara/schema/prompt"
export { PromptInput } from "@vulkara/schema/prompt-input"
export type { VulkaraEvent } from "@vulkara/protocol/groups/event"
export type VulkaraClient = Effect.Success<ReturnType<typeof Vulkara.make>>
