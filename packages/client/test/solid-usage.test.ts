import { describe, expect, test } from "bun:test"
import type { ModelInfo, SessionMessageInfo } from "../src/promise"
import { contextUsage, lastAssistantWithUsage } from "../src/solid/usage"

const assistant = (id: string, input: number, model = { id: "model", providerID: "provider" }): SessionMessageInfo => ({
  id,
  type: "assistant",
  agent: "build",
  model,
  content: [],
  tokens: { input, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 0 },
})

const model = (id: string, context: number, output: number, status: ModelInfo["status"] = "active"): ModelInfo => ({
  id,
  modelID: id,
  providerID: "provider",
  name: id,
  capabilities: { tools: true, input: ["text"], output: ["text"] },
  variants: [],
  time: { released: 0 },
  cost: [],
  status,
  enabled: true,
  limit: { context, output },
})

describe("lastAssistantWithUsage", () => {
  test("tracks usage across undo and redo boundaries", () => {
    const messages = [assistant("msg_z", 10), assistant("msg_a", 30)]

    expect(lastAssistantWithUsage(messages)?.tokens.input).toBe(30)
    expect(lastAssistantWithUsage(messages, "msg_a")?.tokens.input).toBe(10)
    expect(lastAssistantWithUsage(messages, "msg_missing")).toBeUndefined()
    expect(lastAssistantWithUsage(messages)?.tokens.input).toBe(30)
  })

  test("resets usage at completed compaction until the next assistant reports it", () => {
    const compaction: SessionMessageInfo = {
      id: "msg_compaction",
      type: "compaction",
      status: "completed",
      reason: "manual",
      summary: "Current state",
      time: { created: 0 },
    }

    const messages = [assistant("msg_before", 30), compaction]

    expect(lastAssistantWithUsage(messages)).toBeUndefined()

    messages.push(assistant("msg_after", 5))
    expect(lastAssistantWithUsage(messages)?.tokens.input).toBe(5)
  })
})

describe("contextUsage", () => {
  test("divides by the window of the model that ran the step", () => {
    const messages = [assistant("msg_a", 150_000, { id: "wide", providerID: "provider" })]

    // The Session may have switched to a narrower model since; the measured prompt still belongs to `wide`.
    const usage = contextUsage(messages, [model("narrow", 100_000, 8_000), model("wide", 200_000, 32_000)])

    expect(usage?.used).toBe(150_000)
    expect(usage?.percent).toBe(75)
  })

  test("adds cache reads and writes to the prompt side", () => {
    const message = assistant("msg_a", 10)
    message.tokens!.cache.read = 20
    message.tokens!.cache.write = 30

    const usage = contextUsage([message], [model("model", 200_000, 32_000)])

    expect(usage?.used).toBe(60)
  })

  test("caps occupancy at the window and fits the reply reserve into what is left", () => {
    // A provider that bills several iterations reports more input than the window held.
    const usage = contextUsage([assistant("msg_a", 210_000)], [model("model", 200_000, 32_000)])

    expect(usage?.used).toBe(200_000)
    expect(usage?.percent).toBe(100)
    expect(usage?.output).toBe(0)
    expect(usage?.safety).toBe(0)
  })

  test("keeps the step's own reserve when the prompt leaves room", () => {
    const usage = contextUsage([assistant("msg_a", 20_000)], [model("model", 200_000, 8_000)])

    expect(usage?.output).toBe(8_000)
    expect(usage?.safety).toBe(172_000)
  })

  test("waits for the catalog entry of the step's model", () => {
    const messages = [assistant("msg_a", 10)]

    expect(contextUsage(messages, [])).toBeUndefined()
    expect(contextUsage(messages, [model("model", 200_000, 32_000, "deprecated")])).toBeUndefined()
  })
})
