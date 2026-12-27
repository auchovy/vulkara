export * as L6Settlement from "./l6-settlement.js"

import { and, asc, eq } from "drizzle-orm"
import { Effect } from "effect"
import type { Message } from "@vulkara/ai/effect"
import { UserMessage } from "@vulkara/ai/effect"
// PMT ISSUE [261227]: 记忆结算纯规则迁入统一上下文模块，core 只保留数据库读取与 UserMessage 适配。
import { MemoryContext } from "@vulkara/context"
import type { Database } from "../database/database.js"
import { SessionMessageTable } from "./sql.js"
import type { SessionSchema } from "./schema.js"

/**
 * Settlement for the memory layer: what a conversation keeps as history, and what has to be said again.
 *
 * The settlement rules (hashing, id diffing, `<memory>` rendering and row folding) live in
 * `@vulkara/context` as `MemoryContext`; this file owns only the durable row read and the
 * `UserMessage` rewrite adapter.
 */

export type Delivered = MemoryContext.Delivered
export type SettledRow = MemoryContext.SettledRow
export type Settled = MemoryContext.Settled

// PMT ISSUE [261227]: 结算标记、渲染与差异规则转由上下文模块维护，避免与历史折叠规则分叉。
export const marker = MemoryContext.marker
export const render = MemoryContext.render
export const settle = MemoryContext.settle
export const record = MemoryContext.record

/**
 * Reads back this Session's settled memory rows.
 *
 * `rows` is every row this file wrote, oldest first, so `nextSeq` counts them: a Session's order is stable
 * across compactions because the counting never resets, which a per-epoch count would. `known` keeps only the
 * rows from `epochStart` on — a compaction advances the epoch at exactly the point where those rows stop being
 * readable line by line, so the same cutoff that hides the transcript hides the settled state with it, and no
 * separate invalidation is needed.
 */
export const known = (input: {
  readonly db: Database.Interface["db"]
  readonly sessionID: SessionSchema.ID
  readonly epochStart: number
}): Effect.Effect<{ known: ReadonlyMap<string, SettledRow>; nextSeq: number }> =>
  input.db
    .select({ seq: SessionMessageTable.seq, data: SessionMessageTable.data })
    .from(SessionMessageTable)
    .where(and(eq(SessionMessageTable.session_id, input.sessionID), eq(SessionMessageTable.type, "synthetic")))
    .orderBy(asc(SessionMessageTable.seq))
    .all()
    .pipe(
      Effect.orDie,
      Effect.map((rows) => MemoryContext.foldRows({ rows, epochStart: input.epochStart })),
    )

/** Replaces the memory block the plugin appended, so the request carries only what settlement produced. */
export const rewrite = (input: {
  readonly messages: ReadonlyArray<Message>
  readonly blocked: ReadonlySet<string>
  readonly replacement: string
}): ReadonlyArray<Message> =>
  input.messages.map((message) => {
    if (message.role !== "user") return message
    const content = MemoryContext.replaceContent(message.content, input.blocked, input.replacement)
    return content === undefined ? message : new UserMessage({ ...message, content: [...content] })
  })
