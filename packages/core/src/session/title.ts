export * as SessionTitle from "./title.js"

import {
  AIError,
  InvalidProviderOutputError,
  LLMClient,
  LLMEvent,
  Message,
  SystemPart,
  type LLMRequest,
} from "@vulkara/ai/effect"
import type { StreamOptions } from "@vulkara/ai/route"
import type { Agent } from "@vulkara/schema/agent"
import { Context, DateTime, Effect, Layer, Option, Stream } from "effect"
import { Database } from "../database/database.js"
import { Bus } from "../bus.js"
import { makeLocationNode } from "@vulkara/util/effect/app-node"
import { isExactRootFallback } from "@vulkara/util/session-title-fallback"
import { llmClient } from "../effect/app-node-platform.js"
import { SessionContext } from "./context.js"
import { SessionEvent } from "./event.js"
import { SessionHistory } from "./history.js"
import { SessionRunnerModel } from "./runner/model.js"
import { SessionSchema } from "./schema.js"
import { SessionUsage } from "./usage.js"
import { SessionStore } from "./store.js"
import type { SessionMessage } from "./message.js"
import { SessionRecentText } from "./recent-text.js"

const MAX_LENGTH = 100
const MAX_CONTEXT_LENGTH = 8_000
const MAX_FIRST_MESSAGE_LENGTH = 2_000
// A title is cosmetic: never let one stalled request hold up the conversation.
const ATTEMPT_TIMEOUT = "8 seconds"
// The first attempt races the Session's own model calls and the location's model catalog, so a transient failure
// would otherwise leave the Session untitled until the next prompt. A title is background work; retry it, bounded.
const GENERATE_ATTEMPTS = 3
const GENERATE_RETRY_DELAY = ["2 seconds", "5 seconds"] as const
const titleChanged = Symbol("Session title changed")

const STEP_TITLE_LIMIT = 15
const STEP_TITLE_CONTEXT_LIMIT = 8_000
// Mirrors the transcript's stage grouping: a visible reply closes a group, and the work after it opens the
// next one. A step without reply text continues the group already open, so the first title in a run owns it.
const previousGroupTitle = (messages: ReadonlyArray<SessionMessage.Info>) => {
  const isProcess = (part: SessionMessage.AssistantContent) => part.type === "tool" || part.type === "reasoning"
  return messages
    .reduce<{ open: boolean; title?: string }>(
      (state, message) => {
        if (message.type !== "assistant") return state

        const step = typeof message.metadata?.stepTitle === "string" ? message.metadata.stepTitle.trim() : undefined
        const firstProcess = message.content.findIndex(isProcess)
        if (firstProcess < 0) {
          const hasText = message.content.some((part) => part.type === "text" && part.text.trim() !== "")
          return hasText ? { open: false, title: state.title } : state
        }

        const firstText = message.content.findIndex((part) => part.type === "text" && part.text.trim() !== "")
        const lastText = message.content.findLastIndex((part) => part.type === "text" && part.text.trim() !== "")
        const lastProcess = message.content.findLastIndex(isProcess)
        // No visible reply: work appends to the group already open, or starts the first one.
        if (lastText < 0) return state.open ? state : { open: true, title: step }
        // Work after the closing reply starts a new group below it.
        if (lastProcess > lastText) return { open: true, title: step }
        // A message that opens with work merges into the group already open; its closing reply ends it.
        const continues = state.open && firstProcess < firstText
        return { open: false, title: continues ? state.title : step }
      },
      { open: false },
    )
    .title
}
const stepTitlePrompt = (messages: ReadonlyArray<SessionMessage.Info>) => {
  const latestUser = messages.findLast((message) => message.type === "user")
  const request = latestUser ? `当前用户请求：\n${latestUser.text.slice(0, MAX_FIRST_MESSAGE_LENGTH)}\n\n` : ""
  const history = messages.flatMap((message) => {
    const text = SessionRecentText.messageToText(message)
    return text ? [text] : []
  }).join("\n\n")
  const budget = Math.max(0, STEP_TITLE_CONTEXT_LIMIT - request.length)
  const excerpt = history.length > budget ? history.slice(-budget) : history
  const previous = previousGroupTitle(messages)
  const avoid = previous ? `上一个步骤组标题是「${previous}」，新标题不能与它相同。\n\n` : ""
  return `请描述你下一阶段的工作，并为这个新步骤生成一个简短标题。直接快速给出标题，不要过度思考或解释。\n\n${request}<conversation>\n${excerpt}\n</conversation>\n\n${avoid}只回复这个标题：一行中文，不超过 ${STEP_TITLE_LIMIT} 个字符，不加引号、编号、Markdown 或结尾标点。`
}
const stepTitleOf = (value: string | undefined) => {
  const line = value
    ?.split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0)
  const cleaned = line
    ?.replace(/^["'`“”‘’]+/, "")
    .replace(/["'`“”‘’。.!！?？:：;；,，]+$/g, "")
    .trim()

  return cleaned ? [...cleaned].slice(0, STEP_TITLE_LIMIT).join("").trim() || undefined : undefined
}

export interface Interface {
  /** Generates an initial title or regenerates one from bounded conversation history. */
  readonly generate: (sessionID: SessionSchema.ID) => Effect.Effect<void>
  /** Generates a step title as a synthetic tail message on the primary request, blocking until it is available. */
  readonly stepTitle: (input: {
    readonly sessionID: SessionSchema.ID
    readonly model: SessionRunnerModel.Resolved
    /** The primary Step request, whose context prefix the title request reuses. */
    readonly request: LLMRequest
    readonly options?: StreamOptions
    readonly messages: ReadonlyArray<SessionMessage.Info>
  }) => Effect.Effect<string, AIError>
}

export class Service extends Context.Service<Service, Interface>()("@vulkara/SessionTitle") {}

const truncate = (value: string, max = MAX_LENGTH) =>
  value.length <= max ? value : `${value.slice(0, Math.max(0, max - 3))}...`
// A fork keeps its `(fork #N)` suffix when the title is regenerated from the conversation, so forking the fork
// again still sees the previous number and increments it instead of restarting at #1.
const forkSuffix = / \(fork #\d+\)$/
function withForkSuffix(session: SessionSchema.Info, base: string) {
  if (!session.fork) return truncate(base)
  const suffix = session.title?.match(forkSuffix)?.[0] ?? " (fork #1)"
  return `${truncate(base, MAX_LENGTH - suffix.length)}${suffix}`
}
// Framing the input as text to name keeps models from answering or carrying out the request instead.
const messagePrompt = (text: string) =>
  `Here is the first message of the conversation:\n\n<message>\n${text}\n</message>\n\nReply with only the title.`
// P4 keeps the title flow on the shared assembly conventions: the agent prompt enters as one system part
// tagged like `SessionModelRequest.assembleSystem` tags its agent volatile part (metadata.context.sources
// under the key "system"), so the Step transcript reports title requests in the same shape. The tag helper
// is local because `withContext` is module-private in model-request.ts; a title carries no instruction
// baseline, no L4 tail, and no tools — it is a lightweight request by design (DESIGN §5).
const titleSystem = (agentSystem: string): Array<SystemPart> =>  agentSystem
    ? [
        {
          ...SystemPart.make(agentSystem),
          metadata: { context: { sources: [{ key: "system", chars: agentSystem.length, text: agentSystem }] } },
        },
      ]
    : []
const conversationPrompt = (text: string) =>
  `Here is the conversation so far:\n\n<conversation>\n${text}\n</conversation>\n\nReply with only the title.`
export const isUntitled = (session: SessionSchema.Info) =>
  isExactRootFallback({
    title: session.title,
    time: { created: DateTime.toEpochMillis(session.time.created) },
  })

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const llm = yield* LLMClient.Service
    const context = yield* SessionContext.Service
    const store = yield* SessionStore.Service
    const db = (yield* Database.Service).db

    const attempt = Effect.fn("SessionTitle.attempt")(function* (input: {
      readonly session: SessionSchema.Info
      readonly agent: Agent.Info
      readonly text: string
      readonly model: SessionRunnerModel.Resolved
    }) {
      const chunks: string[] = []
      let failure: { readonly message: string; readonly reason: { readonly _tag: string }; readonly status?: number } | undefined
      let usage: SessionUsage.Recorded | undefined
      const recordUsage = Effect.suspend(() =>
        usage
          ? bus.publish(SessionEvent.UsageRecorded, {
              sessionID: input.session.id,
              source: "title",
              ...usage,
            })
          : Effect.void,
      )
      const prepared = yield* context.request.title({
        session: input.session,
        agent: input.agent.id,
        model: input.model,
        system: titleSystem(input.agent.system ?? ""),
        messages: [Message.user(input.text)],
      })
      if (prepared.event.result !== undefined)
        return { timedOut: false, title: prepared.event.result, failure: undefined }
      const outcome = yield* llm.stream(prepared.request, prepared.options).pipe(
        Stream.runForEach((event) => {
          if (LLMEvent.is.textDelta(event)) chunks.push(event.text)
          if (LLMEvent.is.stepFinish(event)) {
            const step = SessionUsage.record(event.usage, input.model.cost)
            usage = usage ? SessionUsage.add(usage, step) : step
          }
          return Effect.void
        }),
        Effect.catchTag("AI.Error", (error) =>
          Effect.sync(() => {
            failure = error
          }),
        ),
        Effect.timeoutOption(ATTEMPT_TIMEOUT),
        Effect.onInterrupt(() => recordUsage.pipe(Effect.asVoid)),
      )
      yield* recordUsage
      if (Option.isNone(outcome)) return { timedOut: true, title: undefined, failure: undefined }
      if (failure) return { timedOut: false, title: undefined, failure }
      return {
        timedOut: false,
        title: chunks
          .join("")
          .split("\n")
          .map((line) => line.trim())
          .find((line) => line.length > 0),
        failure: undefined,
      }
    })

    const generateTitle = Effect.fn("SessionTitle.generateTitle")(function* (
      session: SessionSchema.Info,
      text: string,
    ) {
      // A title is background work, so a missing selection or a failed request retries instead of leaving the
      // Session untitled until the next prompt. The retry budget covers the window in which a fresh location is
      // still filling its agent and model catalog and the moment in which the provider queues the request behind
      // the Session's own calls.
      for (let round = 0; round < GENERATE_ATTEMPTS; round++) {
        const selection = yield* context.selectTitle(session)
        if (selection) {
          const model = round === 0 ? selection.selected : (selection.primary ?? selection.selected)
          const result = yield* attempt({ session, agent: selection.agent, text, model })
          if (result.title) return result.title
          yield* Effect.logWarning("session title attempt failed", {
            sessionID: session.id,
            attempt: round + 1,
            providerID: model.ref.providerID,
            modelID: model.ref.id,
            timedOut: result.timedOut,
            reason: result.failure?.reason._tag,
            status: result.failure?.status,
            message: result.failure?.message,
          })
        } else {
          yield* Effect.logWarning("session title model unavailable", { sessionID: session.id, attempt: round + 1 })
        }
        const delay = GENERATE_RETRY_DELAY[round]
        if (delay) yield* Effect.sleep(delay)
      }
      return undefined
    })

    const generate = Effect.fn("SessionTitle.generate")(function* (sessionID: SessionSchema.ID) {
      const session = yield* store.get(sessionID)
      if (!session) return
      const firstUser = yield* SessionHistory.firstUserMessage(db, session.id)
      if (!firstUser) return
      const text = !isUntitled(session)
        ? yield* store.context(session.id).pipe(
            Effect.map((messages) => {
              const original = `Original request:\n${firstUser.text.slice(0, MAX_FIRST_MESSAGE_LENGTH)}`
              const recent = messages
                .flatMap((message) => {
                  if (message.type === "user" && message.id !== firstUser.id) return [`User: ${message.text.trim()}`]
                  if (message.type !== "assistant") return []
                  const text = message.content
                    .flatMap((part) => (part.type === "text" ? [part.text.trim()] : []))
                    .filter(Boolean)
                    .join("\n")
                  return text ? [`Assistant: ${text}`] : []
                })
                .join("\n\n")
              if (!recent) return conversationPrompt(original)
              const prefix = `${original}\n\nRecent conversation:\n`
              const budget = MAX_CONTEXT_LENGTH - conversationPrompt("").length - prefix.length
              return conversationPrompt(`${prefix}${recent.slice(-budget)}`)
            }),
            Effect.orElseSucceed(() => messagePrompt(firstUser.text)),
          )
        : messagePrompt(firstUser.text)
      const title = yield* generateTitle(session, text)
      if (!title) return
      const next = withForkSuffix(session, title)
      const expectedSequence = (yield* Bus.latestSequence(db, sessionID)) + 1
      const current = yield* store.get(sessionID)
      if (!current || current.title !== session.title || current.title === next) return
      yield* bus
        .publish(
          SessionEvent.Renamed,
          {
            sessionID: session.id,
            title: next,
          },
          { commit: (sequence) => (sequence === expectedSequence ? Effect.void : Effect.die(titleChanged)) },
        )
        .pipe(Effect.catchDefect((defect) => (defect === titleChanged ? Effect.void : Effect.die(defect))))
    })

    const stepTitle = Effect.fn("SessionTitle.stepTitle")(function* (input: {
      readonly sessionID: SessionSchema.ID
      readonly model: SessionRunnerModel.Resolved
      readonly request: LLMRequest
      readonly options?: StreamOptions
      readonly messages: ReadonlyArray<SessionMessage.Info>
    }) {
      // Append the title instruction as a synthetic user message on the primary request so the title call
      // shares the main conversation's cached prefix instead of building a detached context.
      const request: LLMRequest = {
        ...input.request,
        messages: [...input.request.messages, Message.user(stepTitlePrompt(input.messages))],
        toolChoice: { type: "none" },
      }
      let usage: SessionUsage.Recorded | undefined
      const recordUsage = () =>
        usage
          ? bus.publish(SessionEvent.UsageRecorded, {
              sessionID: input.sessionID,
              source: "title",
              ...usage,
            })
          : Effect.void
      const chunks: string[] = []
      yield* llm.stream(request, input.options).pipe(
        Stream.runForEach((event) => {
          if (LLMEvent.is.textDelta(event)) chunks.push(event.text)
          if (LLMEvent.is.stepFinish(event)) {
            const step = SessionUsage.record(event.usage, input.model.cost)
            usage = usage ? SessionUsage.add(usage, step) : step
          }
          return Effect.void
        }),
        Effect.onInterrupt(() => recordUsage().pipe(Effect.asVoid)),
      )
      yield* recordUsage()
      const title = stepTitleOf(chunks.join(""))
      if (!title)
        return yield* new AIError({
          reason: new InvalidProviderOutputError({ message: "Step title response was empty" }),
        })
      return title
    })

    return Service.of({ generate, stepTitle })
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [Bus.node, llmClient, SessionContext.node, SessionStore.node, Database.node],
})
