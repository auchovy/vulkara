import { Agent } from "@vulkara/core/agent"
import { Artifact } from "@vulkara/core/artifact"
import { AISDK } from "@vulkara/core/aisdk"
import { Command } from "@vulkara/core/command"
import { Config } from "@vulkara/core/config"
import { Credential } from "@vulkara/core/credential"
import { Database } from "@vulkara/core/database/database"
import { Environment } from "@vulkara/core/environment/index"
import { FileAccess } from "@vulkara/core/file-access"
import { LayerNodePlatform } from "@vulkara/util/effect/app-node-platform"
import { AppProcess } from "@vulkara/util/process"
import { LayerNode } from "@vulkara/util/effect/layer-node"
import { Bus } from "@vulkara/core/bus"
import { FileSystem } from "@vulkara/core/filesystem"
import { FSUtil } from "@vulkara/util/fs-util"
import { Global } from "@vulkara/util/global"
import { Form } from "@vulkara/core/form"
import { Generate } from "@vulkara/core/generate"
import { Git } from "@vulkara/core/git"
import { InstructionDiscovery } from "@vulkara/core/instruction-discovery"
import { Integration } from "@vulkara/core/integration"
import { Job } from "@vulkara/core/job"
import { KV } from "@vulkara/core/kv"
import { Location } from "@vulkara/core/location"
import { Mcp } from "@vulkara/core/mcp/index"
import { McpInstructions } from "@vulkara/core/mcp/instructions"
import { MemoryService } from "@vulkara/core/memory/service"
import { Model } from "@vulkara/core/model"
import { Npm } from "@vulkara/util/npm"
import { Plugin } from "@vulkara/core/plugin"
import { PluginHooks } from "@vulkara/core/plugin/hooks"
import { Provider } from "@vulkara/core/provider"
import { Project } from "@vulkara/core/project"
import { Session } from "@vulkara/core/session"
import { SharedCache } from "@vulkara/core/shared-cache"
import { InstructionEntry } from "@vulkara/core/session/instruction-entry"
import { PersistentPty } from "@vulkara/core/persistent-pty"
import { LocationServiceMap } from "@vulkara/core/location-service-map"
import { AppNodeBuilder } from "@vulkara/core/effect/app-node-builder"
import { Permission } from "@vulkara/core/permission"
import { Reference } from "@vulkara/core/reference"
import { Rpc } from "@vulkara/core/rpc"
import { Skill } from "@vulkara/core/skill"
import { SkillDiscovery } from "@vulkara/core/skill/discovery"
import { Watcher } from "@vulkara/core/filesystem/watcher"
import { Tool } from "@vulkara/core/tool"
import { Vcs } from "@vulkara/core/vcs"
import { WebSearch } from "@vulkara/core/websearch"
import { Worktree } from "@vulkara/core/worktree"
import { WorktreeStrategies } from "@vulkara/core/worktree/strategies"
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
      Artifact.node,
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
