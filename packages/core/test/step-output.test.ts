import { expect, test } from "bun:test"
import { Message } from "@vulkara/ai/effect"
import { Model } from "@vulkara/schema/model"
import { Provider } from "@vulkara/schema/provider"
import { SessionSystemPrompt } from "@vulkara/core/session/system-prompt"
import { SessionMessage } from "@vulkara/core/session/message"
import { toLLMMessages } from "@vulkara/core/session/runner/to-llm-message"
import { createStepTitleStream } from "@vulkara/core/session/runner/step-title"
import {
  currentStepGroupMissingTitle,
  MISSING_STEP_TITLE_REMINDER,
  NEW_STAGE_REMINDER,
  STEP_OUTPUT_REMINDER,
  withMissingStepTitleReminder,
  withNewStageReminder,
} from "@vulkara/core/session/runner/step-output"
import { DateTime } from "effect"

const created = DateTime.makeUnsafe(0)
const model = Model.Ref.make({ id: Model.ID.make("model"), providerID: Provider.ID.make("provider") })
const id = (value: string) => SessionMessage.ID.make(`msg_${value}`)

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
  expect(prompt).toContain("Work proceeds in stages")
  expect(prompt).toContain("separate stages")
  expect(prompt).toContain("Chinese short title")
  expect(prompt).toContain("never by counting tool calls")
  expect(prompt).toContain("never switch to English reasoning")
  expect(STEP_OUTPUT_REMINDER).toContain("think in Chinese")
  expect(STEP_OUTPUT_REMINDER).toContain("每次回复（包括工具结果后的续轮）都必须用中文思考和输出")
  expect(STEP_OUTPUT_REMINDER).toContain("separate stages")
  expect(STEP_OUTPUT_REMINDER).toContain("NO `<step>` tag")
  expect(STEP_OUTPUT_REMINDER).toContain("Chinese body text")
  expect(STEP_OUTPUT_REMINDER).toContain("never create one stage per tool round")
  expect(NEW_STAGE_REMINDER).toContain("one work phase")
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

test("replays the model's original step markup byte for byte", () => {
  for (const raw of [
    "  <step>  标题  </step>\n正文  \n",
    "<step>标题</step>正文",
    "<step>标题</step>\n\n正文",
    "<step>标题</step>",
    "<step>标题</step>\n",
  ]) {
    const stream = createStepTitleStream()
    stream.push(raw)
    const parsed = stream.finish()
    const assistant = SessionMessage.Assistant.make({
      id: id("assistant"),
      type: "assistant",
      agent: "build" as SessionMessage.Assistant["agent"],
      model,
      content: [SessionMessage.AssistantText.make({ type: "text", text: parsed.text })],
      metadata: { stepTitle: parsed.title, stepTitlePrefix: stream.prefix() },
      finish: "stop",
      time: { created, completed: created },
    })
    const [replayed] = toLLMMessages([assistant], model)

    expect((replayed?.content[0] as { text: string }).text).toBe(raw)
  }
})

test("replays a title-only step without dropping its tag", () => {
  const assistant = SessionMessage.Assistant.make({
    id: id("assistant"),
    type: "assistant",
    agent: "build" as SessionMessage.Assistant["agent"],
    model,
    content: [SessionMessage.AssistantText.make({ type: "text", text: "" })],
    metadata: { stepTitle: "正在读取" },
    finish: "stop",
    time: { created, completed: created },
  })
  const [replayed] = toLLMMessages([assistant], model)

  expect(replayed?.content).toMatchObject([{ type: "text", text: "<step>正在读取</step>\n" }])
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

test("reminds only a request opened by a real user message, not injected context", () => {
  const user = Message.user("看看脚本")
  const assistant = Message.assistant("先看脚本。")
  const injected = Message.user("Instructions from: /repo/AGENTS.md")

  expect(withNewStageReminder([user], [stepUser("u")])).toEqual([user, Message.user(NEW_STAGE_REMINDER)])
  expect(withNewStageReminder([user, assistant], [stepUser("u"), stepAssistant("a", [stepReasoning("想")])])).toEqual([
    user,
    assistant,
  ])
  expect(
    withNewStageReminder(
      [user, assistant, user],
      [stepUser("u"), stepAssistant("a", [stepReasoning("想")]), stepUser("u2")],
    ),
  ).toEqual([user, assistant, user, Message.user(NEW_STAGE_REMINDER)])
  expect(
    withNewStageReminder(
      [user, assistant, injected],
      [
        stepUser("u"),
        stepAssistant("a", [stepReasoning("想")]),
        SessionMessage.Synthetic.make({
          id: id("injected"),
          type: "synthetic",
          text: "Instructions from: /repo/AGENTS.md",
          time: { created },
        }),
      ],
    ),
  ).toEqual([user, assistant, injected])
})

const stepUser = (value: string) =>
  SessionMessage.User.make({ id: id(value), type: "user", text: "看看脚本", time: { created } })

const stepAssistant = (value: string, content: SessionMessage.Assistant["content"], title?: string) =>
  SessionMessage.Assistant.make({
    id: id(value),
    type: "assistant",
    agent: "build" as SessionMessage.Assistant["agent"],
    model,
    content,
    ...(title === undefined ? {} : { metadata: { stepTitle: title } }),
    finish: "tool-calls",
    time: { created, completed: created },
  })

const stepReasoning = (text: string) => SessionMessage.AssistantReasoning.make({ type: "reasoning", text })
const stepText = (text: string) => SessionMessage.AssistantText.make({ type: "text", text })
const stepTool = (callID: string) => toolMessage(callID, "内容")

test("forces a title only when the current stage has work and no title", () => {
  const user = stepUser("u")
  const titled = stepAssistant(
    "a",
    [stepReasoning("先看脚本"), stepText("我先读取脚本。"), stepTool("call_1")],
    "读取配置",
  )
  const untitled = stepAssistant("b", [stepReasoning("先看脚本"), stepText("我先读取脚本。"), stepTool("call_1")])

  expect(currentStepGroupMissingTitle([user, titled])).toBe(false)
  expect(currentStepGroupMissingTitle([user, untitled])).toBe(true)
  const messages = [Message.user("看看脚本")]
  expect(withMissingStepTitleReminder(messages, [user, titled])).toBe(messages)
  expect(withMissingStepTitleReminder(messages, [user, untitled])).toEqual([
    ...messages,
    Message.user(MISSING_STEP_TITLE_REMINDER),
  ])
  expect(MISSING_STEP_TITLE_REMINDER).toContain("当前阶段还没有步骤标题")
  expect(MISSING_STEP_TITLE_REMINDER).toContain("CURRENT stage already in progress")
})

test("stops asking once a titled step names the untitled stage in progress", () => {
  const user = stepUser("u")
  const first = stepAssistant("a", [stepReasoning("先看脚本"), stepText("我先读取脚本。"), stepTool("call_1")])
  const backfill = stepAssistant(
    "b",
    [stepReasoning("继续核实"), stepText("继续核实配置。"), stepTool("call_2")],
    "读取配置",
  )

  expect(currentStepGroupMissingTitle([user, first])).toBe(true)
  expect(currentStepGroupMissingTitle([user, first, backfill])).toBe(false)
  const messages = [Message.user("看看脚本")]
  expect(withMissingStepTitleReminder(messages, [user, first, backfill])).toBe(messages)
})

test("keeps one title across same-stage continuations and new stages", () => {
  const user = stepUser("u")
  const first = stepAssistant("a", [stepReasoning("先看脚本"), stepText("先查脚本。"), stepTool("call_1")], "读取配置")
  const continuation = stepAssistant("b", [stepReasoning("继续核实"), stepTool("call_2")])
  const repeated = stepAssistant("c", [stepReasoning("再核实"), stepTool("call_3")], "读取配置")
  const laterStage = stepAssistant(
    "d",
    [stepReasoning("进入验证"), stepText("现在运行测试。"), stepTool("call_4")],
    "运行测试",
  )

  expect(currentStepGroupMissingTitle([user, first, continuation])).toBe(false)
  expect(currentStepGroupMissingTitle([user, first, continuation, repeated])).toBe(false)
  expect(currentStepGroupMissingTitle([user, first, continuation, laterStage])).toBe(false)
})

test("treats malformed or absent titles as missing and ignores a fresh user turn", () => {
  const user = stepUser("u")
  const untitled = stepAssistant("a", [stepReasoning("先看脚本"), stepTool("call_1")], "   ")
  const plain = stepAssistant("b", [stepTool("call_2")])

  expect(currentStepGroupMissingTitle([user, untitled])).toBe(true)
  expect(currentStepGroupMissingTitle([user, plain])).toBe(true)
  expect(currentStepGroupMissingTitle([user, untitled, stepUser("u2")])).toBe(false)
  expect(currentStepGroupMissingTitle([user, stepAssistant("c", [stepText("只回复正文。")])])).toBe(false)
})

test("the previous request is a byte prefix of the next request", () => {
  const request = (messages: ReadonlyArray<SessionMessage.Info>) => toLLMMessages(messages, model)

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
  expect(second.map((message) => message.role)).toEqual(["user", "assistant", "tool"])
  expect((second[1]?.content[0] as { text: string }).text).toBe("<step>读取脚本内容</step>\n我先读取脚本。")
})
