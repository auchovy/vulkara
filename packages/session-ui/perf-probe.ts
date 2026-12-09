import { projectTimeline } from "./src/answer/project"
import type { SessionMessageAssistant, SessionMessageInfo } from "@vulkara/client/promise"

type Content = SessionMessageAssistant["content"][number]
const user = (id: string, text: string, created: number) => ({ id, type: "user", text, time: { created } }) as SessionMessageInfo
const assistant = (id: string, created: number, content: Content[]) => ({ id, type: "assistant", agent: "build", model: { id: "m", providerID: "p" }, content, time: { created, completed: created + 1 } }) as SessionMessageInfo
const text = (value: string): Content => ({ type: "text", text: value })
const reasoning = (value: string): Content => ({ type: "reasoning", text: value, time: { created: 1, completed: 2 } })
const tool = (id: string): Content => ({ type: "tool", id, name: "read", state: { status: "completed", input: { filePath: "src/a.ts" }, content: [{ type: "text", text: "export const a = 1" }], metadata: {} }, time: { created: 2, completed: 3 } })

function build(turns: number) {
  const messages: SessionMessageInfo[] = []
  for (let i = 0; i < turns; i++) {
    messages.push(user(`u${i}`, "请看一下这个问题并给出修复建议。".repeat(8), i * 10))
    messages.push(assistant(`a${i}`, i * 10 + 1, [reasoning("先分析一下。".repeat(20)), text("这是一段回答内容，包含若干解释和代码说明。".repeat(30)), tool(`t${i}`)]))
  }
  return messages
}

for (const turns of [16, 60, 120, 300]) {
  const messages = build(turns)
  const t0 = performance.now()
  const snap = projectTimeline(messages)
  const cold = performance.now() - t0
  const extended = [...messages, assistant("a-last", 99999, [text("新增一段。".repeat(50))])]
  const t1 = performance.now()
  projectTimeline(extended, snap)
  const warm = performance.now() - t1
  let gaps = performance.now()
  for (let i = 0; i < snap.entries.length; i++) gaps += 0
  console.log(`turns=${String(turns).padEnd(4)} messages=${String(messages.length).padEnd(5)} cold=${cold.toFixed(1)}ms warm=${warm.toFixed(1)}ms entries=${snap.entries.length}`)
}
