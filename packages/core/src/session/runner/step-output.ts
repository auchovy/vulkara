import { Message } from "@vulkara/ai/effect"

/**
 * Rules that must survive long tool loops. They are transient request decoration: never persisted, so UI and
 * history stay clean, and deterministic on every request, so the provider's cached prefix keeps matching.
 */
export const STEP_OUTPUT_REMINDER = `<system-reminder key="core/step-output">
STRICT: A \`<step>title</step>\` line and its Chinese body mark the START OF A NEW STAGE, not every tool round. One stage normally spans many thinking and tool-call rounds; reading another file, searching again, or running another related command stays in the same stage. If a tool result continues the same stage, call the next tool directly with NO \`<step>\` tag and NO visible body text — most replies after tool results are continuations. Only when the kind of work genuinely changes (for example: verifying logic → editing code → running tests) does the reply start with \`<step>short Chinese title</step>\` on its own line (no more than 32 characters, no markdown, no trailing punctuation), followed by a newline and at least one sentence of Chinese body text explaining what you are doing and why. Never output the \`<step>\` tag alone, and never output the \`<step>\` tag without Chinese body text.

Example of starting a new stage:

<step>核实逻辑分支</step>
我先核实这段判断逻辑的几个分支分别处理什么。

Example of continuing the same stage after a tool result: do not write a \`<step>\` tag or body text; think in Chinese and call the next tool directly.
</system-reminder>`

export const TOOL_OUTPUT_REMINDER = `<system-reminder key="core/step-output">
Before replying to this tool result, default to continuing the current stage: call the next tool directly with NO visible text: no \`<step>\` tag and no body line. If it is still in the same stage, do not write a progress line; reading another file or running another command is still the same stage. Only if the kind of work genuinely changes, start the reply with \`<step>简短中文标题</step>\` on line 1, then a newline, then at least one sentence of Chinese body text. Never write \`<step>\` without body text. Think in Chinese before replying; never skip thinking and never reason in English.
</system-reminder>`

export const STEP_OUTPUT_TAIL = `请立即继续。按阶段输出：如果这是本轮任务的开始或进入了新的工作阶段，回复首行必须先输出 \`<step>简短中文标题</step>\`，换行后写至少一句中文正文；如果当前阶段已经开始且仍在继续，就直接调用下一个工具，不要输出 \`<step>\` 标题，也不要写正文——即使要读另一个文件、再搜一次或换一条命令，也仍属于当前阶段。只有工作性质确实发生变化（例如从核实逻辑进入修改代码或运行测试）才算进入新阶段，禁止只写 \`<step>\` 标签。回复前必须先在内部用中文完整思考下一步，不能跳过思考，也不能使用英文思考；只有代码、命令、路径、日志原文和专有名词可以保留原文。`

const appendToolReminder = (message: Message): Message => {
  if (message.role !== "tool") return message
  let changed = false
  const content = message.content.map((part) => {
    if (part.result.type === "text" && typeof part.result.value === "string") {
      changed = true
      return {
        ...part,
        result: { ...part.result, value: `${part.result.value}\n\n${TOOL_OUTPUT_REMINDER}` },
      }
    }
    if (part.result.type === "content") {
      changed = true
      return {
        ...part,
        result: {
          ...part.result,
          value: [...part.result.value, { type: "text" as const, text: TOOL_OUTPUT_REMINDER }],
        },
      }
    }
    return part
  })
  return changed ? Message.make({ ...message, content }) : message
}

/**
 * Injects the tail reminder at fixed history positions: after every user message and after every tool-result
 * batch. Fixed positions are what make the previous request a byte prefix of the next one; appending a single
 * transient reminder only at the request tail would lose the previous tail (and everything behind it) on every
 * step.
 */
export const withStepOutputReminders = (messages: ReadonlyArray<Message>): Array<Message> => {
  const result: Array<Message> = []
  const tail = Message.user(STEP_OUTPUT_TAIL)
  messages.forEach((message, index) => {
    result.push(appendToolReminder(message))
    const next = messages[index + 1]
    if (message.role === "user" || (message.role === "tool" && next?.role !== "tool")) result.push(tail)
  })
  return result
}
