export * as Config from "./config.js"

import { Schema } from "effect"
import { ephemeral, inventory } from "./event.js"
import { Permission } from "./permission.js"
import { AbsolutePath, optional } from "./schema.js"
import { ConfigAgent } from "./config/agent.js"
import { ConfigMedia } from "./config/media.js"
import { ConfigMemory } from "./config/memory.js"
import { ConfigCompaction } from "./config/compaction.js"
import { ConfigCommand } from "./config/command.js"
import { ConfigExperimental } from "./config/experimental.js"
import { ConfigFormatter } from "./config/formatter.js"
import { ConfigLSP } from "./config/lsp.js"
import { ConfigMCP } from "./config/mcp.js"
import { ConfigModel } from "./config/model.js"
import { ConfigPlugin } from "./config/plugin.js"
import { ConfigPolicy } from "./config/policy.js"
import { ConfigProvider } from "./config/provider.js"
import { ProviderCompatibility } from "./model-compatibility.js"
import { ConfigReference } from "./config/reference.js"
import { ConfigWebSearch } from "./config/websearch.js"
import { ConfigToolOutput } from "./config/tool-output.js"
import { ConfigWatcher } from "./config/watcher.js"
import { ConfigWarming } from "./config/warming.js"
import { ConfigWorktree } from "./config/worktree.js"

export class Info extends Schema.Class<Info>("Config.Info")({
  $schema: optional(Schema.String).annotate({
    description: "JSON schema reference for configuration validation",
  }),
  shell: Schema.String.pipe(optional).annotate({
    description: "Default shell to use for terminal and shell tool execution",
  }),
  model: ConfigModel.Selection.pipe(optional).annotate({
    description: "Default model to use when no session or agent model is selected",
  }),
  default_agent: Schema.String.pipe(optional).annotate({
    description: "Default primary agent to use when no session agent is selected",
  }),
  update: Schema.Literals(["disable", "notify", "auto"]).pipe(optional).annotate({
    description: "Disable updates, notify when one is available, or install updates automatically",
  }),
  share: Schema.Literals(["manual", "auto", "disabled"]).pipe(optional).annotate({
    description: "Control whether sessions may be shared manually, automatically, or not at all",
  }),
  enterprise: Schema.Struct({
    url: Schema.String.pipe(optional),
  })
    .pipe(optional)
    .annotate({
      description: "Enterprise sharing service configuration",
    }),
  username: Schema.String.pipe(optional).annotate({
    description: "Username displayed in conversations and used for telemetry identity",
  }),
  timezone: Schema.String.pipe(optional).annotate({
    description: "IANA time zone for schedules, e.g. America/Los_Angeles. Defaults to the server's local zone",
  }),
  permissions: Permission.Ruleset.pipe(optional).annotate({
    description: "Ordered tool permission rules applied to agent tool use",
  }),
  policies: ConfigPolicy.Info.pipe(Schema.Array, optional).annotate({
    description: "Ordered policies controlling access to providers, tools, and integrations",
  }),
  agents: Schema.Record(Schema.String, ConfigAgent.Info).pipe(optional).annotate({
    description: "Named built-in agent overrides and custom agent definitions",
  }),
  snapshots: Schema.Boolean.pipe(optional).annotate({
    description: "Enable snapshots used for undo and revert behavior",
  }),
  watcher: ConfigWatcher.Info.pipe(optional).annotate({
    description: "Filesystem watcher configuration",
  }),
  formatter: ConfigFormatter.Info.pipe(optional).annotate({
    description: "Enable built-in formatters or configure formatter overrides",
  }),
  lsp: ConfigLSP.Info.pipe(optional).annotate({
    description: "Enable built-in language servers or configure server overrides",
  }),
  media: ConfigMedia.Info.pipe(optional).annotate({
    description: "Media processing configuration",
  }),
  tool_output: ConfigToolOutput.Info.pipe(optional).annotate({
    description: "Tool output truncation thresholds",
  }),
  mcp: ConfigMCP.Info.pipe(optional).annotate({
    description: "MCP server configuration",
  }),
  compaction: ConfigCompaction.Info.pipe(optional).annotate({
    description: "Conversation compaction behavior",
  }),
  skills: Schema.String.pipe(Schema.Array, optional).annotate({
    description: "Additional paths or URLs to discover skills from",
  }),
  commands: Schema.Record(Schema.String, ConfigCommand.Info).pipe(optional).annotate({
    description: "Named slash command definitions",
  }),
  instructions: Schema.String.pipe(Schema.Array, optional).annotate({
    description: "Additional paths or URLs supplying ambient instructions",
  }),
  references: ConfigReference.Info.pipe(optional).annotate({
    description: "Named local directories or Git repositories available as external context",
  }),
  websearch: ConfigWebSearch.Selection.pipe(optional).annotate({
    description: "Web search provider selection",
  }),
  plugins: ConfigPlugin.Plugins.pipe(optional).annotate({
    description: "Ordered plugin enablement directives and external package declarations",
  }),
  worktree: ConfigWorktree.Info.pipe(optional).annotate({
    description: "Directory defaults for local worktree creation",
  }),
  memory: ConfigMemory.Info.pipe(optional).annotate({
    description: "Cross-session memory: what the assistant remembers about the user and the project",
  }),
  warming: ConfigWarming.Warming.pipe(optional).annotate({
    description: "Keep recently active sessions warm with transient model requests (default: false)",
  }),
  providers: Schema.Record(Schema.String, ConfigProvider.Info).pipe(optional),
  experimental: ConfigExperimental.Info.pipe(optional),
}) {}

/**
 * A provider as a configuration patch writes it. The model table stays a JSON record here: it is validated when the
 * document is decoded after the write, and typing it through `ConfigProvider.ModelConfig` would put branded model IDs
 * into the generated client types, which carry plain strings.
 */
export const ProviderPatch = Schema.Struct({
  canonical: Schema.String.pipe(optional),
  name: Schema.String.pipe(optional),
  env: Schema.Array(Schema.String).pipe(optional),
  package: Schema.String.pipe(optional),
  compatibility: ProviderCompatibility.pipe(optional),
  ...ConfigProvider.Overlays,
  models: Schema.Record(Schema.String, Schema.Unknown).pipe(optional),
}).annotate({ identifier: "Config.Provider.Patch" })
export interface ProviderPatch extends Schema.Schema.Type<typeof ProviderPatch> {}

export const Patch = Schema.Struct({
  shell: Schema.NullOr(Schema.String).pipe(optional),
  /** Package names or local paths to enable. Existing entries are kept; a matching `-name` disable is removed. */
  plugins: Schema.Array(Schema.String).pipe(optional),
  /**
   * Provider overrides keyed by provider ID. `null` removes that provider; an object merges shallowly at provider
   * level, so untouched `settings`, `headers`, `body` and `compatibility` are kept. `settings` merges one level
   * deeper so an unrelated setting survives, while `models` replaces the whole table (the editor needs to remove
   * models); a model sent as `{}` keeps the document's own entry for that ID. Only `providers.<id>` is rewritten, so
   * a key entered in the UI stays in the credential store instead of being inlined into the document.
   */
  providers: Schema.Record(Schema.String, Schema.NullOr(ProviderPatch)).pipe(optional),
  /**
   * Memory subsystem section. `null` removes the whole section. An object merges field by field
   * onto the document's own `memory` node, so a key the UI never shows (or a hand-written value
   * for a field it does) survives the edit.
   */
  memory: Schema.NullOr(ConfigMemory.Info).pipe(optional),
  /**
   * MCP servers keyed by server name. An object adds or replaces that server under `mcp.servers`;
   * `null` removes it. Other servers and keys in the `mcp` section are kept.
   */
  mcp: Schema.Record(Schema.String, Schema.NullOr(ConfigMCP.Server)).pipe(optional),
  /**
   * Language servers keyed by server name. An object adds or replaces that server under `lsp`;
   * `null` removes it. Other servers and keys in the `lsp` section are kept. A boolean `lsp`
   * section becomes an object when a server is added to it.
   */
  lsp: Schema.Record(Schema.String, Schema.NullOr(ConfigLSP.Server)).pipe(optional),
}).annotate({ identifier: "Config.Patch" })
export interface Patch extends Schema.Schema.Type<typeof Patch> {}

export class Document extends Schema.Class<Document>("Config.Document")({
  type: Schema.Literal("document"),
  path: AbsolutePath.pipe(optional),
  /** True for the document `Config.update` writes, so a client can tell editable entries from read-only ones. */
  writable: Schema.Boolean.pipe(optional),
  info: Info,
}) {}

export class Directory extends Schema.Class<Directory>("Config.Directory")({
  type: Schema.Literal("directory"),
  path: AbsolutePath,
}) {}

export const Entry = Schema.Union([Document, Directory]).annotate({
  identifier: "Config.Entry",
})
export type Entry = typeof Entry.Type

const Updated = ephemeral({
  type: "config.updated",
  schema: {},
})

export const Event = { Updated, Definitions: inventory(Updated) }
