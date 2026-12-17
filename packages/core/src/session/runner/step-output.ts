import { Message } from "@vulkara/ai/effect"

/**
 * Rules that must survive long tool loops. It is transient request decoration: never persisted, so UI and
 * history stay clean, and deterministic on every request, so the provider's cached prefix keeps matching.
 */
export const STEP_OUTPUT_REMINDER = `<system-reminder key="core/step-output">
STRICT: A \`<step>title</step>\` line with Chinese body text marks the START OF A NEW STAGE, not every tool round. Analysis (reading, searching, inspecting), edits (changing files), and verification (running tests, builds, commands) are different stages — never fold them into one stage. When the work switches from analysis to edits, or from edits to verification, the next reply MUST start with \`<step>short Chinese title</step>\` on its own line (no more than 32 characters, no markdown, no trailing punctuation), followed by a newline and at least one sentence of Chinese body text, even when the previous turn ended with a tool result. Consecutive tool rounds of the same kind stay in the stage: call the next tool directly with NO \`<step>\` tag and NO visible body text. Never output the \`<step>\` tag alone, and never output the \`<step>\` tag without Chinese body text.

Example of starting a new stage after analysis moves into edits:

<step>修改提醒注入逻辑</step>
我接下来修改 step-output 和 llm 中的提醒注入，再跑测试验证。

Example of continuing the same stage after a tool result: do not write a \`<step>\` tag or body text; think in Chinese and call the next tool directly.
</system-reminder>`

/**
 * A new user message opens a new stage, so its first request carries one short reminder at the tail instead of a
 * reminder behind every user message in history. It is never persisted and disappears once the reply starts.
 */
export const NEW_STAGE_REMINDER = `<system-reminder key="core/new-stage">
New user message = new stage. Your first visible reply MUST start with a line \`<step>中文短标题</step>\` followed by a newline and at least one sentence of Chinese body text, before any tool call. Analysis, edits, and verification are separate stages: open each with its own \`<step>\` title and body.
</system-reminder>`

export const withNewStageReminder = (messages: ReadonlyArray<Message>): ReadonlyArray<Message> =>
  messages.at(-1)?.role === "user" ? [...messages, Message.user(NEW_STAGE_REMINDER)] : messages
