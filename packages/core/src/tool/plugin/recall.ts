export * as RecallTool from "./recall.js"

import { ToolFailure } from "@vulkara/ai/effect"
import type { Context } from "@vulkara/vkx/effect/plugin"
import { SessionMessage } from "@vulkara/schema/session-message"
import type { SessionInbox } from "@vulkara/schema/session-inbox"
import { Effect, Schema } from "effect"
import { Permission } from "../../permission.js"
import { SessionTarget } from "./session-target.js"

export const name = "recall"

export const description = [
  "撤回本会话发出但目标尚未读取的投递，避免目标执行已被替换或误发的指令。",
  "只有当前会话发出的投递可以撤回。用户手动输入的消息、其他会话的投递，以及其他插件发布的任何内容都不会被触碰。",
  "目标已经读取的投递无法撤回。它会报告为失败，而不是悄悄成功；请改用 `send` 发送更正。",
  "撤回由发送消息的会话在此处执行：接收消息的会话无法从自己的收件箱移除它。",
  "`to` 是会话地址：`ses_xxx`、`@session:ses_xxx`，或本项目中的准确会话标题。",
  "`ids` 只撤回这些投递；省略则撤回本会话所有目标尚未读取的投递。",
].join("\n")

export const Input = Schema.Struct({
  to: Schema.String.check(Schema.isMinLength(1)).annotate({
    description: "目标会话：ses_xxx、@session:ses_xxx，或本项目中的准确会话标题。",
  }),
  ids: Schema.optionalKey(Schema.Array(SessionMessage.ID)).annotate({
    description: "要撤回的消息 ID。省略则撤回本会话所有待处理的投递。",
  }),
})

export const Output = Schema.Struct({
  cancelled: Schema.Array(Schema.String),
  failed: Schema.Array(Schema.Struct({ id: Schema.String, reason: Schema.String })),
})

export interface Failure {
  readonly id: string
  readonly reason: string
}

/**
 * Decides what can be withdrawn before anything is cancelled. Ownership comes from the delivery
 * envelope, and an id that is not pending is a delivered or unknown message: it must be reported, not
 * dropped, so a caller never believes a delivered instruction was withdrawn.
 */
export function planRecall(input: {
  readonly pending: readonly SessionInbox.Info[]
  readonly from: string
  readonly ids?: readonly string[]
}): { cancel: string[]; failed: Failure[] } {
  const owned = new Map<string, SessionInbox.Info>(
    input.pending
      .filter((item) => SessionTarget.deliveredBy(item) === input.from)
      .map((item) => [item.id, item] as const),
  )

  if (input.ids === undefined) return { cancel: [...owned.keys()], failed: [] }

  const other = new Set<string>(input.pending.map((item) => item.id))

  return input.ids.reduce<{ cancel: string[]; failed: Failure[] }>(
    (plan, id) => {
      if (owned.has(id)) plan.cancel.push(id)
      else
        plan.failed.push({
          id,
          reason: other.has(id)
            ? "待处理，但不是本会话投递的。recall 只撤回本会话的投递。"
            : "不在待处理状态：已投递或未知。请用 send 发送更正的消息。",
        })

      return plan
    },
    { cancel: [], failed: [] },
  )
}

/**
 * Cancels a plan made by {@link planRecall}. A cancel that fails keeps its real reason, because the
 * server turns an inbox conflict into a no-op and the caller must still learn the message stayed.
 */
export const run = (input: {
  readonly pending: readonly SessionInbox.Info[]
  readonly from: string
  readonly ids?: readonly string[]
  readonly cancel: (id: SessionMessage.ID) => Effect.Effect<void, unknown>
}) =>
  Effect.gen(function* () {
    const plan = planRecall(input)
    const results = yield* Effect.forEach(plan.cancel, (id) =>
      input.cancel(SessionMessage.ID.make(id)).pipe(
        Effect.as({ id, ok: true as const }),
        Effect.catch((error) => Effect.succeed({ id, ok: false as const, reason: reasonOf(error) })),
      ),
    )

    return {
      cancelled: results.flatMap((result) => (result.ok ? [result.id] : [])),
      failed: [
        ...plan.failed,
        ...results.flatMap((result) => (result.ok ? [] : [{ id: result.id, reason: result.reason }])),
      ],
    }
  })

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

export const Plugin = {
  id: "vulkara.tool.recall",
  effect: Effect.fn("RecallTool.Plugin")(function* (ctx: Context) {
    const permission = yield* Permission.Service

    yield* ctx.tool
      .transform((editor) =>
        editor.add({
          name,
          icon: "tool-recall",
          options: { codemode: false },
          description,
          input: Input,
          output: Output,
          execute: (input, context) =>
            Effect.gen(function* () {
              const from = yield* ctx.session
                .get({ sessionID: context.sessionID })
                .pipe(
                  Effect.mapError(
                    (error) => new ToolFailure({ message: `当前会话未找到：${context.sessionID}`, error }),
                  ),
                )
              const target = yield* SessionTarget.resolve(ctx, input.to)

              yield* permission
                .assert({
                  action: name,
                  resources: [target.id],
                  save: [target.id],
                  ...Permission.invocation(context),
                })
                .pipe(
                  Effect.mapError(
                    (error) => new ToolFailure({ message: `不允许在 ${target.id} 中撤回`, error }),
                  ),
                )

              const pending = yield* ctx.session.inbox.list({ sessionID: target.id }).pipe(
                Effect.mapError(
                  (error) => new ToolFailure({ message: `无法读取 ${target.id} 的队列`, error }),
                ),
              )
              const result = yield* run({
                pending,
                from: from.id,
                ids: input.ids,
                cancel: (inboxID) => ctx.session.inbox.cancel({ sessionID: target.id, inboxID, by: from.id }),
              })

              return {
                output: result,
                content: [
                  `已从 @${target.title ?? target.id}（${target.id}）撤回 ${result.cancelled.length} 条待处理投递。`,
                  ...result.cancelled.map((id) => `- ${id}`),
                  ...(result.failed.length === 0
                    ? []
                    : [
                        "未撤回：",
                        ...result.failed.map((failure) => `- ${failure.id}：${failure.reason}`),
                        "已投递的消息无法撤回。请改用 send 发送更正后的指令。",
                      ]),
                ].join("\n"),
                metadata: { sessionID: target.id, cancelled: result.cancelled },
              }
            }),
        }),
      )
      .pipe(Effect.orDie)
  }),
}
