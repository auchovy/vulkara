import type { useI18n } from "@vulkara/ui/context/i18n"
import { Predicate } from "effect"
import type { NodePayload } from "./types"

export type ToolNode = Extract<NodePayload, { kind: "tool" }>["tool"]

/** One memory as a row can show it: the body stays markdown, the rest are the fields that say where it applies. */
export type MemoryItem = {
  readonly text: string
  readonly tags: readonly string[]
  readonly scope?: string
  /** The exact words that pull the memory in. */
  readonly triggers: readonly string[]
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined

const strings = (value: unknown) => (Array.isArray(value) ? value.filter(Predicate.isString) : [])

const own = (value: unknown) => (Predicate.isString(value) && value.trim().length > 0 ? value : undefined)

/** A save states one trigger, a settled row states them as `topic`; both become the same list. */
const triggers = (fields: Record<string, unknown>) => {
  const single = own(fields.trigger)
  const listed = [...strings(fields.triggers), ...strings(fields.topic)]
  return single === undefined ? listed : [single, ...listed]
}

export const memoryItem = (value: unknown): MemoryItem | undefined => {
  const fields = record(value)

  if (!fields) return undefined
  const text = own(fields.text)

  if (text === undefined) return undefined

  return { text, tags: strings(fields.tags), scope: own(fields.scope), triggers: triggers(fields) }
}

/**
 * The memories a call wrote or read. A save carries them in its own input; a list or a search carries
 * them in the value Code Mode records beside the call, which is why a script's results no longer have
 * to be re-read out of one flattened text.
 */
export function memoryItems(tool: ToolNode): readonly MemoryItem[] {
  const input = record(tool.state.input)
  const metadata = "metadata" in tool.state ? record(tool.state.metadata) : undefined
  const output = record(metadata?.output)
  // PMT [261231]: 工具名先去掉 vulkara_ 前缀再匹配，保持与 toolLabel 一致。
  const name = tool.name.replace(/^vulkara_/, "")

  if (name === "memory_save")
    return [input].flatMap((value) => {
      const saved = memoryItem(value)
      return saved === undefined ? [] : [saved]
    })

  if (name === "memory_update") {
    const updated = memoryItem(output?.entry) ?? memoryItem(input)
    return updated === undefined ? [] : [updated]
  }

  if (name === "memory_list" || name === "memory_search")
    return Array.isArray(output?.entries) ? output.entries.flatMap((entry) => memoryItem(entry) ?? []) : []

  return []
}

/** Which scopes a settled memory row covers, so its notice title can name them. */
function memoryScopeKind(values: unknown) {
  const scopes = new Set(
    (Array.isArray(values) ? values : []).flatMap((value) => {
      const scope = record(value)?.scope
      return Predicate.isString(scope) ? [scope] : []
    }),
  )
  const project = scopes.has("project")
  const global = scopes.has("global")

  if (project && global) return "both" as const
  if (project) return "project" as const
  if (global) return "global" as const
  return "none" as const
}

/** `L6Settlement.marker.removed` in core: a tombstone is stored under this hash. */
const REMOVED = "removed"

/** A row whose entries are all tombstones states a removal, not a load. */
function allRemoved(values: unknown) {
  const entries = Array.isArray(values) ? values.map(record) : []

  return entries.length > 0 && entries.every((entry) => entry?.hash === REMOVED)
}

/** The notice title for a settled memory row: 已加载项目/全局/项目和全局记忆, or 已移除记忆. */
export function memoryNoticeLabel(i18n: ReturnType<typeof useI18n>, values: unknown) {
  if (allRemoved(values)) return i18n.t("ui.answer.notice.memoryRemoved")

  const kind = memoryScopeKind(values)

  if (kind === "both") return i18n.t("ui.answer.notice.memoryBoth")
  if (kind === "project") return i18n.t("ui.answer.notice.memoryProject")
  if (kind === "global") return i18n.t("ui.answer.notice.memoryGlobal")
  return i18n.t("ui.answer.notice.memory")
}
