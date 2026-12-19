import { expect, test } from "bun:test"
import { Effect, Schema } from "effect"
import { produce, type WritableDraft } from "immer"
import { SessionEvent } from "@vulkara/core/session/event"
import { SessionMessage } from "@vulkara/core/session/message"
import { SessionMessageUpdater } from "@vulkara/core/session/message-updater"

test("records a step title on the assistant metadata when text ends", async () => {
  let assistant: SessionMessage.Assistant | undefined = Schema.decodeUnknownSync(SessionMessage.Assistant)({
    id: "msg_1",
    type: "assistant",
    agent: "build",
    model: { id: "model", providerID: "provider" },
    metadata: { keep: true },
    time: { created: 1 },
    content: [{ type: "text", text: "" }],
  })

  const adapter: SessionMessageUpdater.Adapter = {
    getAgent: () => Effect.succeed(undefined),
    getModel: () => Effect.succeed(undefined),
    getLocation: () => Effect.succeed(undefined),
    getCurrentAssistant: () => Effect.sync(() => assistant),
    getAssistant: () => Effect.sync(() => assistant),
    getShell: () => Effect.succeed(undefined),
    getCompaction: () => Effect.succeed(undefined),
    updateAssistant: (next) =>
      Effect.sync(() => {
        assistant = next
      }),
    appendAssistantPart: (_id, part) =>
      Effect.sync(() => {
        if (!assistant) return
        assistant = { ...assistant, content: [...assistant.content, part] }
      }),
    updateAssistantPart: (messageID, match, recipe) =>
      Effect.sync(() => {
        if (!assistant || assistant.id !== messageID) return
        assistant = produce(assistant, (draft) => {
          const part = draft.content.find((item) => item.type === match.type)
          if (part) recipe(part as WritableDraft<Extract<SessionMessage.AssistantContent, { readonly type: typeof match.type }>>)
        })
      }),
    replaceAssistantParts: (_id, parts) =>
      Effect.sync(() => {
        if (assistant) assistant = { ...assistant, content: [...parts] }
      }),
    updateShell: () => Effect.void,
    updateCompaction: () => Effect.void,
    appendMessage: () => Effect.void,
  }

  const event = Schema.decodeUnknownSync(SessionEvent.Text.Ended)({
    id: "evt_text",
    created: 2,
    type: "session.text.ended",
    durable: { aggregateID: "ses_1", seq: 1, version: 1 },
    data: {
      sessionID: "ses_1",
      assistantMessageID: "msg_1",
      ordinal: 0,
      text: "先看匹配结果。",
      stepTitle: "正在搜索 Foo 代码",
      stepTitlePrefix: "<step>正在搜索 Foo 代码</step>\n",
    },
  })

  await Effect.runPromise(SessionMessageUpdater.update(adapter, event))

  expect(assistant?.metadata).toEqual({
    keep: true,
    stepTitle: "正在搜索 Foo 代码",
    stepTitlePrefix: "<step>正在搜索 Foo 代码</step>\n",
  })
  expect(assistant?.content[0]).toMatchObject({ type: "text", text: "先看匹配结果。" })
})
