import { describe, expect, test } from "bun:test"
import { Agent } from "@vulkara/kernel/agent"
import { AppNodeBuilder } from "@vulkara/kernel/effect/app-node-builder"
import { Image } from "@vulkara/kernel/image"
import { Permission } from "@vulkara/kernel/permission"
import { AbsolutePath } from "@vulkara/kernel/schema"
import { Session } from "@vulkara/kernel/session"
import { SessionSchema } from "@vulkara/kernel/session/schema"
import { Tool } from "@vulkara/kernel/tool"
import { page, Plugin } from "@vulkara/kernel/tool/plugin/transcript"
import { Money } from "@vulkara/schema/money"
import { Model } from "@vulkara/schema/model"
import { Project } from "@vulkara/schema/project"
import { Provider } from "@vulkara/schema/provider"
import { SessionMessage } from "@vulkara/schema/session-message"
import { DateTime, Effect, Layer } from "effect"
import { testEffect } from "../lib/effect"
import { imagePassthrough } from "../lib/image"
import { permissionLayer } from "../lib/permission"
import { executeTool, registerToolPlugin, toolIdentity } from "../lib/tool"

const row = (id: string) => ({ id: SessionMessage.ID.make(id) })

describe("transcript paging", () => {
  test("reports a cursor only when the over-fetched page has a successor", () => {
    const rows = [row("msg_a"), row("msg_b"), row("msg_c")]

    expect(page(rows, 2, "next")).toEqual({
      shown: [rows[0], rows[1]],
      next: { id: SessionMessage.ID.make("msg_b"), direction: "next" },
    })
  })

  test("treats a page that ends exactly at the limit as the last one", () => {
    const rows = [row("msg_a"), row("msg_b")]

    expect(page(rows, 2, "previous")).toEqual({ shown: rows, next: null })
  })

  test("keeps the direction the caller used so the follow-up reads the same way", () => {
    expect(page([row("msg_a"), row("msg_b")], 1, "previous").next).toEqual({
      id: SessionMessage.ID.make("msg_a"),
      direction: "previous",
    })
  })
})

const sessionID = Session.ID.make("ses_transcript_source")
const assistantID = SessionMessage.ID.make("msg_assistant")
const at = DateTime.makeUnsafe(0)

const user = SessionMessage.User.make({
  id: SessionMessage.ID.make("msg_user"),
  type: "user",
  text: "Run the tests",
  time: { created: at },
})

const assistant = SessionMessage.Assistant.make({
  id: assistantID,
  type: "assistant",
  agent: Agent.ID.make("build"),
  model: { id: Model.ID.make("model"), providerID: Provider.ID.make("provider") },
  content: [
    SessionMessage.AssistantText.make({ type: "text", text: "Running the tests." }),
    SessionMessage.AssistantTool.make({
      type: "tool",
      id: "call_tests",
      name: "bash",
      state: SessionMessage.ToolStateCompleted.make({
        status: "completed",
        input: { command: "bun test" },
        content: [{ type: "text", text: "PASS 12 tests" }],
      }),
      time: { created: at },
    }),
  ],
  time: { created: at },
})

const messages: SessionMessage.Info[] = [user, assistant]

const session = SessionSchema.Info.make({
  id: sessionID,
  projectID: Project.ID.make("prj_transcript"),
  cost: Money.USD.zero,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: at, updated: at },
  title: "Tests",
  location: { directory: AbsolutePath.make("/project") },
})

const it = testEffect(
  AppNodeBuilder.build(Tool.node, [Image.node.replace(imagePassthrough), Permission.node.replace(permissionLayer())]),
)

const setup = () =>
  Effect.gen(function* () {
    const sessionLayer = Layer.mock(Session.Service, {
      get: () => Effect.succeed(session),
      messages: (input) =>
        Effect.succeed(input.order === "asc" ? [...messages] : [...messages].reverse()),
      message: ({ messageID }) => Effect.succeed(messages.find((message) => message.id === messageID)),
      revert: {
        stage: () => Effect.die("unused"),
        clear: () => Effect.die("unused"),
        commit: () => Effect.die("unused"),
      },
    })
    yield* registerToolPlugin(Plugin).pipe(Effect.provide(sessionLayer))
    return yield* Tool.Service
  })

const call = (registry: Tool.Interface, input: unknown) =>
  executeTool(registry, {
    sessionID: Session.ID.make("ses_caller"),
    ...toolIdentity,
    call: { type: "tool-call", id: "call-transcript", name: "transcript", input },
  })

const text = (result: { content?: ReadonlyArray<{ type: string; text?: string }> }) =>
  result.content?.flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join("\n") ?? ""

describe("TranscriptTool", () => {
  it.effect("omits tool call results from a page", () =>
    Effect.gen(function* () {
      const registry = yield* setup()

      const result = yield* call(registry, { sessionID })

      expect(result.status).toBe("completed")
      const rendered = text(result)
      expect(rendered).toContain("[Assistant tool call]: bash(")
      expect(rendered).toContain("Running the tests.")
      expect(rendered).not.toContain("PASS 12 tests")
    }),
  )

  it.effect("returns tool call results when reading one message by id", () =>
    Effect.gen(function* () {
      const registry = yield* setup()

      const result = yield* call(registry, { sessionID, messageID: assistantID })

      expect(result.status).toBe("completed")
      expect(result.output?.messages).toHaveLength(1)
      expect(result.output?.messages[0]?.id).toBe(assistantID)
      expect(result.output?.next).toBeNull()
      const rendered = text(result)
      expect(rendered).toContain("[Tool result]: PASS 12 tests")
      expect(rendered).toContain("Running the tests.")
    }),
  )

  it.effect("reports a message id that is not in the session", () =>
    Effect.gen(function* () {
      const registry = yield* setup()

      const result = yield* call(registry, {
        sessionID,
        messageID: SessionMessage.ID.make("msg_missing"),
      })

      expect(result.status).toBe("error")
      expect(result.error?.message).toContain("msg_missing")
    }),
  )
})
