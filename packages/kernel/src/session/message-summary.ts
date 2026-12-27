export * as SessionMessageSummary from "./message-summary.js"

import { Schema } from "effect"
import type { SessionMessage } from "./message.js"

type Json = Schema.Schema.Type<typeof Schema.Json>

const SHORT_TEXT = 240
const SHORT_REASONING = 800
const MAX_ITEMS = 24
const MAX_KEYS = 32
const MAX_DEPTH = 4

function shorten(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return value.length > SHORT_TEXT ? `${value.slice(0, SHORT_TEXT)}…` : value

  if (Array.isArray(value))
    return depth >= MAX_DEPTH ? [] : value.slice(0, MAX_ITEMS).map((item) => shorten(item, depth + 1))

  if (value === null || typeof value !== "object") return value
  if (depth >= MAX_DEPTH) return {}

  const result: Record<string, unknown> = {}

  for (const [key, item] of Object.entries(value).slice(0, MAX_KEYS)) {
    // File patches are the largest part of an edit result and only the transcript's fallback diff reads them.
    // Keeping an empty patch preserves the file identity and counts for the turn's changed-file list until the step
    // is opened and hydrated.
    if (key === "patch" && typeof item === "string") {
      result[key] = ""
      continue
    }

    result[key] = shorten(item, depth + 1)
  }

  return result
}

function withoutNative<T extends { readonly native?: unknown }>(value: T): Omit<T, "native"> {
  const copy = { ...value }
  delete (copy as { native?: unknown }).native
  return copy as Omit<T, "native">
}

function summarizeTool(tool: SessionMessage.AssistantTool): SessionMessage.AssistantTool {
  const base = withoutNative(tool)
  const state = tool.state

  if (state.status === "streaming") return base

  if (state.status === "running")
    return {
      ...base,
      state: {
        status: "running",
        input: shorten(state.input) as Record<string, unknown>,
        metadata: shorten(state.metadata) as Record<string, Json>,
      },
    }

  if (state.status === "completed")
    return {
      ...base,
      state: {
        status: "completed",
        input: shorten(state.input) as Record<string, unknown>,
        content: [{ type: "text", text: "" }],
        ...(state.metadata === undefined ? {} : { metadata: shorten(state.metadata) as Record<string, Json> }),
      },
    }

  return {
    ...base,
    state: {
      status: "error",
      input: shorten(state.input) as Record<string, unknown>,
      error: state.error,
      content: [{ type: "text", text: "" }],
      ...(state.metadata === undefined ? {} : { metadata: shorten(state.metadata) as Record<string, Json> }),
    },
  }
}

function summarizeAssistant(message: SessionMessage.Assistant): SessionMessage.Assistant {
  const content = message.content.map((item) => {
    if (item.type === "tool") return summarizeTool(item)
    if (item.type === "reasoning") {
      const clean = withoutNative(item)
      return {
        ...clean,
        text: clean.text.length > SHORT_REASONING ? `${clean.text.slice(0, SHORT_REASONING)}…` : clean.text,
      }
    }
    if (item.type === "text") return withoutNative(item)
    return item
  })

  return {
    ...withoutNative(message),
    metadata: {
      ...(message.metadata === undefined ? {} : (shorten(message.metadata) as Record<string, unknown>)),
      summary: true,
    },
    content,
  }
}

export function summarizeMessages<T extends SessionMessage.Info | SessionMessage.MediaInfo>(messages: T[]): T[] {
  return messages.map((message) =>
    message.type === "assistant" ? summarizeAssistant(message) : message,
  ) as unknown as T[]
}
