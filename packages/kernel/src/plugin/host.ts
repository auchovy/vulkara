export * as PluginHost from "./host.js"

import { Plugin } from "@vulkara/vkx/effect"
import type { AgentDefinition } from "@vulkara/vkx/effect"
import type { IntegrationMethodRegistration } from "@vulkara/vkx/effect/integration"
import { EventManifest } from "@vulkara/schema/event-manifest"
import type { Event } from "@vulkara/schema/event"
import { ServerConfig } from "@vulkara/schema/mcp"
import type { PluginManifest } from "@vulkara/schema/plugin-manifest"
import { App } from "../app.js"
import { Effect, Schema, Scope, Stream } from "effect"
import { FetchHttpClient, HttpClient } from "effect/http"
import { Global } from "@vulkara/util/global"
import { Agent } from "../agent.js"
import { AISDK } from "../aisdk.js"
import { Command } from "../command.js"
import { Credential } from "../credential.js"
import { Bus } from "../bus.js"
import { Integration } from "../integration.js"
import { IntegrationConnection } from "../integration/connection.js"
import { KV } from "../kv.js"
import { Location } from "../location.js"
import { LocationServiceMap } from "../location-service-map.js"
import { Model } from "../model.js"
import { Mcp } from "../mcp/index.js"
import { MemoryService } from "../memory/service.js"
import { scopeKey, type MemoryRecord, type Subsystem } from "@vulkara/memory"
import { Session } from "../session.js"
import { InstructionEntry } from "../session/instruction-entry.js"
import { PersistentPty } from "../persistent-pty.js"
import { Provider } from "../provider.js"
import { ProviderModels } from "../provider/models.js"
import { Reference } from "../reference.js"
import { Rpc } from "../rpc.js"
import { AbsolutePath, type DeepMutable } from "../schema.js"
import { Skill } from "../skill.js"
import { SkillLocal } from "../skill/local.js"
import { Tool } from "../tool.js"
import { effectiveName } from "../tool/runtime.js"
import { Workspace } from "../workspace.js"
import { Vcs } from "../vcs.js"
import { WebSearch } from "../websearch.js"
import { Worktree } from "../worktree.js"
import { WorktreeStrategies } from "../worktree/strategies.js"
import { Generate } from "../generate.js"
import { Permission } from "../permission.js"
import { Project } from "../project.js"
import { PluginHooks } from "./hooks.js"
import { PluginConfiguration, type Configuration } from "@vulkara/vkx/configuration"
import { PluginInbox } from "./inbox.js"
import { PluginPaths } from "@vulkara/vkx/paths"
import { PluginRuntime } from "./runtime.js"
import { PluginSecrets } from "./secrets.js"
import type { Interface } from "../plugin.js"
import { LayerNode } from "@vulkara/util/effect/layer-node"

const mutable = <T>(value: T) => value as DeepMutable<T>
type RpcEvent = Event.Payload & {
  readonly type: `rpc.${string}`
  readonly location: Location.Ref
  readonly data: Readonly<Record<string, unknown>>
}
const isRpcType = (type: string): type is RpcEvent["type"] => type.startsWith("rpc.")
const isRpcEvent = (event: Event.Payload): event is RpcEvent => isRpcType(event.type)
const isPublicEvent = (event: Event.Payload): event is EventManifest.ServerEvent | RpcEvent =>
  EventManifest.isServer(event) || isRpcEvent(event)
// PMT ISSUE [261228]: register a dedicated agent, its namespaced tools, whitelist and permission boundary together.
export const defineAgent = (input: AgentDefinition, agents: Agent.Interface, tools: Tool.Interface) =>
  Effect.gen(function* () {
    const id = Agent.ID.make(input.id)
    const dedicated = (input.tools ?? []).map((tool) => {
      // PMT ISSUE [261228]: every dedicated tool lives in the agent's namespace so names never collide across agents.
      const registered = {
        ...tool,
        options: { ...tool.options, namespace: input.id },
      }
      const name = effectiveName(registered)
      // PMT ISSUE [261228]: derive the gating action from the source tool because spreading an empty options yields no permission key.
      return { registered, name, action: tool.options?.permission ?? name }
    })
    const available = yield* tools.list()
    // PMT ISSUE [261228]: shared tools keep their global names and contribute the permission action that gates them.
    const shared = (input.shared ?? []).map((name) => ({
      name,
      action: available.find((tool) => tool.id === name)?.options?.permission ?? name,
    }))
    const cleanups: Array<Effect.Effect<void>> = []
    if (dedicated.length > 0) {
      const registration = yield* tools.transform((editor) => {
        editor.namespace({
          name: input.id,
          description: input.description ?? input.name ?? input.id,
        })
        for (const { registered } of dedicated) editor.add(registered)
      })
      cleanups.push(registration.dispose)
    }
    const registration = yield* agents.transform((editor) => {
      editor.update(id, (agent) => {
        agent.name = Agent.Name.make(input.name ?? input.id)
        if (input.description !== undefined) agent.description = input.description
        if (input.system !== undefined) agent.system = input.system
        if (input.model !== undefined) agent.model = input.model
        agent.mode = input.mode ?? "primary"
        agent.hidden = input.hidden ?? true
        if (input.color !== undefined) agent.color = input.color
        if (input.steps !== undefined) agent.steps = input.steps
        if (input.codemode !== undefined) agent.codemode = input.codemode
        // PMT ISSUE [261228]: the whitelist is the only set of tools this agent can see.
        agent.tools = [...dedicated.map(({ name }) => name), ...shared.map(({ name }) => name)]
        // PMT ISSUE [261228]: deny everything by default, then allow only this agent's tools and Code Mode itself.
        const permissions: Permission.Rule[] = [{ action: "*", resource: "*", effect: "deny" }]
        for (const { action } of [...dedicated, ...shared])
          permissions.push({ action, resource: "*", effect: "allow" })
        if (input.codemode?.enabled !== false)
          permissions.push({ action: "execute", resource: "*", effect: "allow" })
        permissions.push(...(input.permissions ?? []))
        agent.permissions = permissions
      })
    })
    cleanups.push(registration.dispose)
    return {
      dispose: Effect.forEach(cleanups, (dispose) => dispose, { discard: true }),
    }
  })

export const make = Effect.fn("PluginHost.make")(function* (
  plugin: Pick<Interface, "list">,
  pluginID: string,
  options?: {
    readonly scope?: Scope.Scope
    readonly configuration?: Configuration
    /** The runtime the plugin's manifest declared, so the host hands out its prepared interpreter. */
    readonly runtime?: PluginManifest.Runtime
  },
) {
  const app = yield* App.Metadata
  const global = yield* Global.Service
  const agents = yield* Agent.Service
  const aisdk = yield* AISDK.Service
  const providers = yield* Provider.Service
  // A probed endpoint is user-supplied, so it gets its own fetch client instead of the graph's transport.
  const providerHTTP = yield* HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer))
  const models = yield* Model.Service
  const commands = yield* Command.Service
  const bus = yield* Bus.Service
  const integration = yield* Integration.Service
  const kv = yield* KV.Service
  const memoryService = yield* MemoryService.Service
  const mcp = yield* Mcp.Service
  const location = yield* Location.Service
  const reference = yield* Reference.Service
  const rpc = yield* Rpc.Service
  const skill = yield* Skill.Service
  const tools = yield* Tool.Service
  const vcs = yield* Vcs.Service
  const websearch = yield* WebSearch.Service
  const generate = yield* Generate.Service
  const generateText = (input: Generate.TextInput) => generate.text(input).pipe(Effect.map((text) => ({ text })))
  const permission = yield* Permission.Service
  const hooks = yield* PluginHooks.Service
  const sessions = yield* Session.Service
  const projects = yield* Project.Service
  const instructionEntries = yield* InstructionEntry.Service
  const persistentPty = yield* PersistentPty.Service
  const locations = yield* LocationServiceMap.Service
  const worktrees = yield* Worktree.Service
  const worktreeStrategies = yield* WorktreeStrategies.Service
  const currentWorktreeStrategies = location.workspaceID ? undefined : worktreeStrategies
  const locationInfo = (current: Location.Interface = location) =>
    new Location.Info({
      directory: current.directory,
      workspaceID: current.workspaceID,
      project: current.project,
    })
  const locationRef = (input?: { readonly location?: { readonly directory?: string; readonly workspace?: string } }) =>
    input?.location === undefined
      ? undefined
      : Location.Ref.make({
          directory: AbsolutePath.make(input.location.directory ?? location.directory),
          workspaceID:
            input.location.workspace === undefined ? location.workspaceID : Workspace.ID.make(input.location.workspace),
        })
  const isCurrentLocation = (ref: Location.Ref) =>
    ref.directory === location.directory && ref.workspaceID === location.workspaceID
  const response = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.map((data) => ({ location: locationInfo(), data })))
  const atLocation = <A, E, R>(ref: Location.Ref, effect: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      return { location: locationInfo(yield* Location.Service), data: yield* effect }
    }).pipe(Effect.provide(locations.get(ref)))

  const sessionPermission = (input: Parameters<Plugin.Context["permission"]["get"]>[0]) =>
    permission
      .get(input.requestID)
      .pipe(
        Effect.flatMap((request) =>
          request?.sessionID === input.sessionID
            ? Effect.succeed(request)
            : Effect.fail(new Error(`Permission request not found: ${input.requestID}`)),
        ),
      )

  const decodeWorktree = Schema.decodeUnknownEffect(Worktree.Info)
  const decodeWorktrees = Schema.decodeUnknownEffect(Schema.Array(Worktree.ListEntry))

  const listAgents = Effect.fn("PluginHost.listAgents")((ref: Location.Ref) =>
    atLocation(
      ref,
      Effect.flatMap(Agent.Service, (agents) => agents.list()),
    ).pipe(Effect.orDie),
  )

  const paths = PluginPaths.make({ home: global.home, id: pluginID })
  // Only a manifest that declared a runtime gets a path, and only once the environment exists: a plugin that declared
  // none keeps its own way of finding an interpreter.
  const runtime =
    options?.runtime === undefined
      ? undefined
      : PluginRuntime.python({ home: global.home, id: pluginID, runtime: options.runtime })
  const secrets = PluginSecrets.make({ home: global.home, id: pluginID })
  const configuration = PluginConfiguration.make({
    home: global.home,
    id: pluginID,
    configuration: options?.configuration,
  })

  // Keep the instance graph's inferred types independent of Session handles.
  const context: Plugin.Context = {
    app,
    location: locationInfo(),
    options: {},
    rpc: Object.assign(rpc.client, { register: rpc.register }),
    paths,
    runtime: { python: runtime },
    secrets,
    config: {
      get: configuration.get,
      update: configuration.update,
      // A listener lives with the instance that registered it: closing the plugin scope drops it.
      onChange: (callback) => {
        const unsubscribe = configuration.onChange(callback)
        if (options?.scope) Effect.runSync(Scope.addFinalizer(options.scope, Effect.sync(unsubscribe)))
      },
    },
    agent: {
      get: (input) => {
        const ref = locationRef(input)
        const output =
          ref && !isCurrentLocation(ref)
            ? listAgents(ref).pipe(
                Effect.map((result) => ({
                  ...result,
                  data: result.data.find((agent) => agent.id === input.agentID),
                })),
              )
            : response(agents.get(input.agentID))
        return output.pipe(
          Effect.flatMap((result) =>
            result.data
              ? Effect.succeed({ ...result, data: result.data })
              : Effect.fail(new Error(`Agent not found: ${input.agentID}`)),
          ),
        )
      },
      list: (input) => {
        const ref = locationRef(input)
        if (ref && !isCurrentLocation(ref)) return listAgents(ref)
        return response(agents.list())
      },
      // PMT ISSUE [261228]: define a dedicated agent with its own instructions, tool whitelist and Code Mode policy.
      define: (input) => defineAgent(input, agents, tools),
      reload: agents.reload,
      transform: (callback) =>
        agents.transform((editor) => {
          callback({
            list: editor.list,
            get: (id) => editor.get(Agent.ID.make(id)),
            default: (id) => editor.default(id === undefined ? undefined : Agent.ID.make(id)),
            update: (id, update) => editor.update(Agent.ID.make(id), update),
            remove: (id) => editor.remove(Agent.ID.make(id)),
          })
        }),
    },
    aisdk: {
      hook: (name, callback, options) => {
        if (name === "sdk") {
          return aisdk.hook.sdk((event) => {
            if (options?.providerID !== undefined && options.providerID !== event.model.providerID) return Effect.void
            const output = {
              model: mutable(event.model),
              package: event.package,
              options: event.options,
              sdk: event.sdk,
            }
            // oxlint-disable-next-line no-restricted-globals -- The generic hook callback remains a union after narrowing by hook name.
            return Reflect.apply(callback, undefined, [output]).pipe(
              Effect.tap(() => Effect.sync(() => (event.sdk = output.sdk))),
            )
          })
        }
        return aisdk.hook.language((event) => {
          if (options?.providerID !== undefined && options.providerID !== event.model.providerID) return Effect.void
          const output = {
            model: mutable(event.model),
            options: event.options,
            sdk: event.sdk,
            language: event.language,
          }
          // oxlint-disable-next-line no-restricted-globals -- The generic hook callback remains a union after narrowing by hook name.
          return Reflect.apply(callback, undefined, [output]).pipe(
            Effect.tap(() => Effect.sync(() => (event.language = output.language))),
          )
        })
      },
    },
    provider: {
      list: () => response(providers.available()),
      get: (input) =>
        providers
          .get(Provider.ID.make(input.providerID))
          .pipe(
            Effect.flatMap((provider) =>
              provider === undefined
                ? Effect.fail(new Error(`Provider not found: ${input.providerID}`))
                : response(Effect.succeed(provider)),
            ),
          ),
      reload: providers.reload,
      models: (input) => ProviderModels.list(providerHTTP, input.baseURL, input.apiKey),
      transform: (callback) =>
        providers.transform((editor) => {
          callback({
            list: editor.list,
            get: (id) => editor.get(Provider.ID.make(id)),
            add: (definition) =>
              editor.add({
                ...definition,
                sourceConnection: definition.sourceConnection && connectionInfo(definition.sourceConnection),
              }),
            update: (id, update) => editor.update(Provider.ID.make(id), update),
            remove: (id) => editor.remove(Provider.ID.make(id)),
            models: {
              set: (id, models) => editor.models.set(Provider.ID.make(id), models),
              update: (providerID, modelID, update) =>
                editor.models.update(Provider.ID.make(providerID), Model.ID.make(modelID), update),
              remove: (providerID, modelID) =>
                editor.models.remove(Provider.ID.make(providerID), Model.ID.make(modelID)),
            },
          })
        }),
    },
    model: {
      list: (input) => response(models.available(input?.types)),
      default: () => response(models.default()),
      reload: models.reload,
      transform: (callback) =>
        models.transform((editor) =>
          callback({
            list: (providerID) => editor.list(providerID === undefined ? undefined : Provider.ID.make(providerID)),
            get: (providerID, modelID) => editor.get(Provider.ID.make(providerID), Model.ID.make(modelID)),
            update: (providerID, modelID, update) =>
              editor.update(Provider.ID.make(providerID), Model.ID.make(modelID), update),
            remove: (providerID, modelID) => editor.remove(Provider.ID.make(providerID), Model.ID.make(modelID)),
            default: {
              get: editor.default.get,
              set: (providerID, modelID) => editor.default.set(Provider.ID.make(providerID), Model.ID.make(modelID)),
            },
            provider: {
              list: editor.provider.list,
              get: (id) => editor.provider.get(Provider.ID.make(id)),
            },
          }),
        ),
    },
    command: {
      list: () => response(commands.list()),
      reload: commands.reload,
      transform: commands.transform,
    },
    credential: {
      activate: (input) => integration.connection.activate(input.credentialID),
    },
    event: {
      // The bus only delivers the requested types, which TypeScript cannot follow through the generic signature.
      subscribe: ((input?: { readonly types?: ReadonlyArray<string> }) => {
        if (!input?.types?.length) return bus.subscribe().pipe(Stream.filter(isPublicEvent))
        const unknown = new Array<string>()
        const [first, ...rest] = input.types.flatMap((type) => {
          if (isRpcType(type)) return [Rpc.eventDefinition(type)]
          const definition = EventManifest.Server.get(type)
          if (!definition) unknown.push(type)
          return definition ? [definition] : []
        })
        const events = first ? bus.subscribe([first, ...rest]) : Stream.never
        if (unknown.length === 0) return events
        return Stream.unwrap(
          Effect.logWarning("ignoring unknown event types", { pluginID, types: unknown }).pipe(Effect.as(events)),
        )
      }) as Plugin.Context["event"]["subscribe"],
    },
    experimental: {
      terminal: {
        read: (input) => persistentPty.read(input.sessionID, input.lines),
      },
      generate: {
        text: generateText,
        image: generate.image,
        decisions: generate.decisions,
      },
      project: {
        // A plugin directory has no Project until it is registered, and a Session cannot exist without one.
        create: (input) =>
          projects.create(AbsolutePath.make(input.directory)).pipe(
            Effect.flatMap((created) =>
              projects.get(created.id).pipe(
                Effect.flatMap((info) => (info ? Effect.succeed(info) : Effect.die("created project missing"))),
              ),
            ),
          ),
      },
    },
    generate: {
      text: generateText,
    },
    integration: {
      list: () => response(integration.list()),
      get: Effect.fn(function* (input) {
        const item = yield* integration.get(Integration.ID.make(input.integrationID))
        if (!item) return yield* Effect.fail(new Error(`Integration not found: ${input.integrationID}`))
        return yield* response(Effect.succeed(item))
      }),
      connect: {
        key: (input) =>
          integration.connection.key({
            integrationID: Integration.ID.make(input.integrationID),
            key: input.key,
            answer: input.answer,
            label: input.label,
          }),
        external: (input) =>
          integration.connection.external({
            integrationID: Integration.ID.make(input.integrationID),
            methodID: Integration.MethodID.make(input.methodID),
            answer: input.answer,
            label: input.label,
          }),
      },
      oauth: {
        connect: (input) =>
          response(
            integration.oauth.connect({
              integrationID: Integration.ID.make(input.integrationID),
              methodID: Integration.MethodID.make(input.methodID),
              answer: input.answer,
              label: input.label,
            }),
          ),
        status: (input) =>
          response(
            integration.oauth.status({
              integrationID: Integration.ID.make(input.integrationID),
              attemptID: Integration.AttemptID.make(input.attemptID),
            }),
          ),
        complete: (input) =>
          integration.oauth.complete({
            integrationID: Integration.ID.make(input.integrationID),
            attemptID: Integration.AttemptID.make(input.attemptID),
            code: input.code,
          }),
        cancel: (input) =>
          integration.oauth.cancel({
            integrationID: Integration.ID.make(input.integrationID),
            attemptID: Integration.AttemptID.make(input.attemptID),
          }),
      },
      command: {
        connect: (input) =>
          response(
            integration.command.connect({
              integrationID: Integration.ID.make(input.integrationID),
              methodID: Integration.MethodID.make(input.methodID),
              label: input.label,
            }),
          ),
        status: (input) =>
          response(
            integration.command.status({
              integrationID: Integration.ID.make(input.integrationID),
              attemptID: Integration.AttemptID.make(input.attemptID),
            }),
          ),
        cancel: (input) =>
          integration.command.cancel({
            integrationID: Integration.ID.make(input.integrationID),
            attemptID: Integration.AttemptID.make(input.attemptID),
          }),
      },
      reload: integration.reload,
      connection: {
        active: (id) => integration.connection.active(Integration.ID.make(id)),
        resolve: (connection) => integration.connection.resolve(connectionInfo(connection)),
        status: (input) =>
          integration.connection.status({
            integrationID: Integration.ID.make(input.integrationID),
            connection: connectionInfo(input.connection),
            status: input.status,
          }),
      },
      transform: (callback) =>
        integration.transform((editor) => {
          callback({
            list: editor.list,
            get: (id) => editor.get(Integration.ID.make(id)),
            update: (id, update) => editor.update(Integration.ID.make(id), update),
            remove: (id) => editor.remove(Integration.ID.make(id)),
            method: {
              list: (id) => editor.method.list(Integration.ID.make(id)),
              update: (input) => editor.method.update(methodImplementation(input)),
              remove: (id, method) =>
                editor.method.remove(Integration.ID.make(id), Schema.decodeUnknownSync(Integration.Method)(method)),
            },
          })
        }),
    },
    mcp: {
      list: (input) => {
        const ref = locationRef(input)
        if (ref && !isCurrentLocation(ref))
          return atLocation(
            ref,
            Effect.flatMap(Mcp.Service, (mcp) => mcp.servers()),
          )
        return response(mcp.servers())
      },
      reload: mcp.reload,
      transform: (callback) =>
        mcp.transform((editor) => {
          callback({
            list: () => editor.list().map(([name, config]) => [name, mutable(config)]),
            get: (name) => mutable(editor.get(name)),
            set: (name, config) => editor.set(name, Schema.decodeUnknownSync(ServerConfig)(config)),
            update: editor.update,
            remove: editor.remove,
          })
        }),
    },
    permission: {
      hook: (name, callback) => hooks.register("permission", name, callback),
      list: (input) => permission.forSession(input.sessionID),
      get: sessionPermission,
      reply: (input) =>
        sessionPermission(input).pipe(
          Effect.andThen(() =>
            permission.reply({ requestID: input.requestID, reply: input.decision, message: input.message }),
          ),
        ),
      // Plain rejections stay defects, as for built-in tools, so they end the step.
      assert: (input) =>
        permission.assert(input).pipe(
          Effect.catchTags({
            "Permission.BlockedError": (error) => Effect.fail(new Tool.Error({ message: error.message, error })),
            "Permission.CorrectedError": (error) => Effect.fail(new Tool.Error({ message: error.feedback, error })),
            "Session.NotFoundError": (error) =>
              Effect.fail(new Tool.Error({ message: `Session not found: ${error.sessionID}`, error })),
          }),
        ),
    },
    plugin: {
      list: () => response(plugin.list()),
    },
    reference: {
      list: () => response(reference.list()),
      reload: reference.reload,
      transform: (callback) =>
        reference.transform((editor) => {
          callback({
            add: (name, source) => editor.add(name, Schema.decodeUnknownSync(Reference.Source)(source)),
            remove: editor.remove,
            list: editor.list,
            get: editor.get,
          })
        }),
    },
    skill: {
      list: () => response(skill.list()),
      local: () => response(Effect.promise(() => SkillLocal.list({ home: global.home }))),
      // A plugin host talks only to this machine; the registry merge lives in the server's skill catalog route.
      catalog: () =>
        response(
          Effect.promise(() => SkillLocal.list({ home: global.home })).pipe(
            Effect.map((skills) => skills.map(SkillLocal.catalogEntry)),
          ),
        ),
      reload: skill.reload,
      transform: (callback) =>
        skill.transform((editor) => {
          callback({
            list: () => mutable(editor.list()),
            get: editor.get,
            // A plugin's own skills keep the plugin id, so the app can list them on the plugin page instead of
            // among the user's installed skills.
            add: (value) => editor.add(Schema.decodeUnknownSync(Skill.Info)({ ...value, plugin: pluginID })),
            update: editor.update,
            remove: editor.remove,
          })
        }),
    },
    storage: storage(kv, pluginID),
    memory: memory(memoryService.subsystem, pluginID),
    inbox: PluginInbox.make(kv, pluginID, { scope: options?.scope }),
    shell: {
      hook: (name, callback) => hooks.register("shell", name, callback),
    },
    tool: {
      transform: tools.transform,
      reload: tools.reload,
      list: tools.list,
      hook: (name, callback) => hooks.register("tool", name, callback),
    },
    vcs: {
      get: () => response(vcs.info()),
      base: () => response(vcs.base()),
      branch: {
        list: (input) => response(vcs.branches({ search: input?.search, limit: input?.limit })),
      },
      status: () => response(vcs.status()),
      diff: (input) => response(vcs.diff(input.mode, { context: input.context, base: input.base })),
      transform: vcs.transform,
      reload: vcs.reload,
    },
    websearch: {
      providers: () => response(websearch.providers()),
      query: (input) =>
        response(
          websearch.query({
            query: input.query,
            providerID: input.providerID === undefined ? undefined : WebSearch.ID.make(input.providerID),
          }),
        ),
      reload: websearch.reload,
      transform: (callback) =>
        websearch.transform((editor) => {
          callback({
            add: (definition) =>
              editor.add({
                id: WebSearch.ID.make(definition.id),
                name: definition.name,
                execute: definition.execute,
              }),
            default: {
              get: editor.default.get,
              set: (selection) =>
                editor.default.set(
                  selection === false || selection === "random" ? selection : WebSearch.ID.make(selection),
                ),
            },
          })
        }),
    },
    worktree: {
      list: worktrees.list,
      create: (input) => worktrees.create(input, currentWorktreeStrategies),
      refresh: (input) => worktrees.refresh(input, currentWorktreeStrategies).pipe(Effect.asVoid),
      remove: (input) => worktrees.remove(input, currentWorktreeStrategies),
      reload: worktreeStrategies.reload,
      transform: (callback) =>
        worktreeStrategies.transform((editor) =>
          callback({
            add: (definition) =>
              editor.add({
                id: Worktree.StrategyID.make(definition.id),
                create: (input) => definition.create(input).pipe(Effect.flatMap(decodeWorktree)),
                remove: (input) => definition.remove(input),
                list: (directory) => definition.list(directory).pipe(Effect.flatMap(decodeWorktrees)),
              }),
          }),
        ),
    },
    session: {
      hook: (name, callback, options) => hooks.register("session", name, callback, options),
      list: sessions.list,
      create: (input) =>
        sessions.create({
          id: input?.id,
          title: input?.title,
          agent: input?.agent,
          model: input?.model,
          metadata: input?.metadata,
          permissions: input?.permissions,
          prompt: input?.prompt,
          ...(input?.parentID === undefined
            ? {
                location:
                  input?.location ??
                  Location.Ref.make({ directory: location.directory, workspaceID: location.workspaceID }),
              }
            : { parentID: input.parentID }),
        }),
      get: (input) => sessions.get(input.sessionID),
      fork: sessions.fork,
      remove: (input) => sessions.remove(input.sessionID),
      switchAgent: sessions.switchAgent,
      switchModel: sessions.switchModel,
      prompt: sessions.prompt,
      generate: (input) => sessions.generate(input).pipe(Effect.map((text) => ({ text }))),
      command: (input) => sessions.command({ ...input, command: input.name }),
      compact: sessions.compact,
      update: Effect.fn(function* (input) {
        yield* sessions.get(input.sessionID)
        if (input.title !== undefined) yield* sessions.rename({ sessionID: input.sessionID, title: input.title })
        if (input.metadata !== undefined)
          yield* sessions.setMetadata({ sessionID: input.sessionID, metadata: input.metadata })
        if (input.permissions !== undefined)
          yield* sessions.setPermissions({ sessionID: input.sessionID, permissions: input.permissions })
      }),
      move: sessions.move,
      synthetic: sessions.synthetic,
      interrupt: (input) =>
        sessions
          .interrupt(input.sessionID, { resume: input.resume })
          .pipe(Effect.map((interrupted) => ({ interrupted }))),
      wait: (input) => sessions.wait(input.sessionID),
      context: (input) => sessions.context(input.sessionID),
      inbox: {
        list: (input) => sessions.inbox(input.sessionID),
        cancel: (input) => sessions.cancelInbox(input),
        // An inbox item changes delivery only between the two modes, so steer and queue are the whole update.
        update: (input) =>
          input.delivery === "steer" ? sessions.steerInbox(input) : sessions.queueInbox(input),
      },
      instructions: {
        entry: {
          list: Effect.fn(function* (input) {
            yield* sessions.get(input.sessionID)
            return yield* instructionEntries.list(input.sessionID)
          }),
          put: Effect.fn(function* (input) {
            const key = yield* Schema.decodeUnknownEffect(InstructionEntry.Key)(input.key)
            yield* sessions.get(input.sessionID)
            yield* instructionEntries.put({ ...input, key })
          }),
          remove: Effect.fn(function* (input) {
            const key = yield* Schema.decodeUnknownEffect(InstructionEntry.Key)(input.key)
            yield* sessions.get(input.sessionID)
            yield* instructionEntries.remove({ ...input, key })
          }),
        },
      },
    },
  }
  return context
})

export const requirements = LayerNode.group([
  App.node,
  Agent.node,
  AISDK.node,
  Provider.node,
  Model.node,
  Command.node,
  Bus.node,
  Integration.node,
  KV.node,
  MemoryService.node,
  Mcp.node,
  Location.node,
  Project.node,
  Reference.node,
  Rpc.node,
  Skill.node,
  Tool.node,
  Vcs.node,
  WebSearch.node,
  Worktree.node,
  WorktreeStrategies.node,
  Generate.node,
  Permission.node,
  PluginHooks.node,
  Session.node,
  InstructionEntry.node,
  PersistentPty.node,
  LocationServiceMap.node,
  Global.node,
])

export function storage(kv: KV.Interface, pluginID: string): Plugin.Context["storage"] {
  const namespace = `plugin:${pluginID
    .split("")
    .map((value) => value.charCodeAt(0).toString(16).padStart(4, "0"))
    .join("")}:`
  return {
    get: (key) => kv.get(namespace + key),
    set: (key, value) => kv.set(namespace + key, value),
    remove: (key) => kv.remove(namespace + key),
    scan: (options) =>
      kv
        .scan({
          prefix: namespace + options.prefix,
          after: options.after === undefined ? undefined : namespace + options.after,
          limit: options.limit,
        })
        .pipe(
          Effect.map((result) => {
            const entries = result.entries.map((entry) => ({
              key: entry.key.slice(namespace.length),
              value: entry.value,
            }))
            if (result.next === undefined) return { entries }
            return { entries, next: result.next.slice(namespace.length) }
          }),
        ),
  }
}

/**
 * A plugin's own memories. They live in the same `memory` table as the user's entries, isolated
 * by the `plugin:<id>` scope; the turn pipeline never queries that scope, so a plugin memory
 * stays visible only to its owner. The ownership check on update/forget is what keeps a plugin
 * from editing or deleting the user's rows.
 */
export function memory(subsystem: Subsystem, pluginID: string): Plugin.Context["memory"] {
  const scope = scopeKey("plugin", pluginID)
  const owned = (id: string) =>
    Effect.promise(() => subsystem.get(id)).pipe(
      Effect.map((record) => (record?.scope === "plugin" && record.pluginID === pluginID ? record : undefined)),
    )
  const entry = (record: MemoryRecord) => ({
    id: record.id,
    text: record.text,
    tags: record.tags,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  })
  return {
    list: () => Effect.promise(() => subsystem.list(scope)).pipe(Effect.map((page) => page.records.map(entry))),
    search: (query, options) =>
      Effect.promise(() => subsystem.search({ query, scopes: [scope], limit: options?.limit ?? 20 })).pipe(
        Effect.map((result) => result.records.map(entry)),
      ),
    save: (input) =>
      input.text.trim().length === 0
        ? Effect.succeed(undefined)
        : Effect.promise(() =>
            subsystem.save({ scope: "plugin", pluginID, type: "convention", text: input.text, tags: input.tags }),
          ).pipe(Effect.map((result) => entry(result.record))),
    update: (input) =>
      owned(input.id).pipe(
        Effect.flatMap((record) =>
          record === undefined
            ? Effect.succeed(undefined)
            : Effect.promise(() => subsystem.update(input.id, { text: input.text, tags: input.tags })).pipe(
                Effect.map((next) => (next === undefined ? undefined : entry(next))),
              ),
        ),
      ),
    forget: (id) =>
      owned(id).pipe(
        Effect.flatMap((record) =>
          record === undefined ? Effect.succeed(false) : Effect.promise(() => subsystem.remove(id)),
        ),
      ),
  }
}

function methodImplementation(input: IntegrationMethodRegistration): Integration.Implementation {
  if ("authorize" in input) {
    const refresh = input.refresh
    return {
      integrationID: Integration.ID.make(input.integrationID),
      method: { ...input.method, id: Integration.MethodID.make(input.method.id) },
      authorize: (answer) =>
        input.authorize(answer).pipe(
          Effect.map((authorization) => {
            if (authorization.mode === "auto") {
              return {
                ...authorization,
                callback: authorization.callback.pipe(Effect.map(credential)),
              }
            }
            return {
              ...authorization,
              callback: (code: string) => authorization.callback(code).pipe(Effect.map(credential)),
            }
          }),
        ),
      ...(refresh ? { refresh: (value: Credential.OAuth) => refresh(value).pipe(Effect.map(credential)) } : {}),
      ...(input.label ? { label: input.label } : {}),
    }
  }
  if (input.method.type === "env") {
    return {
      integrationID: Integration.ID.make(input.integrationID),
      method: input.method,
    }
  }
  if (input.method.type === "command") {
    return {
      integrationID: Integration.ID.make(input.integrationID),
      method: { ...input.method, id: Integration.MethodID.make(input.method.id) },
    }
  }
  if (input.method.type === "external") {
    return {
      integrationID: Integration.ID.make(input.integrationID),
      method: { ...input.method, id: Integration.MethodID.make(input.method.id) },
    }
  }
  return {
    integrationID: Integration.ID.make(input.integrationID),
    method: input.method,
  }
}

function connectionInfo(
  connection:
    | (Omit<IntegrationConnection.CredentialInfo, "id"> & { readonly id: string })
    | IntegrationConnection.EnvInfo,
): IntegrationConnection.Info {
  return connection.type === "credential" ? { ...connection, id: Credential.ID.make(connection.id) } : connection
}

function credential(value: Credential.OAuth) {
  return Credential.OAuth.make({ ...value, methodID: Integration.MethodID.make(value.methodID) })
}
