import { Database } from "@vulkara/kernel/database/database"
import { App } from "@vulkara/kernel/app"
import { LayerNode } from "@vulkara/util/effect/layer-node"
// PMT ISSUE [261228]: 组合根需要以自定义 Knowledge 依赖节点替换 PluginBuiltin 节点。
import { makeGlobalNode, Node } from "@vulkara/util/effect/app-node"
import { fetchLayer, httpClient, httpFetch } from "@vulkara/util/effect/app-node-platform"
import { AppNodeBuilder } from "@vulkara/kernel/effect/app-node-builder"
import { Bus } from "@vulkara/kernel/bus"
import { EventLogger } from "@vulkara/kernel/event-logger"
import { FileSystemSearch } from "@vulkara/kernel/filesystem/search"
import { Credential } from "@vulkara/kernel/credential"
import { Config } from "@vulkara/kernel/config"
import { PermissionSaved } from "@vulkara/kernel/permission/saved"
import { PtyTicket } from "@vulkara/kernel/pty/ticket"
import { PersistentPty } from "@vulkara/kernel/persistent-pty"
import { Project } from "@vulkara/kernel/project"
import { Worktree } from "@vulkara/kernel/worktree"
import { Session } from "@vulkara/kernel/session"
import { SessionExecution } from "@vulkara/kernel/session/execution"
import { SessionStore } from "@vulkara/kernel/session/store"
// PMT ISSUE [261228]: 知识库服务与搜索工具从独立 @vulkara/knowledge 包引入。
import { Knowledge } from "@vulkara/knowledge"
// PMT ISSUE [261228]: 知识库搜索工具随独立包迁出，改为组合根显式导入并注入。
import { KnowledgeTools } from "@vulkara/knowledge/tool"
import { Instance } from "@vulkara/kernel/instance/service"
import { SessionTransfer } from "@vulkara/kernel/session/transfer"
import { InstructionEntry } from "@vulkara/kernel/session/instruction-entry"
import { ShellSelect } from "@vulkara/kernel/shell/select"
import { Job } from "@vulkara/kernel/job"
import { KV } from "@vulkara/kernel/kv"
import { Mcp } from "@vulkara/kernel/mcp/index"
import { Global } from "@vulkara/util/global"
import { FSUtil } from "@vulkara/util/fs-util"
import { InstructionDiscovery } from "@vulkara/kernel/instruction-discovery"
import { LocationServiceMap } from "@vulkara/kernel/location-service-map"
import { LocationActivity } from "@vulkara/kernel/location-activity"
import { ModelsDev } from "@vulkara/kernel/models-dev"
import { PluginBuiltin } from "@vulkara/kernel/plugin/builtin"
import { WebrightTool } from "@vulkara/webright"
import { SessionRestart } from "@vulkara/kernel/session/execution/restart"
import { Schedule } from "@vulkara/kernel/schedule"
import { PluginUpdate } from "@vulkara/kernel/plugin/update"
import { SdkPlugins } from "@vulkara/kernel/plugin/sdk"
import { WellKnown } from "@vulkara/kernel/wellknown"
import { Workspace } from "@vulkara/kernel/workspace"
import { Watcher } from "@vulkara/kernel/filesystem/watcher"
import { FileWatch } from "@vulkara/kernel/filesystem/file-watch"
import { Fleet } from "./fleet/fleet"
import { HttpRouter } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
// PMT ISSUE [261228]: 构造 PluginBuiltin 注入层需要 Effect.gen 读取 Knowledge.Service。
import { Context, Effect, Layer, Option } from "effect"
import { Api } from "./api"
import { ServerAuth } from "./auth"
import { CorsConfig } from "./cors"
import { handlers } from "./handlers"
import { authorizationLayer } from "./middleware/authorization"
import { schemaErrorLayer } from "./middleware/schema-error"
import { ServerPairing } from "./pairing"
import { layer } from "./location"
import { formLocationLayer } from "./middleware/form-location"
import { sessionLocationLayer } from "./middleware/session-location"
import { ServerInfo } from "./server-info"
import type { ServerOptions } from "./options"

const applicationServiceNodes = [
  Global.node,
  FSUtil.node,
  Database.node,
  KV.node,
  Bus.node,
  EventLogger.node,
  httpClient,
  Job.node,
  Project.node,
  Project.sweepNode,
  Worktree.node,
  Session.node,
  Session.sweepNode,
  SessionStore.node,
  SessionExecution.node,
  Knowledge.node,
  Instance.node,
  SessionTransfer.node,
  InstructionEntry.node,
  SdkPlugins.node,
  PluginUpdate.node,
  PermissionSaved.node,
  PtyTicket.node,
  PersistentPty.node,
  Credential.node,
  WellKnown.node,
  ServerPairing.node,
  LocationServiceMap.node,
  LocationActivity.node,
  SessionRestart.node,
  Schedule.node,
  Workspace.node,
  FileWatch.node,
  Fleet.node,
] as const
const applicationServices = LayerNode.group(applicationServiceNodes)

export function createRoutes(
  options: ServerOptions = {},
  serviceURLs: () => ReadonlyArray<string> = () => [],
  overrides: LayerNode.Replacements = [],
) {
  return makeRoutes(
    options.password
      ? ServerAuth.Config.configLayer({ password: Option.some(options.password) })
      : ServerAuth.Config.layer,
    options,
    serviceURLs,
    overrides,
  )
}

type InstanceNode = (
  replacements: () => LayerNode.Replacements,
) => LayerNode.Provider<Instance.Service, never, typeof Node.tags.values.global>

export function createEmbeddedRoutes(
  options: ServerOptions = {},
  overrides: LayerNode.Replacements = [],
  instances?: InstanceNode,
) {
  return makeRoutes(ServerAuth.Config.configLayer({ password: Option.none() }), options, () => [], overrides, instances)
}

function makeRoutes<AuthError, AuthServices>(
  auth: Layer.Layer<ServerAuth.Config, AuthError, AuthServices>,
  options: ServerOptions,
  serviceURLs: () => ReadonlyArray<string>,
  // Runtime-profile replacements (e.g. workerd) applied after the standard set, so later entries win.
  overrides: LayerNode.Replacements,
  instances?: InstanceNode,
) {
  const standard: LayerNode.Replacements = [
    Database.node.replace(Database.configured(options.database)),
    PersistentPty.node.replace(PersistentPty.configured(options.pty)),
    Bus.node.replace(Bus.configured({ persist: options.events?.persist })),
    App.node.replace(App.configured(options.app)),
    ModelsDev.node.replace(ModelsDev.configured(options.models)),
    httpFetch.replace(fetchLayer(options.fetch)),
    Watcher.node.replace(Watcher.configured({ enabled: options.fs?.filewatcher })),
    FileWatch.node.replace(FileWatch.configured({ enabled: options.fs?.filewatcher })),
    FileSystemSearch.node.replace(FileSystemSearch.configured({ fff: options.fs?.fff })),
    Global.node.replace(Global.layerWith(options.config?.directory ? { config: options.config.directory } : {})),
    Config.node.replace(
      Config.configured({
        project: options.config?.project,
        claude: options.config?.claude,
        file: options.config?.file,
        content: options.config?.content,
      }),
    ),
    InstructionDiscovery.node.replace(InstructionDiscovery.configured({ project: options.config?.project })),
    ShellSelect.node.replace(ShellSelect.configured({ gitbash: options.windows?.gitbash })),
    Mcp.node.replace(
      Mcp.configured({
        clientInfo: {
          name: "opencode",
          version: options.app?.version ?? "unknown",
        },
      }),
    ),
    Fleet.node.replace(Fleet.configured({ enabled: options.fleet?.enabled ?? false })),
    // PMT ISSUE [261228]: 组合根注入知识库工具插件，并将 Knowledge 服务实例闭包传入，避免 kernel 依赖知识库包。
    PluginBuiltin.node.replace(
      makeGlobalNode({
        service: PluginBuiltin.Service,
        layer: Layer.effect(
          PluginBuiltin.Service,
          Effect.gen(function* () {
            const knowledge = yield* Knowledge.Service
            return PluginBuiltin.Service.of({
              pre: [WebrightTool.Plugin, KnowledgeTools.make(knowledge)],
              post: [],
            })
          }),
        ),
        deps: [Knowledge.node],
      }),
    ),
  ]
  const build = (overrides: LayerNode.Replacements) => {
    const replacements: LayerNode.Replacements = [
      ...standard,
      // Private instances resolve this list lazily so they inherit the complete host graph, including the selector.
      ...(instances ? [Instance.node.replace(instances(() => replacements))] : []),
      ...overrides,
    ]
    return AppNodeBuilder.build(applicationServices, replacements)
  }
  return build(overrides).pipe(
    Layer.flatMap((context) => {
      const services = Layer.succeedContext(context)
      const requestServices = Layer.merge(
        Layer.succeedContext(
          Context.pick(
            Database.Service,
            Credential.Service,
            PermissionSaved.Service,
            PluginUpdate.Service,
            Project.Service,
            Knowledge.Service,
            WellKnown.Service,
          )(context),
        ),
        ServerInfo.layer(serviceURLs, Context.get(context, Global.Service).tmp, options.app),
      )
      const api = HttpApiBuilder.layer(Api, { openapiPath: "/openapi.json" }).pipe(
        Layer.provide(handlers.pipe(Layer.provide(services), Layer.provide(Layer.succeed(CorsConfig, options)))),
        Layer.provide(formLocationLayer),
        Layer.provide(sessionLocationLayer),
        Layer.provide(layer),
        Layer.provide(authorizationLayer),
        Layer.provide(schemaErrorLayer),
        Layer.provide(auth),
        HttpRouter.provideRequest(requestServices),
        Layer.provideMerge(services),
        Layer.provideMerge(HttpRouter.layer),
      )
      return api
    }),
  )
}
