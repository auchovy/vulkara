import { NodeFileSystem } from "@effect/platform-node"
import { compile, emitEffectImported, emitEffectShape, emitPromise, write } from "@vulkara/httpapi-codegen"
import {
  ClientApi,
  clientNamespace,
  effectOmitEndpoints,
  groupNames,
  promiseOmitEndpoints,
} from "@vulkara/protocol/client"
import { Agent } from "@vulkara/schema/agent"
import { Artifact } from "@vulkara/schema/artifact"
import { Command } from "@vulkara/schema/command"
import { Config } from "@vulkara/schema/config"
import { Credential } from "@vulkara/schema/credential"
import { Event } from "@vulkara/schema/event"
import { EventLog } from "@vulkara/schema/event-log"
import { FileDiff } from "@vulkara/schema/file-diff"
import { FileSystem } from "@vulkara/schema/filesystem"
import { Form } from "@vulkara/schema/form"
import { Generate } from "@vulkara/schema/generate"
import { Instruction } from "@vulkara/schema/instruction"
import { InstructionEntry } from "@vulkara/schema/instruction-entry"
import { Integration } from "@vulkara/schema/integration"
import { Job } from "@vulkara/schema/job"
import { Location } from "@vulkara/schema/location"
import { Mcp } from "@vulkara/schema/mcp"
import { Model } from "@vulkara/schema/model"
import { Money } from "@vulkara/schema/money"
import { Permission } from "@vulkara/schema/permission"
import { PermissionSaved } from "@vulkara/schema/permission-saved"
import { Plugin } from "@vulkara/schema/plugin"
import { Project } from "@vulkara/schema/project"
import { Worktree } from "@vulkara/schema/worktree"
import { AgentAttachment, FileAttachment, Prompt, PromptMention } from "@vulkara/schema/prompt"
import { PromptInput } from "@vulkara/schema/prompt-input"
import { Provider } from "@vulkara/schema/provider"
import { Pty } from "@vulkara/schema/pty"
import { PtyTicket } from "@vulkara/schema/pty-ticket"
import { Question } from "@vulkara/schema/question"
import { Reference } from "@vulkara/schema/reference"
import { AbsolutePath, RelativePath } from "@vulkara/schema/schema"
import { Schedule } from "@vulkara/schema/schedule"
import { Session } from "@vulkara/schema/session"
import { SessionMessage } from "@vulkara/schema/session-message"
import { SessionInbox } from "@vulkara/schema/session-inbox"
import { Shell } from "@vulkara/schema/shell"
import { Skill } from "@vulkara/schema/skill"
import { Snapshot } from "@vulkara/schema/snapshot"
import { Vcs } from "@vulkara/schema/vcs"
import { WebSearch } from "@vulkara/schema/websearch"
import { Workspace } from "@vulkara/schema/workspace"
import { Effect, Schema } from "effect"
import { fileURLToPath } from "url"

const promiseContract = compile(ClientApi, {
  groupNames,
  omitEndpoints: promiseOmitEndpoints,
  namespace: clientNamespace,
  aliases: true,
})
const effectContract = compile(ClientApi, {
  groupNames,
  omitEndpoints: effectOmitEndpoints,
  namespace: clientNamespace,
  aliases: true,
})
const effectTypeReferences = [
  ...namespaceTypes("Agent", "@vulkara/schema/agent", Agent),
  ...namespaceTypes("Artifact", "@vulkara/schema/artifact", Artifact),
  ...namespaceTypes("Command", "@vulkara/schema/command", Command),
  ...namespaceTypes("Config", "@vulkara/schema/config", Config),
  ...namespaceTypes("Credential", "@vulkara/schema/credential", Credential),
  ...namespaceTypes("Event", "@vulkara/schema/event", Event),
  ...namespaceTypes("EventLog", "@vulkara/schema/event-log", EventLog),
  ...namespaceTypes("FileDiff", "@vulkara/schema/file-diff", FileDiff),
  ...namespaceTypes("FileSystem", "@vulkara/schema/filesystem", FileSystem),
  ...namespaceTypes("Form", "@vulkara/schema/form", Form),
  ...namespaceTypes("Generate", "@vulkara/schema/generate", Generate),
  ...namespaceTypes("Instruction", "@vulkara/schema/instruction", Instruction),
  ...namespaceTypes("InstructionEntry", "@vulkara/schema/instruction-entry", InstructionEntry),
  ...namespaceTypes("Integration", "@vulkara/schema/integration", Integration),
  ...namespaceTypes("Job", "@vulkara/schema/job", Job),
  typeReference("Location.PublicRef", "@vulkara/schema/location", Location.PublicRef),
  typeReference("Location.PublicInfo", "@vulkara/schema/location", Location.PublicInfo),
  ...namespaceTypes("Mcp", "@vulkara/schema/mcp", Mcp),
  ...namespaceTypes("Model", "@vulkara/schema/model", Model),
  ...namespaceTypes("Money", "@vulkara/schema/money", Money),
  ...namespaceTypes("Permission", "@vulkara/schema/permission", Permission),
  ...namespaceTypes("PermissionSaved", "@vulkara/schema/permission-saved", PermissionSaved),
  ...namespaceTypes("Plugin", "@vulkara/schema/plugin", Plugin),
  ...namespaceTypes("Project", "@vulkara/schema/project", Project),
  ...namespaceTypes("Worktree", "@vulkara/schema/worktree", Worktree),
  ...namespaceTypes("PromptInput", "@vulkara/schema/prompt-input", PromptInput),
  ...namespaceTypes("Provider", "@vulkara/schema/provider", Provider),
  ...namespaceTypes("Pty", "@vulkara/schema/pty", Pty),
  ...namespaceTypes("PtyTicket", "@vulkara/schema/pty-ticket", PtyTicket),
  ...namespaceTypes("Question", "@vulkara/schema/question", Question),
  ...namespaceTypes("Reference", "@vulkara/schema/reference", Reference),
  ...namespaceTypes("Schedule", "@vulkara/schema/schedule", Schedule),
  ...namespaceTypes("Session", "@vulkara/schema/session", Session),
  ...namespaceTypes("SessionMessage", "@vulkara/schema/session-message", SessionMessage),
  ...namespaceTypes("SessionInbox", "@vulkara/schema/session-inbox", SessionInbox),
  ...namespaceTypes("Shell", "@vulkara/schema/shell", Shell),
  ...namespaceTypes("Skill", "@vulkara/schema/skill", Skill),
  ...namespaceTypes("Snapshot", "@vulkara/schema/snapshot", Snapshot),
  ...namespaceTypes("Vcs", "@vulkara/schema/vcs", Vcs),
  ...namespaceTypes("WebSearch", "@vulkara/schema/websearch", WebSearch),
  ...namespaceTypes("Workspace", "@vulkara/schema/workspace", Workspace),
  typeReference("Prompt", "@vulkara/schema/prompt", Prompt),
  typeReference("PromptMention", "@vulkara/schema/prompt", PromptMention),
  typeReference("FileAttachment", "@vulkara/schema/prompt", FileAttachment),
  typeReference("AgentAttachment", "@vulkara/schema/prompt", AgentAttachment),
  typeReference("AbsolutePath", "@vulkara/schema/schema", AbsolutePath),
  typeReference("RelativePath", "@vulkara/schema/schema", RelativePath),
]

await Effect.runPromise(
  Effect.all(
    [
      write(
        emitPromise(promiseContract, {
          mutableOutputs: true,
        }),
        fileURLToPath(new URL("../src/promise/generated", import.meta.url)),
      ),
      write(
        emitEffectImported(effectContract, {
          module: "../../contract",
          api: "ClientApi",
          shapeModule: "../api/api.js",
        }),
        fileURLToPath(new URL("../src/effect/generated", import.meta.url)),
      ),
      write(
        emitEffectShape(effectContract, {
          typeReferences: effectTypeReferences,
          outputTypes: {
            "event.subscribe": {
              name: "VulkaraEvent",
              import: 'import type { VulkaraEvent } from "@vulkara/protocol/groups/event"',
            },
          },
        }),
        fileURLToPath(new URL("../src/effect/api", import.meta.url)),
      ),
    ],
    { concurrency: 3, discard: true },
  ).pipe(Effect.provide(NodeFileSystem.layer)),
)

function namespaceTypes(namespace: string, module: string, values: object) {
  return Object.entries(values).flatMap(([name, schema]) =>
    Schema.isSchema(schema) ? [typeReference(`${namespace}.${name}`, module, schema)] : [],
  )
}

function typeReference(name: string, module: string, schema: Schema.Top) {
  return {
    schema,
    name,
    import: `import type { ${name.split(".")[0]} } from ${JSON.stringify(module)}`,
  }
}
