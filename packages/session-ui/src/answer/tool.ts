import type { SessionMessageAssistant } from "@vulkara/client/promise"
import { Predicate } from "effect"
import type { ProcessActivity } from "./types"

export type ToolPart = Extract<SessionMessageAssistant["content"][number], { type: "tool" }>

export type ToolInput = ToolPart["state"]["input"]

/** Names that share another tool's mark, so parts recorded before `icon` existed still resolve. */
const MARK_ALIASES: Record<string, string> = { execute: "shell", bash: "shell" }

/**
 * The catalog mark a tool declares on `Tool.Info.icon`, or the key its advertised name implies.
 * Parts recorded before that field existed carry no icon, so history resolves by the same convention.
 */
export function toolMark(tool: Pick<ToolPart, "name" | "icon">): string {
  if (tool.icon) return tool.icon

  const label = toolLabel(tool.name)

  return `tool-${(MARK_ALIASES[label] ?? label).replace(/[^a-zA-Z0-9_-]/g, "_")}`
}

/** The advertised tool name without its `vulkara_` namespace prefix, for display and catalog keys. */
export function toolLabel(name: string): string {
  return name.replace(/^vulkara_/, "")
}

/** A tool's input: an object when parsed, raw text while it streams. */
export function toolInput(tool: ToolPart): ToolInput {
  return tool.state.input
}

export function toolOutput(tool: ToolPart): string | undefined {
  if (tool.state.status === "running") {
    const output = tool.state.metadata.output

    return Predicate.isString(output) ? output : undefined
  }

  if (!("content" in tool.state) || !tool.state.content) return undefined
  const text = tool.state.content.flatMap((item) => (item.type === "text" ? [item.text] : [])).join("\n")

  return text || undefined
}

export function toolError(tool: ToolPart): string | undefined {
  if (tool.state.status !== "error") return undefined

  return tool.state.error.message
}

/** An image a tool returned beside its text, such as a screenshot or a read image. */
export type ToolImage = { readonly type: "file"; readonly uri: string; readonly mime: string; readonly name?: string | null }

/** The image attachments of a tool result, in the order the tool returned them. */
export function toolImages(tool: Pick<ToolPart, "state">): ToolImage[] {
  if (!("content" in tool.state) || !tool.state.content) return []

  return tool.state.content.flatMap((part) => (part.type === "file" && part.mime.startsWith("image/") ? [part] : []))
}

/**
 * The file a tool result's images came from, when the tool names one. The client drops stored image payloads from
 * message content, so a picture step falls back to reading the file the tool itself read.
 */
export function toolImagePath(tool: Pick<ToolPart, "name" | "state">): string | undefined {
  const input = tool.state.input

  if (Predicate.isString(input)) return undefined

  return inputField(input, inputKeys(tool.name))
}

const PATH_TOOLS = new Set(["edit", "write", "patch", "apply_patch", "read"])

function inputKeys(name: string) {
  // PMT [261231]: 统一先去掉 vulkara_ 前缀再匹配，避免带前缀的工具退化到兜底分支。
  const label = toolLabel(name)

  if (PATH_TOOLS.has(label)) return ["filePath", "path"]

  if (label === "shell" || label === "bash" || label === "execute") return ["command", "code"]

  if (label === "grep" || label === "glob") return ["pattern"]

  if (label === "websearch") return ["query"]

  if (label === "webfetch") return ["url"]

  return ["filePath", "path", "command", "query", "url", "description"]
}

function inputField(input: Exclude<ToolInput, string>, keys: readonly string[]) {
  for (const key of keys) {
    const value = input[key]

    if (Predicate.isString(value) && value.trim()) return value.trim()
  }

  return undefined
}

/** One line naming the call, for the collapsed row. */
export function toolSummary(tool: ToolPart): string {
  const input = toolInput(tool)
  // PMT [261231]: 摘要里的工具名也统一去 vulkara_ 前缀。
  const name = toolLabel(tool.name)

  if (Predicate.isString(input)) return input.trim() || name
  const detail = inputField(input, inputKeys(tool.name))

  return detail ? `${name} ${detail}` : name
}

/** The DSH work category a tool call belongs to. A read that brings back an image counts as reading pictures. */
export function toolActivity(tool: Pick<ToolPart, "name" | "state">): ProcessActivity {
  // PMT [261231]: 活动分类统一基于去掉 vulkara_ 前缀的工具名。
  const name = toolLabel(tool.name)

  if (name === "read_image") return "readImage"

  if (name === "read") return readsImage(tool) ? "readImage" : "read"

  if (name === "grep" || name === "glob" || name === "list" || name.endsWith("_inspect")) return "search"

  if (["edit", "write", "patch", "apply_patch"].includes(name)) return "edit"

  if (["shell", "bash", "execute"].includes(name)) return "commands"

  if (name === "webfetch") return "webFetch"

  if (name === "websearch") return "webSearch"

  if (name === "subagent" || name === "task") return "subagents"

  if (["todo", "todowrite", "task_plan"].includes(name)) return "plan"

  // Memory calls are their own step: they say what the session will remember, not what it looked at.
  if (name.startsWith("memory_")) return "memory"

  return "tools"
}

/** The image extensions the read tool returns as media rather than text. */
const IMAGE_PATH = /\.(png|jpe?g|gif|webp)$/i

/**
 * Whether a read call shows a picture: once its result carries an image, or, while it still runs, when its path
 * names one. The result decides because the read tool detects media from the file's bytes.
 */
function readsImage(tool: Pick<ToolPart, "name" | "state">) {
  if (toolImages(tool).length > 0) return true

  const input = tool.state.input

  if (Predicate.isString(input)) return false
  const path = input.path ?? input.filePath

  return Predicate.isString(path) && IMAGE_PATH.test(path)
}

/** The argument text a row shows beside its action, preferring a written description. */
export function toolDescription(tool: ToolPart): string | undefined {
  const input = toolInput(tool)

  if (Predicate.isString(input)) return input.trim() || undefined

  const keys =
    // PMT [261231]: skill 判断也去前缀。
    toolLabel(tool.name) === "skill"
      ? ["name", "skill"]
      : ["description", "command", "cmd", "filePath", "path", "pattern", "url", "query", "task"]

  return inputField(input, keys)
}

/**
 * PMT ISSUE [261225]: the generated description a shell command carries in its metadata. The command row shows it
 * as its title instead of the generic "Run command" phrase and never prints the raw command after it.
 */
export function toolCommandDescription(tool: Pick<ToolPart, "name" | "state">): string | undefined {
  if (toolActivity(tool) !== "commands") return undefined

  const metadata = "metadata" in tool.state ? tool.state.metadata : undefined
  const description = metadata?.description

  return Predicate.isString(description) && description.trim() ? description.trim() : undefined
}

/**
 * PMT ISSUE [261225]: a finished shell step reports its exit status in metadata; the row shows it beside the title.
 */
export function toolExitCode(tool: Pick<ToolPart, "state">): number | undefined {
  if (!("metadata" in tool.state)) return undefined

  const exit = tool.state.metadata?.exit

  return typeof exit === "number" ? exit : undefined
}

/**
 * PMT ISSUE [261225]: a shell step stays out of the timeline until its generated label settles, so the reader
 * never sees a bare "Run command" row that is replaced a moment later.
 */
export function toolCommandPending(tool: Pick<ToolPart, "name" | "state">): boolean {
  if (toolLabel(tool.name) !== "shell") return false

  if (tool.state.status === "streaming") return true

  // A settled label — even an empty one after a failed generation — carries the description key.
  return tool.state.status === "running" && !("description" in tool.state.metadata)
}

/** Multi-line text for the expanded body. */
export function toolDetail(tool: ToolPart): string {
  const input = toolInput(tool)
  const body = Predicate.isString(input) ? input : JSON.stringify(input, null, 2)
  const output = toolOutput(tool)
  const error = toolError(tool)

  return [body, error ?? output].filter(Boolean).join("\n\n")
}
