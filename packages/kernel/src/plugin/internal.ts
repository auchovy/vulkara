export * as PluginInternal from "./internal.js"

import { LLMClient } from "@vulkara/ai/effect"
import type { Plugin } from "@vulkara/vkx/effect/plugin"
import { LayerNode } from "@vulkara/util/effect/layer-node"
import type { Generation } from "./service.js"
import { httpClient, httpFetch } from "@vulkara/util/effect/app-node-platform"
import { AppProcess } from "@vulkara/util/process"
import { Context, Effect, Scope } from "effect"
import { FetchHttpClient, HttpClient } from "effect/http"
import { Agent } from "../agent.js"
import { Model } from "../model.js"
import { Provider } from "../provider.js"
import { Command } from "../command.js"
import { Config } from "../config.js"
import { Credential } from "../credential.js"
import { llmClient } from "../effect/app-node-platform.js"
import { ConfigAgentPlugin } from "../config/plugin/agent.js"
import { ConfigCommandPlugin } from "../config/plugin/command.js"
import { ConfigCompactionPlugin } from "../config/plugin/compaction.js"
import { ConfigFormatterPlugin } from "../config/plugin/formatter.js"
import { ConfigImagePlugin } from "../config/plugin/image.js"
import { ConfigInstructionPlugin } from "../config/plugin/instruction.js"
import { ConfigLocationWatcherPlugin } from "../config/plugin/location-watcher.js"
import { ConfigMcpPlugin } from "../config/plugin/mcp.js"
import { ConfigProviderPlugin } from "../config/plugin/provider.js"
import { ConfigPolicyPlugin } from "../config/plugin/policy.js"
import { ConfigReferencePlugin } from "../config/plugin/reference.js"
import { ConfigShellPlugin } from "../config/plugin/shell.js"
import { ConfigSnapshotPlugin } from "../config/plugin/snapshot.js"
import { ConfigSkillPlugin } from "../config/plugin/skill.js"
import { ConfigCompatibilityPlugin } from "../config/plugin/compatibility.js"
import { ConfigToolOutputPlugin } from "../config/plugin/tool-output.js"
import { ConfigWebSearchPlugin } from "../config/plugin/websearch.js"
import { ConfigWorktreePlugin } from "../config/plugin/worktree.js"
import { Worktree } from "../worktree.js"
import { WorktreeStrategies } from "../worktree/strategies.js"
import { Bus } from "../bus.js"
import { Environment } from "../environment/index.js"
import { FileAccess } from "../file-access.js"
import { FileMutation } from "../file-mutation.js"
import { FileWrite } from "../file-write.js"
import { Formatter } from "../formatter.js"
import { Generate } from "../generate.js"
import { Form } from "../form.js"
import { FileSystem } from "../filesystem.js"
import { LocationWatcherPolicy } from "../filesystem/location-watcher-policy.js"
import { FSUtil } from "@vulkara/util/fs-util"
import { Global } from "@vulkara/util/global"
import { Image } from "../image.js"
import { InstructionDiscovery } from "../instruction-discovery.js"
import { Integration } from "../integration.js"
import { Job } from "../job.js"
// PMT ISSUE [261228]: 移除 Knowledge 服务导入，知识库已迁入独立 @vulkara/knowledge 包。
import { KV } from "../kv.js"
import { Location } from "../location.js"
import { ModelsDev } from "../models-dev.js"
import { Mcp } from "../mcp/index.js"
import { McpInstructions } from "../mcp/instructions.js"
import { Database } from "../database/database.js"
import { MemoryService } from "../memory/service.js"
import { Npm } from "@vulkara/util/npm"
import { Permission } from "../permission.js"
import { Reference } from "../reference.js"
import { WebSearch } from "../websearch.js"
import { Ripgrep } from "../ripgrep.js"
import { Schedule } from "../schedule.js"
import { Session } from "../session.js"
import { SessionCompaction } from "../session/compaction.js"
import { SessionInstructions } from "../session/instructions.js"
import { SubagentJob } from "../session/subagent-job.js"
import { SharedCache } from "../shared-cache.js"
import { Shell } from "../shell.js"
import { ShellSelect } from "../shell/select.js"
import { Snapshot } from "../snapshot.js"
import { Skill } from "../skill.js"
import { SkillDiscovery } from "../skill/discovery.js"
import { Watcher } from "../filesystem/watcher.js"
import { EditTool } from "../tool/plugin/edit.js"
import { GlobTool } from "../tool/plugin/glob.js"
import { GrepTool } from "../tool/plugin/grep.js"
import { ImageGenerateTool } from "../tool/plugin/image-generate.js"
import { McpResourceTools } from "../tool/plugin/mcp-resource.js"
import { VulkaraTools } from "../tool/plugin/vulkara.js"
import { QuestionTool } from "../tool/plugin/question.js"
import { ReadToolFileSystem } from "../tool/read-filesystem.js"
import { ReadTool } from "../tool/plugin/read.js"
import { ForkTool } from "../tool/plugin/fork.js"
import { SendTool } from "../tool/plugin/send.js"
import { SendInboxTool } from "../tool/plugin/sendinbox.js"
import { SessionsTool } from "../tool/plugin/sessions.js"
import { TranscriptTool } from "../tool/plugin/transcript.js"
import { RecallTool } from "../tool/plugin/recall.js"
import { SessionCreateTool } from "../tool/plugin/session-create.js"
// PMT ISSUE [261228]: 移除 KnowledgeTools 工具插件导入，改由组合根通过 PluginBuiltin 注入。
import { ScheduleTools } from "../tool/plugin/schedule.js"
import { ShellTool } from "../tool/plugin/shell.js"
import { SkillTool } from "../tool/plugin/skill.js"
import { SubagentTool } from "../tool/plugin/subagent.js"
import { TodoTool } from "../tool/plugin/todo.js"
import { Tool } from "../tool.js"
import { ToolOutput } from "../tool-output.js"
import { Git } from "../git.js"
import { WebFetchTool } from "../tool/plugin/webfetch.js"
import { WebSearchTool } from "../tool/plugin/websearch.js"
import { WellKnown } from "../wellknown.js"
import { WriteTool } from "../tool/plugin/write.js"
import { AgentPlugin } from "./agent.js"
import { PluginBuiltin } from "./builtin.js"
import BrowserPlugin from "@vulkara/plugin-browser"
import { CommandPlugin } from "./command.js"
import { PlanPlugin } from "./plan.js"
import { GoalPlugin } from "./goal.js"
import { MemoryPlugin } from "./memory.js"
import { ModelsDevPlugin } from "./models-dev.js"
import { McpCodeModeDefaultsPlugin } from "./mcp-codemode-defaults.js"
import { ProviderPlugins } from "./provider.js"
import { DynamicProviderPlugin } from "./provider/dynamic.js"
import { WebSearchPlugins } from "./websearch/index.js"
import { SkillPlugin } from "./skill.js"
import { VcsHgPlugin } from "./vcs/hg.js"
import { ToolInputRepairPlugin } from "./tool-input-repair.js"
import { VcsGitPlugin } from "./vcs/git.js"
import { VerbosityPlugin } from "./verbosity.js"
import { WarmingPlugin } from "./warming.js"
import { WellKnownPlugin } from "../wellknown/plugin.js"

const services = [
  Agent.Service,
  FetchHttpClient.Fetch,
  AppProcess.Service,
  Provider.Service,
  Model.Service,
  Command.Service,
  Config.Service,
  Credential.Service,
  Bus.Service,
  Environment.Service,
  FileAccess.Service,
  FileMutation.Service,
  FileWrite.Service,
  Formatter.Service,
  Generate.Service,
  LocationWatcherPolicy.Service,
  FileSystem.Service,
  FSUtil.Service,
  Global.Service,
  Git.Service,
  HttpClient.HttpClient,
  Image.Service,
  InstructionDiscovery.Service,
  Integration.Service,
  Job.Service,
  // PMT ISSUE [261228]: Knowledge.Service 随知识库迁入 @vulkara/knowledge，不再由 kernel 注入内部插件上下文。
  KV.Service,
  LLMClient.Service,
  Location.Service,
  ModelsDev.Service,
  Mcp.Service,
  McpInstructions.Service,
  MemoryService.Service,
  Npm.Service,
  Permission.Service,
  Form.Service,
  ReadToolFileSystem.Service,
  Reference.Service,
  WebSearch.Service,
  Ripgrep.Service,
  Schedule.Service,
  Session.Service,
  SessionCompaction.Service,
  SessionInstructions.Service,
  SubagentJob.Service,
  SharedCache.Service,
  Shell.Service,
  ShellSelect.Service,
  Snapshot.Service,
  Skill.Service,
  SkillDiscovery.Service,
  Tool.Service,
  ToolOutput.Service,
  Watcher.Service,
  WellKnown.Service,
  Worktree.Service,
  WorktreeStrategies.Service,
] as const

export type Requirements = Context.Service.Identifier<(typeof services)[number]>

export const requirements = LayerNode.group([
  Agent.node,
  AppProcess.node,
  Provider.node,
  Model.node,
  Command.node,
  Config.node,
  Credential.node,
  Bus.node,
  Environment.node,
  FileAccess.node,
  FileMutation.node,
  FileWrite.node,
  Formatter.node,
  Generate.node,
  LocationWatcherPolicy.node,
  FileSystem.node,
  FSUtil.node,
  Global.node,
  Git.node,
  httpClient,
  httpFetch,
  Image.node,
  InstructionDiscovery.node,
  Integration.node,
  Job.node,
  // PMT ISSUE [261228]: Knowledge.node 随知识库迁入 @vulkara/knowledge，改由组合根通过 PluginBuiltin 依赖注入。
  KV.node,
  llmClient,
  Location.node,
  ModelsDev.node,
  Mcp.node,
  McpInstructions.node,
  Database.node,
  MemoryService.node,
  Npm.node,
  Permission.node,
  Form.node,
  ReadToolFileSystem.node,
  Reference.node,
  WebSearch.node,
  Ripgrep.node,
  Schedule.node,
  Session.node,
  SessionCompaction.node,
  SessionInstructions.node,
  SubagentJob.node,
  SharedCache.node,
  Shell.node,
  ShellSelect.node,
  Snapshot.node,
  Skill.node,
  SkillDiscovery.node,
  Tool.node,
  ToolOutput.node,
  Watcher.node,
  WellKnown.node,
  Worktree.node,
  WorktreeStrategies.node,
])

export type InternalPlugin = Plugin<Requirements | Scope.Scope>

const pre = [
  ToolInputRepairPlugin.Plugin,
  ConfigWorktreePlugin.Plugin,
  ConfigMcpPlugin.Plugin,
  McpCodeModeDefaultsPlugin.Plugin,
  WellKnownPlugin.Plugin,
  VcsGitPlugin.Plugin,
  AgentPlugin.Plugin,
  PlanPlugin.Plugin,
  CommandPlugin.Plugin,
  GoalPlugin.Plugin,
  MemoryPlugin.Plugin,
  SkillPlugin.Plugin,
  VcsHgPlugin.Plugin,
  ModelsDevPlugin,
  ...ProviderPlugins,
  ...WebSearchPlugins,
  VerbosityPlugin.Plugin,
  EditTool.Plugin,
  GlobTool.Plugin,
  GrepTool.Plugin,
  ImageGenerateTool.Plugin,
  VulkaraTools.Plugin,
  McpResourceTools.Plugin,
  QuestionTool.Plugin,
  ReadTool.Plugin,
  SendTool.Plugin,
  SendInboxTool.Plugin,
  SessionsTool.Plugin,
  TranscriptTool.Plugin,
  RecallTool.Plugin,
  ForkTool.Plugin,
  SessionCreateTool.Plugin,
  // PMT ISSUE [261228]: 知识库迁入独立 @vulkara/knowledge，knowledge_search 改由组合根经 PluginBuiltin 注入。
  ScheduleTools.Plugin,
  ShellTool.Plugin,
  SkillTool.Plugin,
  SubagentTool.Plugin,
  TodoTool.Plugin,
  WebFetchTool.Plugin,
  WebSearchTool.Plugin,
  WriteTool.Plugin,
] as const satisfies readonly InternalPlugin[]

const trailingPre = [WarmingPlugin.Plugin] as const satisfies readonly InternalPlugin[]

const post = [
  ConfigInstructionPlugin.Plugin,
  ConfigReferencePlugin.Plugin,
  ConfigAgentPlugin.Plugin,
  BrowserPlugin,
  ConfigCommandPlugin.Plugin,
  ConfigCompactionPlugin.Plugin,
  ConfigFormatterPlugin.Plugin,
  ConfigImagePlugin.Plugin,
  ConfigLocationWatcherPlugin.Plugin,
  ConfigShellPlugin.Plugin,
  ConfigSnapshotPlugin.Plugin,
  ConfigToolOutputPlugin.Plugin,
  ConfigCompatibilityPlugin.Plugin,
  ConfigSkillPlugin.Plugin,
  ConfigProviderPlugin.Plugin,
  // Run the dynamic npm SDK loader after SDK, instance, and external plugins register their `sdk` hooks.
  DynamicProviderPlugin,
  ConfigWebSearchPlugin.Plugin,
  ConfigPolicyPlugin.Plugin,
] as const satisfies readonly InternalPlugin[]

// Repository config must not switch off policy enforcement or the Console connection that delivers
// organization statements, so plugin remove operations skip these IDs.
export const guarded: ReadonlySet<string> = new Set([ConfigPolicyPlugin.Plugin.id])

export const list = Effect.fn("PluginInternal.list")(function* () {
  const builtin = yield* PluginBuiltin.Service
  // Capture only services; activation supplies the child Scope and batching context.
  const context = Context.pick(...services)(yield* Effect.context<Requirements>())
  const resolve = (plugins: readonly InternalPlugin[]) =>
    plugins.map(
      (plugin) =>
        ({
          id: plugin.id,
          ...(plugin.display === undefined ? {} : { display: plugin.display }),
          ...(plugin.defaultEnabled === undefined ? {} : { defaultEnabled: plugin.defaultEnabled }),
          ...(plugin.runtime === undefined ? {} : { runtime: plugin.runtime }),
          ...(plugin.configuration === undefined ? {} : { configuration: plugin.configuration }),
          effect: (host) => plugin.effect(host).pipe(Effect.provide(context)),
          ...(plugin.onInstall === undefined
            ? {}
            : { onInstall: (host) => plugin.onInstall!(host).pipe(Effect.provide(context)) }),
          ...(plugin.onUninstall === undefined
            ? {}
            : { onUninstall: (host) => plugin.onUninstall!(host).pipe(Effect.provide(context)) }),
          revision: "internal",
          source: { type: "builtin" },
        }) satisfies Generation,
    )
  return {
    pre: resolve([...pre, ...builtin.pre, ...trailingPre]),
    post: resolve([...post, ...builtin.post]),
  }
})
