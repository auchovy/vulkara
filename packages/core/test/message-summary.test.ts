import { expect, test } from "bun:test"
import { DateTime } from "effect"
import { SessionMessage } from "@vulkara/core/session/message"
import { summarizeMessages } from "@vulkara/core/session/message-summary"
import { Model } from "@vulkara/schema/model"
import { Provider } from "@vulkara/schema/provider"

const created = DateTime.makeUnsafe(0)
const model = Model.Ref.make({ id: Model.ID.make("model"), providerID: Provider.ID.make("provider") })
const id = (value: string) => SessionMessage.ID.make(`msg_${value}`)

test("summarizes assistant tool payloads while preserving step and file facts", () => {
  const large = "x".repeat(2000)
  const assistant = SessionMessage.Assistant.make({
    id: id("assistant"),
    type: "assistant",
    agent: "build" as SessionMessage.Assistant["agent"],
    model,
    metadata: { stepTitle: "修改配置", context: [{ key: "session", chars: 2000, text: large }] },
    content: [
      SessionMessage.AssistantReasoning.make({ type: "reasoning", text: "r".repeat(2000) }),
      SessionMessage.AssistantText.make({ type: "text", text: "保留正文" }),
      SessionMessage.AssistantTool.make({
        type: "tool",
        id: "call_1",
        name: "edit",
        native: { thoughtSignature: large },
        state: SessionMessage.ToolStateCompleted.make({
          status: "completed",
          input: { filePath: "src/a.ts", oldString: large, newString: large },
          content: [{ type: "text", text: large }],
          metadata: {
            output: large,
            files: [{ file: "src/a.ts", patch: large, additions: 2, deletions: 1, status: "modified" }],
          },
        }),
        time: { created, completed: created },
      }),
    ],
    finish: "tool-calls",
    time: { created, completed: created },
  })

  const [summary] = summarizeMessages([assistant])
  if (summary?.type !== "assistant") throw new Error("Expected an assistant message")

  expect(summary.metadata?.summary).toBe(true)
  expect(summary.metadata?.stepTitle).toBe("修改配置")
  expect(summary.content[0]).toMatchObject({ type: "reasoning" })
  expect((summary.content[0] as { text: string }).text.length).toBeLessThan(2000)
  expect(summary.content[1]).toMatchObject({ type: "text", text: "保留正文" })

  const tool = summary.content[2]
  if (tool?.type !== "tool" || tool.state.status !== "completed") throw new Error("Expected a completed tool")
  expect(tool.native).toBeUndefined()
  expect(tool.state.input).toEqual({
    filePath: "src/a.ts",
    oldString: `${large.slice(0, 240)}…`,
    newString: `${large.slice(0, 240)}…`,
  })
  expect(tool.state.content).toEqual([{ type: "text", text: "" }])
  expect(tool.state.metadata).toMatchObject({
    output: `${large.slice(0, 240)}…`,
    files: [{ file: "src/a.ts", patch: "", additions: 2, deletions: 1, status: "modified" }],
  })
})

test("leaves user and idle rows untouched", () => {
  const user = SessionMessage.User.make({ id: id("user"), type: "user", text: "看配置", time: { created } })
  const idle = SessionMessage.Idle.make({
    id: id("idle"),
    type: "idle",
    outcome: "succeeded",
    time: { created },
  })

  expect(summarizeMessages([user, idle])).toEqual([user, idle])
})
