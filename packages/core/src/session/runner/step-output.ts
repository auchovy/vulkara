import { Message } from "@vulkara/ai/effect"

/**
 * Rules that must survive long tool loops. It is transient request decoration: never persisted, so UI and
 * history stay clean, and deterministic on every request, so the provider's cached prefix keeps matching.
 */
export const STEP_OUTPUT_REMINDER = `<system-reminder key="core/step-output">
STRICT: A \`<step>title</step>\` line and its Chinese body mark the START OF A NEW STAGE, not every tool round. One stage normally spans many thinking and tool-call rounds; reading another file, searching again, or running another related command stays in the same stage. If a tool result continues the same stage, call the next tool directly with NO \`<step>\` tag and NO visible body text — most replies after tool results are continuations. Only when the kind of work genuinely changes (for example: verifying logic → editing code → running tests) does the reply start with \`<step>short Chinese title</step>\` on its own line (no more than 32 characters, no markdown, no trailing punctuation), followed by a newline and at least one sentence of Chinese body text explaining what you are doing and why. Never output the \`<step>\` tag alone, and never output the \`<step>\` tag without Chinese body text.

Example of starting a new stage:

<step>核实逻辑分支</step>
我先核实这段判断逻辑的几个分支分别处理什么。

Example of continuing the same stage after a tool result: do not write a \`<step>\` tag or body text; think in Chinese and call the next tool directly.
</system-reminder>`

/**
 * A new user message opens a new stage, so its first request carries one short reminder at the tail instead of a
 * reminder behind every user message in history. It is never persisted and disappears once the reply starts.
 */
export const NEW_STAGE_REMINDER = `<system-reminder key="core/new-stage">
New user message = new stage. Your first visible reply MUST start with a line \`<step>中文短标题</step>\` followed by a newline and at least one sentence of Chinese body text, before any tool call.
</system-reminder>`

export const withNewStageReminder = (messages: ReadonlyArray<Message>): ReadonlyArray<Message> =>
  messages.at(-1)?.role === "user" ? [...messages, Message.user(NEW_STAGE_REMINDER)] : messages
