import { Message } from "@vulkara/ai/effect"

/**
 * Rules that must survive long tool loops. It is transient request decoration: never persisted, so UI and
 * history stay clean, and deterministic on every request, so the provider's cached prefix keeps matching.
 */
export const STEP_OUTPUT_REMINDER = `<system-reminder key="core/step-output">
LANGUAGE: On every reply, including replies after tool results, think in Chinese and write all visible text in Chinese — never switch to English reasoning or text because code, logs, or tool output is English. 每次回复（包括工具结果后的续轮）都必须用中文思考和输出，即使代码、日志或工具结果是英文，也不得改用英文。
A stage is a work phase with one goal, not one thought or one tool round: investigating (reading, searching, inspecting), changing (editing files and configuration), testing (running tests, builds, checks), and verifying or wrapping up are separate stages. While the goal is unchanged, every thinking round and tool result stays in the current stage — call the next tool directly with NO \`<step>\` tag and NO visible body text; never add a new \`<step>\` for each read, search, command, sub-question, or routine tool result. Only when the work advances to a new phase does the next reply start with \`<step>Chinese short title</step>\` on its own line (no more than 32 characters, no markdown or trailing punctuation), a newline, and at least one sentence of Chinese body text before its tool call. Do not put a whole multi-phase task in one stage, and never create one stage per tool round. Never output \`<step>\` alone or without Chinese body text.
</system-reminder>`

/**
 * A new user message opens a new stage, so its first request carries one short reminder at the tail instead of a
 * reminder behind every user message in history. It is never persisted and disappears once the reply starts.
 */
export const NEW_STAGE_REMINDER = `<system-reminder key="core/new-stage">
New user message = new stage. Your first visible reply MUST start with \`<step>中文短标题</step>\` on its own line, followed by a newline and Chinese body text, before any tool call. A stage is one work phase (investigating → changing → testing → verifying/wrapping up), not one thought or one tool round: keep every same-goal thinking round and tool result inside its phase without repeating \`<step>\` or body.
</system-reminder>`

export const withNewStageReminder = (messages: ReadonlyArray<Message>): ReadonlyArray<Message> =>
  messages.at(-1)?.role === "user" ? [...messages, Message.user(NEW_STAGE_REMINDER)] : messages
