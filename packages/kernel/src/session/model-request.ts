export * as SessionModelRequest from "./model-request.js"

import {
  ai,
  GENERATION_KEYS,
  type GenerationOptionsFields,
  LanguageModel,
  type LLM,
  type LLMRequest,
  Message,
  type SystemPart,
} from "@vulkara/ai/effect"
import type { StreamOptions } from "@vulkara/ai/route"
import type {
  SessionCompaction,
  SessionContext,
  SessionGenerate,
  SessionRequest,
  SessionRequestKind,
  SessionTitle,
} from "@vulkara/vkx/effect/session"
// PMT ISSUE [261227]: 请求接口仍以 Agent 类型描述调用方入参，恢复被误删的类型导入。
import type { Agent } from "@vulkara/schema/agent"
import { Model } from "@vulkara/schema/model"
import { Cause, Context, Effect, Layer, Result, Stream } from "effect"
import { HttpClientRequest, HttpClientResponse } from "effect/http"
// PMT ISSUE [261226]: 注入来源与记录项改用统一的 ContextReport 契约，装配规则改由 Assemble 提供。
// PMT ISSUE [261227]: 输出预算、媒体规则与请求装配规则迁入上下文模块，core 只保留 flow 与插件适配。
import { Assemble, ContextReport, Gates, Media, Request } from "@vulkara/context"
import { makeLocationNode } from "@vulkara/util/effect/app-node"
import { App } from "../app.js"
import { Instructions } from "../instructions/index.js"
import { ModelIdentity } from "../instructions/model-identity.js"
import { Permission } from "../permission.js"
import { PluginHooks } from "../plugin/hooks.js"
import { QuestionTool } from "../tool/plugin/question.js"
import { Tool } from "../tool.js"
import { SessionAffinity } from "./affinity.js"
import type { SessionContextSnapshot } from "./context-snapshot.js"
import { SessionModelTransport } from "./model-transport.js"
import { ProjectInstructions } from "./project-instructions.js"
import { SessionRunnerModel } from "./runner/model.js"
import { SessionSchema } from "./schema.js"
import { SessionSystemPrompt } from "./system-prompt.js"
import { toLLMMessages } from "./runner/to-llm-message.js"
import type { SessionMessage } from "./message.js"

/** Tool errors, plus the user declining a permission or dismissing a question. */
export type ExecuteError = Tool.Error | Permission.DeclinedError | QuestionTool.CancelledError

export interface Prepared<Event = SessionRequest> {
  readonly event: Event
  readonly request: LLMRequest
  readonly options: StreamOptions
  readonly retry: (event: PluginHooks.Domains["session"]["retry"]) => Effect.Effect<void>
  /** Runs a tool call against the tools this request advertised. */
  readonly executeTool: (
    input: Parameters<Tool.Snapshot["execute"]>[0],
  ) => Effect.Effect<Tool.NormalizedResult, ExecuteError>
}

export interface Input {
  readonly session: SessionSchema.Info
  readonly agent: Agent.ID
  readonly model: SessionRunnerModel.Resolved
  readonly tools?: Tool.Snapshot
  readonly system: Array<SystemPart>
  readonly messages: Array<Message>
  readonly toolChoice?: LLM.LLMRequestInput["toolChoice"]
  /** Only the durable runner may use a stateful WebSocket. */
  readonly webSocket?: "session"
  /** Prompt size, measured by the provider or estimated. The default output limit leaves room for it. */
  readonly inputTokens?: { readonly measured: number; readonly estimated: number }
}

/** The default output limit: the catalog limit, fitted to the room the prompt leaves in the context window. */
// PMT ISSUE [261227]: 输出预算规则统一由上下文模块的 Request.outputLimit 提供，core 保留兼容导出。
export const outputLimit = Request.outputLimit

// PMT ISSUE [261226]: 清理旧的层级编号注释，只描述易变段本身的行为。
/** The volatile parts of the system prefix; snapshotted per session, reread only on rebuild. */
export const volatileParts = (input: {
  readonly agent: Agent.Info
  readonly tools: Tool.Snapshot
  readonly project?: string
  readonly sessionPrompt?: string
  /** Catalog identity for assembly-time family resolution; absent keeps the unresolved fallback. */
  readonly catalog?: Model.Info
}) => {
  const toolNames = input.tools.definitions.map((tool) => tool.name)
  // PMT ISSUE [261226]: 易变段的排序与缺省裁剪规则由统一装配模块决定，core 只渲染领域文本。
  return Assemble.volatileParts({
    // A custom agent prompt passes through untouched; otherwise the one template is rendered here, into the
    // frozen snapshot, rather than spliced over the assembled prefix at request time.
    agent: input.agent.system ? input.agent.system : SessionSystemPrompt.make(toolNames),
    // PMT ISSUE [261226]: 清理旧的 P4 阶段编号注释。
    // Identity rides the frozen volatile parts, not the epoch ledger: a model switch is a snapshot
    // invalidation key (context_snapshot.model_id), so the block rebakes with the family prompt while the
    // instruction baseline stays untouched (model-identity.ts doc contract).
    ...(input.catalog
      ? {
          identity: ModelIdentity.identity({
            name: input.catalog.name,
            ref: Model.Ref.make({ providerID: input.catalog.providerID, id: input.catalog.modelID }),
          }),
        }
      : {}),
    ...(input.project ? { project: ProjectInstructions.block(input.project) } : {}),
    ...(input.sessionPrompt ? { session: Assemble.sessionBlock(input.sessionPrompt) } : {}),
  })
}

/**
 * The frozen volatile parts followed by the epoch-frozen baseline, in cache order.
 *
 * Nothing that changes while an epoch runs may enter this array: the provider caches the longest common
 * prefix, so a runtime change here invalidates every cached token behind it. Runtime changes reach the
 * model as appended notices (`withNotices`), never as a new system part.
 */
// PMT ISSUE [261227]: 冻结系统段前缀的组装规则（来源键、基线与 metadata）由上下文模块的 Request 提供；
// core 公开签名仍保留 Instructions.Rendered，避免调用方被结构化窄类型污染。
export const assembleSystem = (
  parts: ReadonlyArray<SessionContextSnapshot.VolatilePart>,
  initial: ReadonlyArray<Instructions.Rendered>,
) => Request.assembleSystem(parts, initial)

export const baseTranscript = (input: {
  readonly agent: Agent.Info
  readonly model: SessionRunnerModel.Resolved
  readonly tools: Tool.Snapshot
  readonly initial: ReadonlyArray<Instructions.Rendered>
  /** Runtime instruction changes, appended to the conversation tail. Absent leaves the request byte-identical. */
  readonly l4?: ReadonlyArray<{ readonly key: string; readonly text: string; readonly seq?: number }>
  /** The Project's own instructions, reread for every Step and rendered ahead of the baseline. */
  readonly project?: string
  /** This Session's own instructions, the most specific source in the request. */
  readonly sessionPrompt?: string
  readonly messages: ReadonlyArray<SessionMessage.Info>
  /** Frozen parts from the session snapshot; defaults to live values. */
  readonly volatile?: ReadonlyArray<SessionContextSnapshot.VolatilePart>
}) => {
  const providerMetadataKey = input.model.model.route.providerMetadataKey ?? input.model.model.provider
  return {
    providerMetadataKey,
    system: assembleSystem(input.volatile ?? volatileParts({ ...input, catalog: input.model.catalog }), input.initial),
    messages: withNotices(toLLMMessages(input.messages, input.model.ref, providerMetadataKey), input.l4 ?? []),
  }
}

/**
 * Appends runtime instruction notices to the conversation tail instead of the system prefix.
 *
 * The prefix is the provider's cache key, so a notice inside it invalidates every cached token behind the
 * point it was spliced in. A notice states that a frozen source changed; appending it keeps the prefix
 * byte-identical while still telling the model the new value. Each notice is self-contained under its key,
 * so the model reads the newest statement for that key rather than reconstructing a diff.
 */
const withNotices = (
  messages: Array<Message>,
  notices: ReadonlyArray<{ readonly key: string; readonly text: string; readonly seq?: number }>,
): Array<Message> => {
  if (notices.length === 0) return messages
  // Append only. A notice must never edit a message the provider may already have cached: rewriting one
  // byte inside an earlier message invalidates every cached token behind it. The runner writes the same
  // text durably at this same position, so the next Step reads an identical tail and its prefix still matches.
  // PMT ISSUE [261227]: 通知尾部追加规则由上下文模块的 Request.withNotices 提供，core 只构造 UserMessage。
  return [...Request.withNotices(messages, notices, (text) => Message.make({ role: "user", content: text }))]
}

/** The appended form of runtime instruction notices: one self-contained block per key. */
// PMT ISSUE [261226]: 通知渲染规则统一由 ContextAssemble 提供。
export const renderNotices = Assemble.renderNotices

/** One entry inside an injected source, such as a single instruction file. */
export const ContextItem = ContextReport.RenderedItem

/** One source the request injected ahead of the conversation, in system order. */
export const ContextSource = ContextReport.Rendered
export type ContextSource = ContextReport.Rendered

/** What the finished request injected ahead of the conversation, for the transcript. */
// PMT ISSUE [261227]: 来源 metadata 读取与 hook 来源转换统一由上下文模块的 Request 提供。
export const contextSources = Request.contextSources

/** Context a hook injected outside the system prefix, reported by the hook event for the transcript. */
export const hookContextSources = Request.hookContextSources

// PMT ISSUE [261227]: 媒体替换只改 content，必须重建 AI 消息类实例，避免降低路径的 instanceof 判断失效。
const rebuildMessage = (message: Message): Message => Message.make(message)

// PMT ISSUE [261227]: 不支持媒体替换与图片体积预算规则统一由上下文模块的 Media 提供，core 只注入类重建。
export const unsupportedParts = (
  messages: LLMRequest["messages"],
  capabilities: Model.Capabilities,
  provider?: string,
) => Media.unsupportedParts(messages, capabilities, provider, rebuildMessage)

export const boundImages = (messages: LLMRequest["messages"]) =>
  Media.boundImages(messages, rebuildMessage)

type Definitions = PluginHooks.Domains["session"]["context"]["tools"]

/** Builds the model request for each session flow. Each entry runs its own plugin hook. */
export interface Interface {
  readonly primary: (input: Input) => Effect.Effect<Prepared<SessionContext>>
  readonly compaction: (input: Input) => Effect.Effect<Prepared<SessionCompaction>>
  readonly generate: (input: Input) => Effect.Effect<Prepared<SessionGenerate>>
  readonly title: (input: Input) => Effect.Effect<Prepared<SessionTitle>>
}

export class Service extends Context.Service<Service, Interface>()("@vulkara/SessionModelRequest") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const hooks = yield* PluginHooks.Service
    const transport = yield* SessionModelTransport.Service
    const app = yield* App.Metadata
    const prepare = Effect.fn("SessionModelRequest.prepare")(function* <
      S extends SessionRequest & { tools?: Definitions },
    >(kind: SessionRequestKind, input: Input, shape: (draft: SessionRequest, tools: Definitions) => Effect.Effect<S>) {
      const session = input.session
      const model = input.model
      const scope = { sessionID: session.id, agent: input.agent, model: model.ref, kind }
      const tools = input.tools ?? {
        definitions: [],
        execute: () => new Tool.Error({ message: "Tools are not available for this request" }),
      }
      // Remember which tool each definition object came from. Hooks rename a tool by moving
      // its definition to a new key, so after the hook we find the tool by object identity.
      // Definitions are shared across steps and sessions, and hooks may edit schemas in place,
      // so each hook gets a deep copy.
      const given = new Map(
        tools.definitions.map(
          (t) => [{ description: t.description, input: JSON.parse(JSON.stringify(t.inputSchema)) }, t] as const,
        ),
      )
      // Hooks see the default output limit and may change or remove it. Titles and generate keep the provider default,
      // because their reasoning is hard to budget.
      // The frozen segment snapshot must be taken before the hook runs: the event carries this
      // same array by reference, so anything read afterwards could already be rewritten.
      // PMT ISSUE [261226]: 冻结段指纹条目的生成规则由 ContextAssemble 提供，core 只提供来源键。
      const frozen = input.system.map((part, index) =>
        Assemble.frozenEntry(index, { text: part.text, sourceKey: contextSources([part])[0]?.key }),
      )
      const shaped = yield* shape(
        {
          sessionID: session.id,
          model: model.ref,
          system: input.system,
          messages: input.messages,
          options:
            kind === "primary"
              // PMT ISSUE [261227]: 窗口余量常量统一取自上下文模块的 Request。
              ? { maxTokens: outputLimit(model.limit, input.inputTokens, Request.WINDOW_HEADROOM) }
              : kind === "compaction"
                ? { maxTokens: outputLimit(model.limit, input.inputTokens) }
                : {},
        },
        Object.fromEntries(Array.from(given, ([d, t]) => [t.name, d])),
      )
      // The hook may append to and rewrite the assembled tail, never the frozen segment — a
      // rewritten prefix silently corrupts provider cache accounting, so there is no warn-and-send
      // path: the violation throws as a LayerViolation defect and the request is refused before it
      // can reach `ai.request` below. Hooks that only touch messages/tools/options, or append
      // system parts after the segment, pass untouched.
      // PMT ISSUE [261226]: hook 侧对比条目映射改由 ContextAssemble 提供，门禁本身不变。
      Gates.checkTailOnly(frozen, shaped.system.map((part, index) => Assemble.gatedEntry(frozen, index, part)))
      // Match by identity first, then by key. Entries matching neither were invented by a
      // hook and are dropped. `t.name` stays the real name so execution can map renames back.
      const byName = new Map(tools.definitions.map((t) => [t.name, t]))
      const hooked = new Map(
        Object.entries(shaped.tools ?? {}).flatMap(([name, d]) => {
          const t = given.get(d) ?? byName.get(name)
          return t ? [[name, { ...t, description: d.description, inputSchema: d.input }] as const] : []
        }),
      )
      const entries = Object.entries(shaped.options)
      const generation = Object.fromEntries(entries.filter(([k]) => GENERATION_KEYS.has(k))) as GenerationOptionsFields
      const providerOptions = Object.fromEntries(entries.filter(([k]) => !GENERATION_KEYS.has(k)))
      const affinity = SessionAffinity.get(session)
      const base = ai.request({
        model: model.model,
        headers: {
          "x-vulkara-session-id": session.id,
          ...(session.parentID ? { "x-vulkara-parent-session-id": session.parentID } : {}),
          "x-session-affinity": affinity,
          "X-Session-Id": affinity,
          ...(session.parentID ? { "x-parent-session-id": session.parentID } : {}),
          "User-Agent": App.useragent(app),
          "x-vulkara-project": session.projectID,
          "x-vulkara-session": affinity,
          "x-vulkara-client": app.name,
        },
        // TODO: Persist cache lineage so nested forks reuse the root session's cache key.
        promptCacheKey: /^ses_[0-9a-f]{64}$/.test(affinity) ? affinity.slice(4) : affinity,
        cache: model.cache?.ttl === undefined ? undefined : { ttl: model.cache.ttl },
        system: shaped.system,
        // No image-budget pass here: replacing an older image in place rewrites a message the provider may
        // already have cached, breaking the prefix at that message. Images leave the transcript only when a
        // compaction folds the history into a summary, which is the one place the prefix is allowed to move.
        messages: unsupportedParts(shaped.messages, model.capabilities, model.model.provider),
        tools: Array.from(hooked, ([name, t]) => ({ ...t, name })),
        toolChoice: input.toolChoice,
        ...generation,
        providerOptions: Object.keys(providerOptions).length === 0 ? undefined : providerOptions,
      })

      const baseURL = base.model.route.endpoint.baseURL
      const modelHook = yield* hooks.trigger("session", "model.request", {
        ...scope,
        baseURL,
        headers: { ...base.headers },
      })
      const route =
        modelHook.baseURL !== undefined && modelHook.baseURL !== baseURL
          ? base.model.route.with({ endpoint: { baseURL: modelHook.baseURL } })
          : base.model.route
      const request = {
        ...base,
        model: route === base.model.route ? base.model : LanguageModel.update(base.model, { route }),
        headers: Object.keys(modelHook.headers).length === 0 ? undefined : modelHook.headers,
      }
      const hasHttpHooks =
        (yield* hooks.has("session", "http.request", model.ref.providerID)) ||
        (yield* hooks.has("session", "http.response", model.ref.providerID))
      const http: StreamOptions["http"] = hasHttpHooks
        ? (req, handler) =>
            Effect.gen(function* () {
              const request = yield* HttpClientRequest.toWeb(req)
              const before = yield* hooks.trigger("session", "http.request", { ...scope, request })
              // A hook that kept the request object cannot have replaced its body, so the original body is sent as is.
              // Reading it back would hold a second full copy of the request, screenshots included, for the whole call.
              const sent =
                before.request === request
                  ? HttpClientRequest.setBody(HttpClientRequest.fromWeb(request), req.body)
                  : before.request.body
                    ? HttpClientRequest.bodyUint8Array(
                        HttpClientRequest.fromWeb(before.request),
                        new Uint8Array(yield* Effect.promise(() => before.request.clone().arrayBuffer())),
                        before.request.headers.get("content-type") ?? undefined,
                      )
                    : HttpClientRequest.fromWeb(before.request)
              const res = yield* handler(sent)
              const after = yield* hooks.trigger("session", "http.response", {
                ...scope,
                request: before.request,
                response: new Response(
                  [204, 205, 304].includes(res.status) ? null : yield* Stream.toReadableStreamEffect(res.stream),
                  { status: res.status, headers: res.headers },
                ),
              })
              return HttpClientResponse.fromWeb(sent, after.response)
            })
        : undefined
      // HTTP hooks wrap every HTTP request, including the WebSocket fallback path. The route decides
      // which transport actually carries the request, so both hook families are always offered.
      const webSocket =
        input.webSocket === "session" && model.transport === "websocket"
          ? transport.bind(
              session.id,
              {
                handshake: (connect) =>
                  hooks
                    .trigger("session", "experimental.ws.handshake", {
                      ...scope,
                      url: connect.url,
                      headers: connect.headers,
                    })
                    .pipe(Effect.map((event) => ({ url: event.url, headers: event.headers }))),
                send: (frame) =>
                  hooks
                    .trigger("session", "experimental.ws.send", { ...scope, frame })
                    .pipe(Effect.map((event) => event.frame)),
                receive: (frame) =>
                  hooks
                    .trigger("session", "experimental.ws.receive", { ...scope, frame })
                    .pipe(Effect.map((event) => event.frame)),
              },
              model.chunkTimeout,
            )
          : undefined

      return {
        event: shaped,
        request,
        options: { ...(http ? { http } : {}), ...(webSocket ? { webSocket } : {}) },
        retry: (event: Parameters<Prepared["retry"]>[0]) =>
          hooks.trigger("session", "retry", event).pipe(Effect.asVoid),
        // Permission.assert and the question tool throw declines as defects so tools cannot
        // catch them and turn a "no" into model-visible output. Recover them here as failures,
        // including declines a tool rethrew and its wrapper attached to a Tool.Error, as Promise
        // plugin tools do.
        executeTool: (call: Parameters<Prepared["executeTool"]>[0]) =>
          tools.execute({ ...call, definitions: hooked }).pipe(
            Effect.catchCauseFilter(
              (cause) => {
                const decline = cause.reasons
                  .map((r) => (Cause.isDieReason(r) ? r.defect : Cause.isFailReason(r) ? r.error.error : undefined))
                  .find(
                    (value): value is Permission.DeclinedError | QuestionTool.CancelledError =>
                      value instanceof Permission.DeclinedError || value instanceof QuestionTool.CancelledError,
                  )
                return decline ? Result.succeed(decline) : Result.fail(cause)
              },
              (decline) => Effect.fail(decline),
            ),
          ),
      }
    })

    const agentHook =
      (name: "context" | "compaction" | "generate", agent: Agent.ID) => (draft: SessionRequest, tools: Definitions) =>
        hooks.trigger("session", name, { ...draft, agent, tools })

    return Service.of({
      primary: (input) => prepare("primary", input, agentHook("context", input.agent)),
      compaction: (input) => prepare("compaction", input, agentHook("compaction", input.agent)),
      generate: (input) => prepare("generate", input, agentHook("generate", input.agent)),
      title: (input) => prepare("title", input, (draft) => hooks.trigger("session", "title", draft)),
    })
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [PluginHooks.node, SessionModelTransport.node, App.node],
})
