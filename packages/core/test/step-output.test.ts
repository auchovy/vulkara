import { expect, test } from "bun:test"
import { Message, ToolResultPart } from "@vulkara/ai/effect"
import { Model } from "@vulkara/schema/model"
import { Provider } from "@vulkara/schema/provider"
import { SessionSystemPrompt } from "@vulkara/core/session/system-prompt"
import { SessionMessage } from "@vulkara/core/session/message"
import { toLLMMessages } from "@vulkara/core/session/runner/to-llm-message"
import {
  STEP_OUTPUT_REMINDER,
  STEP_OUTPUT_TAIL,
  TOOL_OUTPUT_REMINDER,
  withStepOutputReminders,
} from "@vulkara/core/session/runner/step-output"
import { DateTime } from "effect"

const created = DateTime.makeUnsafe(0)
const model = Model.Ref.make({ id: Model.ID.make("model"), providerID: Provider.ID.make("provider") })
const id = (value: string) => SessionMessage.ID.make(`msg_${value}`)

const tool = (value: string, output = "result") =>
  Message.tool(
    ToolResultPart.make({
      id: value,
      name: "shell",
      result: { type: "text", value: output },
    }),
  )

const toolMessage = (callID: string, content: string) =>
  SessionMessage.AssistantTool.make({
    type: "tool",
    id: callID,
    name: "shell",
    state: SessionMessage.ToolStateCompleted.make({
      status: "completed",
      input: { command: "cat script" },
      content: [{ type: "text", text: content }],
    }),
    time: { created, completed: created },
  })

test("system prompt states the Chinese reasoning and stage-based step contract", () => {
  const prompt = SessionSystemPrompt.make(["shell"])
  expect(prompt).toContain("Internal reasoning")
  expect(prompt).toContain("# 中文推理硬约束")
  expect(prompt).toContain("# Thinking Requirement")
  expect(prompt).toContain("# Multi-Turn Reminder")
  expect(prompt).toContain("START OF A STAGE")
  expect(STEP_OUTPUT_REMINDER).toContain("START OF A NEW STAGE")
  expect(STEP_OUTPUT_REMINDER).toContain("Example of continuing the same stage")
  expect(TOOL_OUTPUT_REMINDER).toContain("still in the same stage")
  expect(STEP_OUTPUT_TAIL).toContain("按阶段输出")
})

test("restores the step title into assistant history", () => {
  const assistant = SessionMessage.Assistant.make({
    id: id("assistant"),
    type: "assistant",
    agent: "build" as SessionMessage.Assistant["agent"],
    model,
    content: [
      SessionMessage.AssistantReasoning.make({ type: "reasoning", text: "先看看脚本" }),
      SessionMessage.AssistantText.make({ type: "text", text: "我先读取脚本。" }),
      SessionMessage.AssistantTool.make({
        type: "tool",
        id: "call_1",
        name: "shell",
        state: SessionMessage.ToolStateCompleted.make({
          status: "completed",
          input: { command: "cat script" },
          content: [{ type: "text", text: "内容" }],
        }),
        time: { created, completed: created },
      }),
    ],
    metadata: { stepTitle: "读取脚本内容" },
    finish: "tool-calls",
    time: { created, completed: created },
  })

  const messages = toLLMMessages([assistant], model)
  const texts = messages[0]?.content.flatMap((part) => (part.type === "text" ? [part.text] : []))
  expect(texts).toEqual(["<step>读取脚本内容</step>\n我先读取脚本。"])
})

test("does not duplicate an existing step tag or add one without a title", () => {
  const build = (text: string, metadata?: SessionMessage.Assistant["metadata"]) =>
    SessionMessage.Assistant.make({
      id: id("assistant"),
      type: "assistant",
      agent: "build" as SessionMessage.Assistant["agent"],
      model,
      content: [SessionMessage.AssistantText.make({ type: "text", text })],
      metadata,
      finish: "stop",
      time: { created, completed: created },
    })

  const [tagged] = toLLMMessages([build("<step>已有标题</step>\n正文", { stepTitle: "已有标题" })], model)
  const [plain] = toLLMMessages([build("正文")], model)
  expect((tagged?.content[0] as { text: string }).text).toBe("<step>已有标题</step>\n正文")
  expect((plain?.content[0] as { text: string }).text).toBe("正文")
})

test("decorates user and tool-result batches at fixed positions", () => {
  const first = withStepOutputReminders([
    Message.user("用户请求"),
    Message.assistant([{ type: "tool-call", id: "call_1", name: "shell", input: { command: "cat script" } }]),
    tool("call_1"),
    tool("call_2"),
  ])

  expect(first.map((message) => message.role)).toEqual(["user", "user", "assistant", "tool", "tool", "user"])
  expect(first[1]?.role === "user" && first[1].content[0]).toMatchObject({ text: STEP_OUTPUT_TAIL })
  const firstTool = first[3]
  expect(firstTool?.role === "tool" && firstTool.content[0]?.result).toMatchObject({
    type: "text",
    value: `result\n\n${TOOL_OUTPUT_REMINDER}`,
  })
  expect(first[5]?.role === "user" && first[5].content[0]).toMatchObject({ text: STEP_OUTPUT_TAIL })
})

test("the previous request is a byte prefix of the next request", () => {
  const request = (messages: ReadonlyArray<SessionMessage.Info>) =>
    withStepOutputReminders(toLLMMessages(messages, model))

  const user = SessionMessage.User.make({ id: id("user"), type: "user", text: "看看脚本", time: { created } })
  const assistant = SessionMessage.Assistant.make({
    id: id("assistant"),
    type: "assistant",
    agent: "build" as SessionMessage.Assistant["agent"],
    model,
    content: [
      SessionMessage.AssistantText.make({ type: "text", text: "我先读取脚本。" }),
      toolMessage("call_1", "脚本内容"),
    ],
    metadata: { stepTitle: "读取脚本内容" },
    finish: "tool-calls",
    time: { created, completed: created },
  })

  const first = request([user])
  const second = request([user, assistant])

  expect(first.length).toBeGreaterThan(0)
  expect(second.slice(0, first.length)).toEqual(first)
  expect(second.map((message) => message.role)).toEqual(["user", "user", "assistant", "tool", "user"])
  expect((second[2]?.content[0] as { text: string }).text).toBe("<step>读取脚本内容</step>\n我先读取脚本。")
})
