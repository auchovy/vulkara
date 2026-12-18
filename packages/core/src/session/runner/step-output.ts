import { Message } from "@vulkara/ai/effect"
import { normalizeStepTitle } from "@vulkara/util/step-title"
import type { SessionMessage } from "../message.js"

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

/**
 * A group can lose its model-written title when the first reply's title is consumed by the opening thought group and
 * the following work group starts after the reply text. The runner checks the trailing group on every request and
 * appends this transient override when the title is still missing.
 */
export const MISSING_STEP_TITLE_REMINDER = `<system-reminder key="core/missing-step-title">
当前步骤组还没有生成标题。你的下一次回复必须立即在最开头输出 \`<step>中文短标题</step>\`，为当前正在进行的步骤组补上标题（单行，不超过 32 个字符，无 Markdown，无尾标点）。
This overrides the same-stage NO \`<step>\` rule for this one reply: this only backfills the title of the CURRENT group, not a new stage. Output ONLY that \`<step>…</step>\` tag in the first visible text block:
- If you are continuing work with another tool call, do NOT add a visible body paragraph for this title (the body-text rule is suspended for this title-only backfill); continue your usual reasoning and tool call directly.
- If this reply is the final answer to the user (no tool call), put that tag on its own line and then write the final answer normally below it.
After the title is emitted, do not repeat \`<step>\` on later continuations.
</system-reminder>`

type StepRun = {
  readonly members: Array<{ readonly kind: "reasoning" | "tool"; readonly messageID: string }>
  title?: string
}

type StepTitleRecord = {
  readonly messageID: string
  readonly title: string
  readonly streaming: boolean
}

// A synthetic wake opens a fresh transcript segment, so the trailing group belongs to the new segment only.
const opensSegment = (message: SessionMessage.Info) =>
  message.type === "user" ||
  (message.type === "synthetic" && (message.metadata?.source === "shell" || message.metadata?.source === "subagent"))

/**
 * Whether the current turn's trailing step group has no model-written title. This mirrors the published
 * projection's run split (visible text separates runs) and title attachment rules, so the check agrees with the
 * heading the reader actually sees.
 */
export const currentStepGroupMissingTitle = (history: ReadonlyArray<SessionMessage.Info>) => {
  const runs: StepRun[] = []
  const titles: StepTitleRecord[] = []
  let open: StepRun | undefined

  const flush = () => {
    if (!open) return
    runs.push(open)
    open = undefined
  }

  const add = (kind: "reasoning" | "tool", messageID: string) => {
    open ??= { members: [] }
    open.members.push({ kind, messageID })
  }

  for (const message of history) {
    if (opensSegment(message)) {
      flush()
      runs.length = 0
      titles.length = 0
      continue
    }
    if (message.type !== "assistant") continue

    const title = normalizeStepTitle(message.metadata?.stepTitle)
    if (title !== undefined)
      titles.push({ messageID: message.id, title, streaming: message.time.completed === undefined })

    for (const content of message.content) {
      if (content.type === "text") {
        if (content.text.trim() !== "") flush()
      } else if (content.type === "reasoning") {
        if (content.text.trim() !== "") add("reasoning", message.id)
      } else add("tool", message.id)
    }
  }
  flush()

  const current = runs.at(-1)
  if (!current) return false

  const leadingThought = (run: StepRun) => run.members.every((member) => member.kind === "reasoning")

  for (const step of titles) {
    const containing = runs.filter((run) => run.members.some((member) => member.messageID === step.messageID))
    if (containing.length === 0) continue

    const target =
      containing.findLast(leadingThought) ??
      (step.streaming
        ? containing.findLast((run) => run.members.some((member) => member.kind === "tool"))
        : containing.at(-1))

    if (target && target.title === undefined) target.title = step.title
  }

  return current.title === undefined
}

export const withMissingStepTitleReminder = (
  messages: ReadonlyArray<Message>,
  history: ReadonlyArray<SessionMessage.Info>,
): ReadonlyArray<Message> =>
  currentStepGroupMissingTitle(history) ? [...messages, Message.user(MISSING_STEP_TITLE_REMINDER)] : messages
