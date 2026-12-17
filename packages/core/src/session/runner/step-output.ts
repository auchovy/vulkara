import { Message } from "@vulkara/ai/effect"

/**
 * Rules that must survive long tool loops. It is transient request decoration: never persisted, so UI and
 * history stay clean, and deterministic on every request, so the provider's cached prefix keeps matching.
 */
export const STEP_OUTPUT_REMINDER = `<system-reminder key="core/step-output">
Analysis (reading, searching, inspecting), edits (changing files), and verification (tests, builds, commands) are separate stages. Switching between them, even after a tool result, MUST start the reply with \`<step>Chinese short title</step>\` on its own line (no more than 32 characters, no markdown or trailing punctuation), followed by a newline and at least one sentence of Chinese body text, before the tool call. Same-kind tool rounds stay in the stage: call the next tool directly with NO \`<step>\` tag and NO visible body text. Never output \`<step>\` alone or without Chinese body text.
</system-reminder>`

/**
 * A new user message opens a new stage, so its first request carries one short reminder at the tail instead of a
 * reminder behind every user message in history. It is never persisted and disappears once the reply starts.
 */
export const NEW_STAGE_REMINDER = `<system-reminder key="core/new-stage">
New user message = new stage. Your first visible reply MUST start with \`<step>中文短标题</step>\` on its own line, followed by a newline and Chinese body text, before any tool call. Analysis, edits, and verification are separate stages.
</system-reminder>`

export const withNewStageReminder = (messages: ReadonlyArray<Message>): ReadonlyArray<Message> =>
  messages.at(-1)?.role === "user" ? [...messages, Message.user(NEW_STAGE_REMINDER)] : messages
