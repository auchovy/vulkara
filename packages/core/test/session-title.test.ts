import { beforeEach, expect } from "bun:test"
import {
  AIError,
  InvalidRequestError,
  LLMClient,
  LLMEvent,
  LanguageModel,
  Message,
  SystemPart,
  TransportError,
  ai,
  tool,
  type LLMRequest,
} from "@vulkara/ai/effect"
import { OpenAIChat } from "@vulkara/ai/protocols"
import { Agent } from "@vulkara/core/agent"
import { Database } from "@vulkara/core/database/database"
import { AppNodeBuilder } from "@vulkara/core/effect/app-node-builder"
import { llmClient } from "@vulkara/core/effect/app-node-platform"
import { LayerNode } from "@vulkara/util/effect/layer-node"
import { Bus } from "@vulkara/core/bus"
import { SessionEvent } from "@vulkara/core/session/event"
import { SessionMessage } from "@vulkara/core/session/message"
import { SessionProjector } from "@vulkara/core/session/projector"
import { SessionRunnerModel } from "@vulkara/core/session/runner/model"
import { SessionTable } from "@vulkara/core/session/sql"
import { SessionStore } from "@vulkara/core/session/store"
import { SessionTitle } from "@vulkara/core/session/title"
import { PluginHooks } from "@vulkara/core/plugin/hooks"
import { PluginSupervisor } from "@vulkara/core/plugin/supervisor"
import { Location } from "@vulkara/core/location"
import { Session } from "@vulkara/core/session"
import { Project } from "@vulkara/core/project"
import { ProjectTable } from "@vulkara/core/project/sql"
import { App } from "@vulkara/core/app"
import { Model } from "@vulkara/core/model"
import { Provider } from "@vulkara/core/provider"
import { AbsolutePath } from "@vulkara/core/schema"
import { Money } from "@vulkara/schema/money"
import { DateTime, Deferred, Effect, Exit, Fiber, Layer, Schema, Stream } from "effect"
import { TestClock } from "effect/testing"
import { testEffect } from "./lib/effect"

let requests: LLMRequest[] = []
let selectedSmall: Model.Info | undefined
let selectedPrimary: Model.Info | undefined
let selections: Array<Session.Info["model"]> = []
const model = LanguageModel.make({
  id: "title-model",
  provider: "test",
  route: OpenAIChat.route,
})
const smallModel = LanguageModel.make({
  id: "title-small",
  provider: "test",
  route: OpenAIChat.route,
})
const cost = [
  {
    input: Money.USDPerMillionTokens.make(1),
    output: Money.USDPerMillionTokens.make(2),
    cache: {
      read: Money.USDPerMillionTokens.make(0.1),
      write: Money.USDPerMillionTokens.make(0.5),
    },
  },
]
const providerRejected = (input: { readonly message: string }) =>
  new AIError({ reason: new InvalidRequestError(input) })

const successfulTitle = () =>
  Stream.make(
    LLMEvent.textDelta({ id: "title", text: "Generated Title\n" }),
    LLMEvent.stepFinish({
      index: 0,
      reason: { normalized: "stop" },
      usage: {
        inputTokens: 15,
        outputTokens: 6,
        nonCachedInputTokens: 10,
        cacheReadInputTokens: 3,
        cacheWriteInputTokens: 2,
        reasoningTokens: 2,
      },
    }),
    LLMEvent.finish({
      reason: { normalized: "stop" },
    }),
  )
let titleStream: () => Stream.Stream<LLMEvent, AIError> = successfulTitle
const client = Layer.mock(LLMClient.Service)({
  stream: (request: LLMRequest) => {
    requests.push(request)
    return titleStream()
  },
  generate: () => Effect.die("unused"),
})
const models = Layer.mock(SessionRunnerModel.Service)({
  resolve: (session) => {
    selections.push(session.model)
    return Effect.succeed(
      SessionRunnerModel.resolved(session.model?.id === "title-small" ? smallModel : model, {
        capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
        cost,
        limit: { context: 200_000, output: 32_000 },
        variant: session.model?.variant,
      }),
    )
  },
})
const smallModels = Layer.mock(Model.Service, {
  small: () => Effect.succeed(selectedSmall),
  get: (_providerID, modelID) => Effect.succeed(modelID === selectedPrimary?.id ? selectedPrimary : undefined),
})
const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      Bus.node,
      SessionProjector.node,
      SessionStore.node,
      Agent.node,
      PluginHooks.node,
      SessionTitle.node,
    ]),
    [
      llmClient.replace(client),
      Model.node.replace(smallModels),
      SessionRunnerModel.node.replace(models),
      Location.node.replace(Location.boundNode({ directory: AbsolutePath.make("/project") })),
      PluginSupervisor.node.replace(PluginSupervisor.empty),
    ],
  ),
)

const insertSession = (id: Session.ID, title?: string, created?: number, model?: Model.Ref) =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    yield* db
      .insert(ProjectTable)
      .values({ id: Project.ID.global, worktree: AbsolutePath.make("/project"), sandboxes: [] })
      .onConflictDoNothing()
      .run()
      .pipe(Effect.orDie)
    yield* db
      .insert(SessionTable)
      .values({
        id,
        project_id: Project.ID.global,
        slug: id,
        directory: "/project",
        title,
        model,
        time_created: created,
        version: "test",
      })
      .onConflictDoNothing()
      .run()
      .pipe(Effect.orDie)
  })

const prompt = (sessionID: Session.ID, text: string) =>
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const messageID = SessionMessage.ID.create()
    yield* bus.publish(SessionEvent.InboxEnqueued, {
      sessionID,
      inboxID: messageID,
      item: { type: "user", payload: { text }, delivery: "steer" },
    })
    yield* bus.publish(SessionEvent.InboxDelivered, {
      sessionID,
      inboxID: messageID,
    })
  })

// Retried attempts sleep between rounds, so advance the test clock while the generation runs.
const generateTitle = (sessionID: Session.ID) =>
  Effect.gen(function* () {
    const title = yield* SessionTitle.Service
    const fiber = yield* title.generate(sessionID).pipe(Effect.forkScoped)
    yield* Effect.forEach(Array.from({ length: 20 }), () => TestClock.adjust("1 second"), { discard: true })
    yield* Fiber.join(fiber)
  })

const small = Model.Info.make({
  ...Model.Info.default(Provider.ID.make("test"), Model.ID.make("title-small")),
  family: Model.Family.make("gpt-luna"),
  capabilities: { tools: false, input: ["text"], output: ["text"] },
  variants: [
    { id: Model.VariantID.make("low") },
    { id: Model.VariantID.make("none") },
    { id: Model.VariantID.make("high") },
  ],
})
const lowSmall = Model.Info.make({
  ...small,
  variants: [{ id: Model.VariantID.make("low") }, { id: Model.VariantID.make("high") }],
})

beforeEach(() => {
  requests = []
  selectedSmall = undefined
  selectedPrimary = undefined
  selections = []
  titleStream = successfulTitle
})

const enableTitleAgent = Effect.gen(function* () {
  const agents = yield* Agent.Service
  yield* agents.transform((editor) => {
    editor.update(Agent.ID.make("title"), (agent) => {
      agent.mode = "primary"
      agent.hidden = true
      agent.system = "You are a title generator."
    })
  })
})

it.effect("generates a title from the sole user message and renames the session", () =>
  Effect.gen(function* () {
    yield* enableTitleAgent
    const sessionID = Session.ID.make("ses_title_generate")
    yield* insertSession(sessionID)
    yield* prompt(sessionID, "Help me debug the failing build")

    const store = yield* SessionStore.Service
    yield* generateTitle(sessionID)

    expect(requests).toHaveLength(1)
    expect(requests[0]?.headers).toEqual({
      "x-vulkara-session-id": sessionID,
      "x-session-affinity": sessionID,
      "X-Session-Id": sessionID,
      "User-Agent": App.useragent(App.make()),
      "x-vulkara-project": Project.ID.global,
      "x-vulkara-session": sessionID,
      "x-vulkara-client": "opencode",
    })
    expect(requests[0]?.promptCacheKey).toBe(sessionID)
    expect(requests[0]?.tools).toEqual([])
    expect(requests[0]?.system.map((part) => part.text)).toEqual(["You are a title generator."])
    expect(JSON.stringify(requests[0]?.messages)).toContain("Help me debug the failing build")
    const renamed = yield* store.get(sessionID)
    expect(renamed?.title).toBe("Generated Title")
    expect(renamed?.tokens).toEqual({ input: 10, output: 4, reasoning: 2, cache: { read: 3, write: 2 } })
    expect(renamed?.cost).toBeCloseTo(0.0000233)
  }),
)

it.effect("runs title hooks instead of context hooks", () =>
  Effect.gen(function* () {
    yield* enableTitleAgent
    const sessionID = Session.ID.make("ses_title_hook")
    yield* insertSession(sessionID)
    yield* prompt(sessionID, "Redact this message")

    const hooks = yield* PluginHooks.Service
    let contexts = 0
    yield* hooks.register("session", "context", () => Effect.sync(() => contexts++))
    yield* hooks.register("session", "title", (event) =>
      Effect.sync(() => {
        expect(event.sessionID).toBe(sessionID)
        expect(event.system.map((part) => part.text)).toEqual(["You are a title generator."])
        event.system.push(SystemPart.make("Prefer short titles."))
        event.messages = [Message.user("[redacted]")]
        event.options.maxTokens = 32
        event.options.reasoningEffort = "low"
      }),
    )

    yield* generateTitle(sessionID)

    expect(contexts).toBe(0)
    expect(requests).toHaveLength(1)
    expect(requests[0]?.system.map((part) => part.text)).toEqual(["You are a title generator.", "Prefer short titles."])
    expect(JSON.stringify(requests[0]?.messages)).not.toContain("Redact this message")
    expect(requests[0]?.maxTokens).toBe(32)
    expect(requests[0]?.providerOptions).toEqual({ reasoningEffort: "low" })
  }),
)

it.effect("uses a hook-provided title without a model request", () =>
  Effect.gen(function* () {
    yield* enableTitleAgent
    const sessionID = Session.ID.make("ses_title_result")
    yield* insertSession(sessionID)
    yield* prompt(sessionID, "Hello")

    const hooks = yield* PluginHooks.Service
    yield* hooks.register("session", "title", (event) =>
      Effect.sync(() => {
        event.result = "Plugin Title"
      }),
    )

    yield* generateTitle(sessionID)

    expect(requests).toHaveLength(0)
    const store = yield* SessionStore.Service
    expect((yield* store.get(sessionID))?.title).toBe("Plugin Title")
  }),
)

it.effect("uses a small model from the primary provider", () =>
  Effect.gen(function* () {
    selectedSmall = small
    yield* enableTitleAgent
    const sessionID = Session.ID.make("ses_title_small_model")
    yield* insertSession(sessionID)
    yield* prompt(sessionID, "Use a small model for this title")

    yield* generateTitle(sessionID)

    expect(requests.map((request) => String(request.model.id))).toEqual(["title-small"])
    expect(selections[1]?.variant).toBe(Model.VariantID.make("none"))
    const store = yield* SessionStore.Service
    expect((yield* store.get(sessionID))?.title).toBe("Generated Title")
  }),
)

it.effect("falls back to the primary model when the small model fails", () =>
  Effect.gen(function* () {
    titleStream = () =>
      requests.length === 1 ? Stream.fail(providerRejected({ message: "Small model unavailable" })) : successfulTitle()
    selectedSmall = lowSmall
    yield* enableTitleAgent
    const sessionID = Session.ID.make("ses_title_small_fallback")
    yield* insertSession(
      sessionID,
      undefined,
      undefined,
      Model.Ref.make({
        providerID: Provider.ID.make("test"),
        id: Model.ID.make("title-model"),
        variant: Model.VariantID.make("high"),
      }),
    )
    yield* prompt(sessionID, "Fall back when title generation fails")

    const attempted: Model.Ref[] = []
    const hooks = yield* PluginHooks.Service
    yield* hooks.register("session", "model.request", (event) =>
      Effect.sync(() => {
        attempted.push(event.model)
      }),
    )

    yield* generateTitle(sessionID)

    expect(requests.map((request) => String(request.model.id))).toEqual(["title-small", "title-model"])
    expect(attempted.map((model) => String(model.variant))).toEqual(["low", "high"])
    const store = yield* SessionStore.Service
    expect((yield* store.get(sessionID))?.title).toBe("Generated Title")
  }),
)

const primaryRef = (variant?: string) =>
  Model.Ref.make({
    providerID: Provider.ID.make("test"),
    id: Model.ID.make("title-model"),
    ...(variant ? { variant: Model.VariantID.make(variant) } : {}),
  })
const primaryInfo = (variants: string[]) =>
  Model.Info.make({
    ...Model.Info.default(Provider.ID.make("test"), Model.ID.make("title-model")),
    variants: variants.map((id) => ({ id: Model.VariantID.make(id) })),
  })

const titleAttempts = (sessionID: Session.ID, text: string, variant?: string) =>
  Effect.gen(function* () {
    yield* enableTitleAgent
    yield* insertSession(sessionID, undefined, undefined, primaryRef(variant))
    yield* prompt(sessionID, text)
    const attempted: Model.Ref[] = []
    const hooks = yield* PluginHooks.Service
    yield* hooks.register("session", "model.request", (event) =>
      Effect.sync(() => {
        attempted.push(event.model)
      }),
    )
    yield* generateTitle(sessionID)
    const store = yield* SessionStore.Service
    return { attempted: attempted.map((model) => String(model.variant)), title: (yield* store.get(sessionID))?.title }
  })

it.effect("uses the primary model at its lowest variant without a small model", () =>
  Effect.gen(function* () {
    selectedPrimary = primaryInfo(["none", "low", "high"])
    const result = yield* titleAttempts(
      Session.ID.make("ses_title_primary_lowest"),
      "Title with the lowest variant",
      "high",
    )
    expect(result.attempted).toEqual(["none"])
    expect(result.title).toBe("Generated Title")
  }),
)

it.effect("falls back to the selected primary variant when the lowest variant fails", () =>
  Effect.gen(function* () {
    titleStream = () =>
      requests.length === 1 ? Stream.fail(providerRejected({ message: "Variant rejected" })) : successfulTitle()
    selectedPrimary = primaryInfo(["low", "high"])
    const result = yield* titleAttempts(
      Session.ID.make("ses_title_primary_fallback"),
      "Fall back to the selection",
      "high",
    )
    expect(result.attempted).toEqual(["low", "high"])
    expect(result.title).toBe("Generated Title")
  }),
)

it.effect("uses the selected primary variant when no lower variant exists", () =>
  Effect.gen(function* () {
    selectedPrimary = primaryInfo(["high", "max"])
    const result = yield* titleAttempts(Session.ID.make("ses_title_primary_selected"), "No lower variant here", "high")
    expect(result.attempted).toEqual(["high"])
    expect(result.title).toBe("Generated Title")
  }),
)

it.effect("keeps the primary default variant instead of a low variant that may enable reasoning", () =>
  Effect.gen(function* () {
    selectedPrimary = primaryInfo(["low", "high"])
    const result = yield* titleAttempts(
      Session.ID.make("ses_title_primary_default"),
      "Default may not reason",
      undefined,
    )
    expect(result.attempted).toEqual(["default"])
    expect(result.title).toBe("Generated Title")
  }),
)

it.effect("uses the primary none variant from its default variant", () =>
  Effect.gen(function* () {
    selectedPrimary = primaryInfo(["none", "low", "high"])
    const result = yield* titleAttempts(Session.ID.make("ses_title_primary_none"), "Disable reasoning", undefined)
    expect(result.attempted).toEqual(["none"])
    expect(result.title).toBe("Generated Title")
  }),
)

it.effect("generates from the first user message after later messages exist", () =>
  Effect.gen(function* () {
    yield* enableTitleAgent
    const sessionID = Session.ID.make("ses_title_second_message")
    yield* insertSession(sessionID)
    yield* prompt(sessionID, "First message")
    yield* prompt(sessionID, "Second message")

    const store = yield* SessionStore.Service
    yield* generateTitle(sessionID)

    expect(requests).toHaveLength(1)
    expect(JSON.stringify(requests[0]?.messages)).toContain("First message")
    expect(JSON.stringify(requests[0]?.messages)).not.toContain("Second message")
    expect((yield* store.get(sessionID))?.title).toBe("Generated Title")
  }),
)

it.effect("retries a legacy persisted fallback title", () =>
  Effect.gen(function* () {
    yield* enableTitleAgent
    const sessionID = Session.ID.make("ses_title_legacy")
    const created = Date.parse("2026-07-30T18:45:03.662Z")
    yield* insertSession(sessionID, "New session - 2026-07-30T18:45:03.662Z", created)
    yield* prompt(sessionID, "Retry the legacy title")

    yield* generateTitle(sessionID)

    const store = yield* SessionStore.Service
    expect(requests).toHaveLength(1)
    expect((yield* store.get(sessionID))?.title).toBe("Generated Title")
  }),
)

it.effect("generates a title for an explicitly requested child session", () =>
  Effect.gen(function* () {
    yield* enableTitleAgent
    const sessionID = Session.ID.make("ses_title_child")
    const { db } = yield* Database.Service
    yield* db
      .insert(ProjectTable)
      .values({ id: Project.ID.global, worktree: AbsolutePath.make("/project"), sandboxes: [] })
      .onConflictDoNothing()
      .run()
      .pipe(Effect.orDie)
    yield* db
      .insert(SessionTable)
      .values({
        id: sessionID,
        project_id: Project.ID.global,
        parent_id: Session.ID.make("ses_title_parent"),
        slug: sessionID,
        directory: "/project",
        version: "test",
      })
      .onConflictDoNothing()
      .run()
      .pipe(Effect.orDie)
    yield* prompt(sessionID, "Do this subtask")

    yield* generateTitle(sessionID)
    const store = yield* SessionStore.Service
    expect(requests).toHaveLength(1)
    expect((yield* store.get(sessionID))?.title).toBe("Generated Title")
  }),
)

it.effect("does not generate when the title agent is removed", () =>
  Effect.gen(function* () {
    const sessionID = Session.ID.make("ses_title_no_agent")
    yield* insertSession(sessionID)
    yield* prompt(sessionID, "Help me debug the failing build")

    const store = yield* SessionStore.Service
    yield* generateTitle(sessionID)

    expect(requests).toHaveLength(0)
    const untouched = yield* store.get(sessionID)
    expect(untouched?.title).toBeUndefined()
  }),
)

it.effect("regenerates an existing title using the title agent", () =>
  Effect.gen(function* () {
    yield* enableTitleAgent
    const sessionID = Session.ID.make("ses_title_regenerate")
    yield* insertSession(sessionID, "Original title")
    yield* prompt(sessionID, "Investigate the login failure")
    const events = yield* Bus.Service
    const assistantMessageID = SessionMessage.ID.create()
    yield* events.publish(SessionEvent.Step.Started, {
      sessionID,
      assistantMessageID,
      agent: Agent.ID.make("build"),
      model: Model.Ref.make({ id: Model.ID.make("title-model"), providerID: Provider.ID.make("test") }),
      started: 0,
    })
    yield* events.publish(SessionEvent.Reasoning.Started, { sessionID, assistantMessageID, ordinal: 0 })
    yield* events.publish(SessionEvent.Reasoning.Ended, {
      sessionID,
      assistantMessageID,
      ordinal: 0,
      text: "Private reasoning that should not appear",
    })
    yield* events.publish(SessionEvent.Text.Started, { sessionID, assistantMessageID, ordinal: 1 })
    yield* events.publish(SessionEvent.Text.Ended, {
      sessionID,
      assistantMessageID,
      ordinal: 1,
      text: "The actual issue is expired OAuth credentials.",
    })
    yield* prompt(sessionID, "Switch to fixing OAuth token refresh")

    yield* generateTitle(sessionID)

    const store = yield* SessionStore.Service
    expect(requests).toHaveLength(1)
    expect(requests[0]?.system.map((part) => part.text)).toEqual(["You are a title generator."])
    expect(JSON.stringify(requests[0]?.messages)).toContain("Investigate the login failure")
    expect(JSON.stringify(requests[0]?.messages)).toContain("The actual issue is expired OAuth credentials.")
    expect(JSON.stringify(requests[0]?.messages)).toContain("Switch to fixing OAuth token refresh")
    expect(JSON.stringify(requests[0]?.messages)).not.toContain("Private reasoning that should not appear")
    expect((yield* store.get(sessionID))?.title).toBe("Generated Title")
  }),
)

it.effect("keeps the fork suffix when a forked session regenerates its title", () =>
  Effect.gen(function* () {
    yield* enableTitleAgent
    const parentID = Session.ID.make("ses_title_fork_parent")
    const sessionID = Session.ID.make("ses_title_fork_child")
    yield* insertSession(parentID, "Parent")
    const { db } = yield* Database.Service
    yield* db
      .insert(SessionTable)
      .values({
        id: sessionID,
        project_id: Project.ID.global,
        slug: sessionID,
        directory: "/project",
        title: "Parent (fork #1)",
        fork_session_id: parentID,
        fork_boundary: { type: "through", messageID: SessionMessage.ID.make("msg_fork_boundary") },
        time_created: 0,
        version: "test",
      })
      .run()
      .pipe(Effect.orDie)
    yield* prompt(sessionID, "Investigate the login failure")

    yield* generateTitle(sessionID)

    const store = yield* SessionStore.Service
    expect((yield* store.get(sessionID))?.title).toBe("Generated Title (fork #1)")
  }),
)

it.effect("bounds regeneration context while preserving the original request and recent conversation", () =>
  Effect.gen(function* () {
    yield* enableTitleAgent
    const sessionID = Session.ID.make("ses_title_regenerate_bounded")
    yield* insertSession(sessionID, "Original title")
    yield* prompt(sessionID, `ORIGINAL_GOAL ${"a".repeat(3_000)} OMITTED_ORIGINAL_END`)
    yield* prompt(sessionID, `OMITTED_OLD_CONTEXT ${"b".repeat(9_000)} RECENT_GOAL`)

    yield* generateTitle(sessionID)

    const content = requests[0]?.messages[0]?.content[0]
    expect(content?.type).toBe("text")
    if (content?.type !== "text") return
    expect(content.text.length).toBeLessThanOrEqual(8_000)
    expect(content.text).toContain("ORIGINAL_GOAL")
    expect(content.text).toContain("RECENT_GOAL")
    expect(content.text).not.toContain("OMITTED_ORIGINAL_END")
    expect(content.text).not.toContain("OMITTED_OLD_CONTEXT")
  }),
)

it.effect("preserves the existing title when regeneration fails", () =>
  Effect.gen(function* () {
    yield* enableTitleAgent
    const sessionID = Session.ID.make("ses_title_regenerate_failure")
    yield* insertSession(sessionID, "Original title")
    yield* prompt(sessionID, "Fail to regenerate this title")
    titleStream = () => Stream.fail(providerRejected({ message: "Provider unavailable" }))

    yield* generateTitle(sessionID)

    const store = yield* SessionStore.Service
    expect(requests).toHaveLength(3)
    expect((yield* store.get(sessionID))?.title).toBe("Original title")
  }),
)

it.effect("retries a failed title request in the background", () =>
  Effect.gen(function* () {
    yield* enableTitleAgent
    const sessionID = Session.ID.make("ses_title_retry")
    yield* insertSession(sessionID)
    yield* prompt(sessionID, "Retry this title")
    titleStream = () =>
      requests.length === 1 ? Stream.fail(providerRejected({ message: "Provider unavailable" })) : successfulTitle()

    yield* generateTitle(sessionID)

    const store = yield* SessionStore.Service
    expect(requests).toHaveLength(2)
    expect((yield* store.get(sessionID))?.title).toBe("Generated Title")
  }),
)

it.effect("does not rename after a failed title stream", () =>
  Effect.gen(function* () {
    yield* enableTitleAgent
    const sessionID = Session.ID.make("ses_title_stream_failure")
    yield* insertSession(sessionID)
    yield* prompt(sessionID, "Fail this title stream")
    titleStream = () =>
      Stream.fail(
        new AIError({
          reason: new TransportError({ message: "Disconnected", transport: "http", operation: "request" }),
        }),
      )

    yield* generateTitle(sessionID)

    const store = yield* SessionStore.Service
    expect(requests).toHaveLength(3)
    expect((yield* store.get(sessionID))?.title).toBeUndefined()
  }),
)

it.effect("preserves a manual rename completed while generation is in flight", () =>
  Effect.gen(function* () {
    yield* enableTitleAgent
    const sessionID = Session.ID.make("ses_title_manual_rename")
    yield* insertSession(sessionID)
    yield* prompt(sessionID, "Generate this title")
    const started = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()
    titleStream = () =>
      Stream.unwrap(
        Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.as(successfulTitle()),
        ),
      )
    const title = yield* SessionTitle.Service
    const fiber = yield* title.generate(sessionID).pipe(Effect.forkScoped)
    yield* Deferred.await(started)
    const events = yield* Bus.Service
    yield* events.publish(SessionEvent.Renamed, { sessionID, title: "Manual title" })
    yield* Deferred.succeed(release, undefined)
    yield* Fiber.join(fiber)

    const store = yield* SessionStore.Service
    expect(requests).toHaveLength(1)
    expect((yield* store.get(sessionID))?.title).toBe("Manual title")
  }),
)

const stepTitleModel = () =>
  SessionRunnerModel.resolved(model, {
    capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
    cost,
    limit: { context: 200_000, output: 32_000 },
  })

it.effect("generates a blocking step title as a synthetic tail message on the primary context", () =>
  Effect.gen(function* () {
    const sessionID = Session.ID.make("ses_step_title")
    yield* insertSession(sessionID)
    yield* prompt(sessionID, "排查流式渲染卡顿")
    const store = yield* SessionStore.Service
    const messages = yield* store.context(sessionID)
    const request = ai.request({
      model,
      system: SystemPart.make("Primary agent system."),
      messages: [Message.user("排查流式渲染卡顿"), Message.assistant("先看日志。")],
      tools: [tool({ name: "grep", description: "Search", input: Schema.Struct({}) })],
      promptCacheKey: sessionID,
      maxTokens: 4096,
    })
    titleStream = () =>
      Stream.make(
        LLMEvent.textDelta({ id: "title", text: "  \"排查并发流式热点\"。 \n" }),
        LLMEvent.finish({ reason: { normalized: "stop" } }),
      )

    const title = yield* SessionTitle.Service
    const generated = yield* title.stepTitle({ sessionID, model: stepTitleModel(), request, messages })

    expect(generated).toBe("排查并发流式热点")
    expect(requests).toHaveLength(1)
    const sent = requests[0]!
    expect(sent.system).toEqual(request.system)
    expect(sent.tools).toEqual(request.tools)
    expect(sent.promptCacheKey).toBe(sessionID)
    expect(sent.maxTokens).toBe(4096)
    expect(sent.toolChoice).toEqual({ type: "none" })
    expect([...sent.messages.slice(0, -1)]).toEqual([...request.messages])
    const last = sent.messages.at(-1)
    expect(last?.role).toBe("user")
    const text = last?.content.find((part) => part.type === "text")
    expect(text?.type === "text" ? text.text : "").toStartWith(
      "请描述你下一阶段的工作，并为这个新步骤生成一个简短标题。直接快速给出标题，不要过度思考或解释。\n\n当前用户请求：\n排查流式渲染卡顿\n\n<conversation>\n",
    )
    expect(text?.type === "text" ? text.text : "").toContain("只回复这个标题：一行中文，不超过 15 个字符，不加引号、编号、Markdown 或结尾标点。")
    expect(text?.type === "text" ? text.text : "").not.toContain("上一个步骤组标题")
    expect(request.messages).toHaveLength(2)
  }),
)

it.effect("tells the step title request not to repeat the previous stage title", () =>
  Effect.gen(function* () {
    const sessionID = Session.ID.make("ses_step_title_repeat")
    yield* insertSession(sessionID)
    yield* prompt(sessionID, "继续排查问题")
    const store = yield* SessionStore.Service
    const messages = [
      ...(yield* store.context(sessionID)),
      SessionMessage.Assistant.make({
        id: SessionMessage.ID.create(),
        type: "assistant",
        agent: Agent.ID.make("build"),
        model: Model.Ref.make({ id: Model.ID.make("title-model"), providerID: Provider.ID.make("test") }),
        metadata: { stepTitle: "检查日志" },
        content: [
          SessionMessage.AssistantText.make({ type: "text", text: "日志已看完。" }),
          SessionMessage.AssistantReasoning.make({ type: "reasoning", text: "开始下一阶段。" }),
        ],
        time: { created: DateTime.makeUnsafe(1) },
      }),
    ]
    const request = ai.request({
      model,
      system: SystemPart.make("Primary agent system."),
      messages: [Message.user("继续排查问题")],
    })
    titleStream = () =>
      Stream.make(
        LLMEvent.textDelta({ id: "title", text: "继续修复问题" }),
        LLMEvent.finish({ reason: { normalized: "stop" } }),
      )

    const title = yield* SessionTitle.Service
    const generated = yield* title.stepTitle({ sessionID, model: stepTitleModel(), request, messages })

    expect(generated).toBe("继续修复问题")
    const last = requests[0]?.messages.at(-1)
    const text = last?.content.find((part) => part.type === "text")
    expect(text?.type === "text" ? text.text : "").toContain(
      "上一个步骤组标题是「检查日志」，新标题不能与它相同。",
    )
  }),
)

it.effect("avoids the title of the group a continuation step still belongs to", () =>
  Effect.gen(function* () {
    const sessionID = Session.ID.make("ses_step_title_continuation")
    yield* insertSession(sessionID)
    yield* prompt(sessionID, "继续排查问题")
    const store = yield* SessionStore.Service
    const step = (title: string, createdAt: number) =>
      SessionMessage.Assistant.make({
        id: SessionMessage.ID.create(),
        type: "assistant",
        agent: Agent.ID.make("build"),
        model: Model.Ref.make({ id: Model.ID.make("title-model"), providerID: Provider.ID.make("test") }),
        metadata: { stepTitle: title },
        content: [SessionMessage.AssistantReasoning.make({ type: "reasoning", text: "继续分析。" })],
        time: { created: DateTime.makeUnsafe(createdAt) },
      })
    const messages = [
      ...(yield* store.context(sessionID)),
      step("检查日志", 1),
      step("核对配置", 2),
    ]
    const request = ai.request({
      model,
      system: SystemPart.make("Primary agent system."),
      messages: [Message.user("继续排查问题")],
    })
    titleStream = () =>
      Stream.make(
        LLMEvent.textDelta({ id: "title", text: "修复配置问题" }),
        LLMEvent.finish({ reason: { normalized: "stop" } }),
      )

    const title = yield* SessionTitle.Service
    yield* title.stepTitle({ sessionID, model: stepTitleModel(), request, messages })

    const last = requests[0]?.messages.at(-1)
    const text = last?.content.find((part) => part.type === "text")
    expect(text?.type === "text" ? text.text : "").toContain(
      "上一个步骤组标题是「检查日志」，新标题不能与它相同。",
    )
  }),
)

it.effect("propagates a step title failure instead of falling back", () =>
  Effect.gen(function* () {
    const sessionID = Session.ID.make("ses_step_title_failure")
    yield* insertSession(sessionID)
    yield* prompt(sessionID, "触发标题失败")
    const store = yield* SessionStore.Service
    const messages = yield* store.context(sessionID)
    const request = ai.request({
      model,
      system: SystemPart.make("Primary agent system."),
      messages: [Message.user("触发标题失败")],
    })
    titleStream = () => Stream.fail(providerRejected({ message: "Provider unavailable" }))

    const title = yield* SessionTitle.Service
    const exit = yield* title.stepTitle({ sessionID, model: stepTitleModel(), request, messages }).pipe(Effect.exit)

    expect(Exit.isFailure(exit)).toBe(true)
    expect(requests).toHaveLength(1)
  }),
)
