// PMT ISSUE [261226]: 把上下文装配规则（冻结段来源键、易变段排序、通知渲染、前缀指纹门禁映射）收进统一模块，core 只保留 provider 适配与领域文本渲染。

// PMT ISSUE [261227]: 历史重放折叠规则与渲染拼接规则并入上下文装配模块，core 只保留数据库读取。
import { foldMemory } from "./memory.js"
import type { ContextEntry } from "./entry.js"
import type { Rendered } from "./report.js"

/** The volatile system-prefix segments, in cache order. */
export type VolatileKind = "agent" | "identity" | "project" | "session"

export interface VolatilePart {
  readonly kind: VolatileKind
  readonly text: string
}

/**
 * The audit source key of each frozen volatile segment. The panel and the Step's own report must
 * name the same bytes the same way, so this mapping lives once here: the identity block is
 * `core/model-identity`, never a synthesized `core/identity`, and the project block reports its
 * instruction key.
 */
// PMT ISSUE [261226]: 冻结段只保留审计来源键；未消费的展示标题、落点与生命周期元数据随来源契约删除。
export const sourceKeys = {
  agent: "system",
  identity: "core/model-identity",
  project: "core/project",
  session: "session",
} as const satisfies Record<VolatileKind, string>

/** PMT ISSUE [261226]: 来源键查询统一走常量表。 */
export const frozenSourceKey = (kind: VolatileKind) => sourceKeys[kind]

/** Orders the volatile segments in cache order, dropping the absent ones. */
export const volatileParts = (input: {
  readonly agent: string
  readonly identity?: string
  readonly project?: string
  readonly session?: string
}): ReadonlyArray<VolatilePart> => [
  { kind: "agent", text: input.agent },
  ...(input.identity ? [{ kind: "identity" as const, text: input.identity }] : []),
  ...(input.project ? [{ kind: "project" as const, text: input.project }] : []),
  ...(input.session ? [{ kind: "session" as const, text: input.session }] : []),
]

/** This Session's own instructions, rendered as their own frozen system part. */
export const sessionBlock = (prompt: string) =>
  [
    "# Session instructions",
    "",
    "The user wrote these instructions for this session only.",
    "They apply on top of the project's instructions for as long as this session runs.",
    "",
    prompt,
  ].join("\n")

// PMT ISSUE [261227]: 指令基线来源的固定顺序由上下文模块声明，core 按要求拼接自己的来源而不内联顺序。
export const baselineOrder = [
  "codemode",
  "mcp",
  "references",
  "skills",
  "project",
  "discovery",
  "builtins",
  "entries",
] as const
export type BaselineKind = (typeof baselineOrder)[number]

// PMT ISSUE [261227]: 渲染来源用同一分隔符拼接；`Instructions.join` 转调此规则，保持字节一致。
export const joinRendered = (rendered: ReadonlyArray<{ readonly text: string }>) =>
  rendered.map((source) => source.text).join("\n\n")

// PMT ISSUE [261227]: 历史重放时移除已消费的 `<system-reminder>`，并按 id 折叠 `<memory>` 行到最新状态。
export const foldEpochText = (text: string) => {
  const stripped = text.replace(/<system-reminder\b[^>]*>[\s\S]*?<\/system-reminder>/g, "")
  return stripped.replace(/<memory>[\s\S]*?<\/memory>/g, (block) => foldMemory(block))
}

/** The appended form of runtime instruction notices: one self-contained block per key. */
export const renderNotices = (
  notices: ReadonlyArray<{ readonly key: string; readonly text: string; readonly seq?: number }>,
) =>
  notices
    .map(
      (notice) =>
        `<system-reminder key="${notice.key}"${notice.seq === undefined ? "" : ` seq="${notice.seq}"`}>\n${notice.text}\n</system-reminder>`,
    )
    .join("\n")

/** One injected source as the container records it: key, size in characters, and the text it contributed. */
export const rendered = (source: {
  readonly key: string
  readonly text: string
  readonly items?: ReadonlyArray<{ readonly name: string; readonly text: string }>
}): Rendered => ({
  key: source.key,
  chars: source.text.length,
  text: source.text,
  // The records behind a block (each retrieved memory, say): the panel names them instead of
  // showing only that the block was injected.
  ...(source.items?.length
    ? {
        items: source.items.map((item) => ({
          name: item.name,
          chars: item.text.length,
          text: item.text,
        })),
      }
    : {}),
})

/**
 * One assembled system segment as the tail gate fingerprints it. `id` carries the part's
 * attribution — its first reported source key, falling back to position — so a violation names
 * which key was where when the prefix moved. The gate compares model-visible text bytes.
 */
export const frozenEntry = (
  index: number,
  part: { readonly text: string; readonly sourceKey?: string },
): ContextEntry => ({
  id: part.sourceKey ?? `system:${index}`,
  source: "assembler",
  text: part.text,
})

/**
 * The hook's side of the comparison. Inside the frozen segment the identity fields are copied
 * from the assembler entry, so only text bytes can differ — a metadata edit that leaves the
 * model-visible text intact is not a cache break and must not trip the gate. Past the segment
 * the part is hook-owned tail and is never compared by `checkTailOnly`.
 */
export const gatedEntry = (
  frozen: ReadonlyArray<ContextEntry>,
  index: number,
  part: { readonly text: string },
): ContextEntry => {
  const base = frozen[index]
  return base === undefined
    ? { id: `system:${index}`, source: "hook", text: part.text }
    : { ...base, text: part.text }
}
