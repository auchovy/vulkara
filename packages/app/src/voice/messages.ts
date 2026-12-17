import type { SessionMessageInfo } from "@vulkara/client/promise"
import { parseStepTitle } from "@vulkara/util/session-step-title"

// Responses keeps tool outputs in subsequent rounds. Only conversational text
// belongs in its history preview, never reasoning, attachments or tool output.
export function messageExcerpts(messages: readonly SessionMessageInfo[]) {
  return messages.flatMap((message) => {
    if (message.type !== "assistant" && message.type !== "user" && message.type !== "synthetic") return []

    const text =
      message.type === "assistant"
        ? message.content.some((part) => part.type === "tool")
          ? parseStepTitle(message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n"))
              .text
          : message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")
        : message.text

    return [{ id: message.id, role: message.type, text: text.slice(0, 400) }]
  })
}
