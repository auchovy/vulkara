export * as SessionTarget from "./session-target.js"

import { ToolFailure } from "@vulkara/ai/effect"
import type { Context } from "@vulkara/vkx/effect/plugin"
import type { SessionInbox } from "@vulkara/schema/session-inbox"
import { parseSessionMention } from "@vulkara/util/session-mention"
import { Effect } from "effect"
import { SessionSchema } from "../../session/schema.js"

/**
 * Resolves a session address the way `send` does: a session ID, an `@session:` mention, or an exact
 * title that matches exactly one session in this project. Anything ambiguous fails with the candidates so
 * the caller can ask instead of guessing. An archived session fails too: it is sealed and takes no work.
 */
export const resolve = (ctx: Context, to: string) =>
  Effect.gen(function* () {
    const found = yield* resolveAny(ctx, to)
    if (found.time?.archived)
      return yield* new ToolFailure({
        message: `会话 ${found.id} 已归档，不接收工作。请让用户恢复它，然后再次发送。`,
      })

    return found
  })

function resolveAny(ctx: Context, to: string) {
  return Effect.gen(function* () {
    const mention = parseSessionMention(to)
    if (mention)
      return yield* ctx.session
        .get({ sessionID: SessionSchema.ID.make(mention.id) })
        .pipe(Effect.mapError((error) => new ToolFailure({ message: `会话未找到：${mention.id}`, error })))

    const found = yield* ctx.session
      .list({ search: to, limit: 5 })
      .pipe(Effect.mapError((error) => new ToolFailure({ message: `无法搜索会话 "${to}"`, error })))

    const [first, second] = found.data
    if (first && !second) return first
    if (!first)
      return yield* new ToolFailure({
        message: `没有会话匹配 "${to}"。如果标题不对或会话在另一个项目中，请使用准确的会话 ID（ses_xxx）。`,
      })
    return yield* new ToolFailure({
      message: [
        `有多个会话匹配 "${to}"：`,
        ...found.data.map((session) => `- ${session.title ?? "未命名"}（${session.id}）`),
        "询问用户要使用哪一个，然后传入它的会话 ID。",
      ].join("\n"),
    })
  })
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/**
 * The session that delivered a pending inbox item, read from the `delivery` envelope `send` and
 * `sendinbox` write into `metadata`. Undefined for a message the user typed, another plugin published,
 * or a delivery whose envelope was stripped, so ownership is never inferred from a missing field.
 */
export function deliveredBy(item: SessionInbox.Info) {
  if (item.type !== "user") return undefined

  const delivery = item.payload.metadata?.["delivery"]
  if (!record(delivery)) return undefined

  const from = delivery["from"]
  if (!record(from)) return undefined

  const sessionID = from["sessionID"]
  return typeof sessionID === "string" ? sessionID : undefined
}
