import { Agent } from "@vulkara/kernel/agent"
import { AISDK } from "@vulkara/kernel/aisdk"
import { Command } from "@vulkara/kernel/command"
import { Config } from "@vulkara/kernel/config"
import { Credential } from "@vulkara/kernel/credential"
import { Database } from "@vulkara/kernel/database/database"
import { Environment } from "@vulkara/kernel/environment/index"
import { FileAccess } from "@vulkara/kernel/file-access"
import { LayerNodePlatform } from "@vulkara/util/effect/app-node-platform"
import { AppProcess } from "@vulkara/util/process"
import { LayerNode } from "@vulkara/util/effect/layer-node"
import { Bus } from "@vulkara/kernel/bus"
import { FileSystem } from "@vulkara/kernel/filesystem"
import { FSUtil } from "@vulkara/util/fs-util"
import { Global } from "@vulkara/util/global"
import { Form } from "@vulkara/kernel/form"
import { Generate } from "@vulkara/kernel/generate"
import { Git } from "@vulkara/kernel/git"
import { InstructionDiscovery } from "@vulkara/kernel/instruction-discovery"
import { Integration } from "@vulkara/kernel/integration"
import { Job } from "@vulkara/kernel/job"
import { KV } from "@vulkara/kernel/kv"
import { Location } from "@vulkara/kernel/location"
import { Mcp } from "@vulkara/kernel/mcp/index"
import { McpInstructions } from "@vulkara/kernel/mcp/instructions"
import { MemoryService } from "@vulkara/kernel/memory/service"
import { Model } from "@vulkara/kernel/model"
import { Npm } from "@vulkara/util/npm"
import { Plugin } from "@vulkara/kernel/plugin"
import { PluginHooks } from "@vulkara/kernel/plugin/hooks"
import { Provider } from "@vulkara/kernel/provider"
import { Project } from "@vulkara/kernel/project"
import { Session } from "@vulkara/kernel/session"
import { SharedCache } from "@vulkara/kernel/shared-cache"
import { InstructionEntry } from "@vulkara/kernel/session/instruction-entry"
import { PersistentPty } from "@vulkara/kernel/persistent-pty"
import { LocationServiceMap } from "@vulkara/kernel/location-service-map"
import { AppNodeBuilder } from "@vulkara/kernel/effect/app-node-builder"
import { Permission } from "@vulkara/kernel/permission"
import { Reference } from "@vulkara/kernel/reference"
import { Rpc } from "@vulkara/kernel/rpc"
import { Skill } from "@vulkara/kernel/skill"
import { SkillDiscovery } from "@vulkara/kernel/skill/discovery"
import { Watcher } from "@vulkara/kernel/filesystem/watcher"
import { Tool } from "@vulkara/kernel/tool"
import { Vcs } from "@vulkara/kernel/vcs"
import { WebSearch } from "@vulkara/kernel/websearch"
import { Worktree } from "@vulkara/kernel/worktree"
import { WorktreeStrategies } from "@vulkara/kernel/worktree/strategies"
import { Effect, Layer } from "effect"
import { tempLocationLayer } from "../fixture/location"
import { emptyMcpLayer } from "../fixture/mcp"
import { offlineModels } from "../fixture/models"

const npmLayer = Layer.succeed(
  Npm.Service,
  Npm.Service.of({
    add: (name) => Effect.succeed({ directory: "", name }),
    resolve: (name) => Effect.succeed({ directory: "", name }),
    check: () => Effect.succeed(false),
    update: (name) => Effect.succeed({ directory: "", name }),
    which: () => Effect.undefined,
  }),
)

const generateLayer = Layer.succeed(
  Generate.Service,
  Generate.Service.of({
    text: () => Effect.succeed(""),
    image: () => Effect.die("unused"),
    decisions: () => Effect.die("unused"),
  }),
)

const configLayer = Config.testLayer()

const permissionLayer = Layer.succeed(
  Permission.Service,
  Permission.Service.of({
    close: Effect.void,
    ask: (input) => Effect.succeed({ id: input.id ?? Permission.ID.create(), effect: "ask" }),
    assert: () => Effect.void,
    assertNotDenied: () => Effect.void,
    allows: () => Effect.succeed(false),
    reply: () => Effect.void,
    get: () => Effect.succeed(undefined),
    forSession: () => Effect.succeed([]),
    list: () => Effect.succeed([]),
  }),
)

export const makePluginTestLayer = (permission = permissionLayer, generate = generateLayer, mcp = emptyMcpLayer) =>
  AppNodeBuilder.build(
    LayerNode.group([
      AppProcess.node,
      FileSystem.node,
      FSUtil.node,
      Location.node,
      Project.node,
      Npm.node,
      Credential.node,
      Config.node,
      Database.node,
      Environment.node,
      FileAccess.node,
      Global.node,
      Bus.node,
      Form.node,
      Generate.node,
      Git.node,
      LayerNodePlatform.httpClient,
      Plugin.node,
      Agent.node,
      AISDK.node,
      Provider.node,
      Model.node,
      Command.node,
      InstructionDiscovery.node,
      Integration.node,
      Job.node,
      KV.node,
      Mcp.node,
      McpInstructions.node,
      MemoryService.node,
      Session.node,
      SharedCache.node,
      InstructionEntry.node,
      PersistentPty.node,
      LocationServiceMap.node,
      Permission.node,
      PluginHooks.node,
      Reference.node,
      Rpc.node,
      Skill.node,
      SkillDiscovery.node,
      Tool.node,
      Vcs.node,
      Watcher.node,
      WebSearch.node,
      Worktree.node,
      WorktreeStrategies.node,
    ]),
    [
      Location.node.replace(tempLocationLayer),
      Npm.node.replace(npmLayer),
      Config.node.replace(configLayer),
      Mcp.node.replace(mcp),
      Generate.node.replace(generate),
      Permission.node.replace(permission),
      offlineModels,
    ],
  ).pipe(Layer.provideMerge(configLayer))

export const PluginTestLayer = makePluginTestLayer()
