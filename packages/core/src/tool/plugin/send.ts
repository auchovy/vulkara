export * as SendTool from "./send.js"

import { ToolFailure } from "@vulkara/ai/effect"
import type { Context } from "@vulkara/vkx/effect/plugin"
import { SessionMessage } from "@vulkara/schema/session-message"
import { FSUtil } from "@vulkara/util/fs-util"
import { Effect, Schema } from "effect"
import { Permission } from "../../permission.js"
import { SessionSchema } from "../../session/schema.js"
import { Delivery } from "./delivery.js"

export const name = "send"

export const description = [
  "向另一个会话发送消息。它不会在目标队列中等待：消息会在目标的下一个步骤边界投递，目标的当前步骤会继续运行直到那时。",
  "当用户明确希望把某件事交给另一个会话时使用：告知变更、请它做事、索取结果或进度、移交所有权，或回答本会话收到的消息。这是与其他会话对话的默认方式。",
  "如果用户只是提及、引用或比较另一个会话，或者本会话自己就能完成工作，或者目标不明确，或者没有什么可说，就不要使用。绝不要用它和用户说话：你的回复才是回答用户的方式。会话不能给自己发送消息。",
  "当消息必须等目标完成当前工作，或几条消息必须按固定顺序到达，或用户要求排队时，请改用 `sendinbox`。那个工具会排队；此工具会在目标的下一个步骤边界送达。",
  '`intent` 默认为 "request"，要求目标执行工作并用 "reply" 回答。用 "note" 发送无需回答的背景信息，用 "reply" 回答收到的消息（此时必须提供 `replyTo`），用 "handoff" 移交任务所有权。',
  "`to` 是会话地址：`ses_xxx`、`@session:ses_xxx`，或本项目中的准确会话标题。标题有歧义时会返回候选列表并失败；请询问用户是哪一个，不要猜测。",
  "只有在目标正在运行必须立即停止的工作时才传 `interrupt: true`；如果中断失败，则不会发送任何内容。仅凭投递不会取消更早的消息：在目标读取错误消息之前，用 `recall` 撤回它，而不是再叠加一条更正。",
  "`files` 将工作区文件附加到消息。传入相对于当前项目目录的路径，或项目目录内的绝对路径；项目目录之外的路径会被拒绝。",
].join("\n")

export const Input = Schema.Struct({
  ...Delivery.MessageInput.fields,
  interrupt: Schema.optionalKey(Schema.Boolean).annotate({
    description:
      "投递前停止目标的当前步骤。默认为 false。仅当该工作必须停止时使用；如果中断失败，则不会发送任何内容。",
  }),
  resume: Schema.optionalKey(Schema.Boolean).annotate({
    description: "空闲的目标是否应立即开始工作。默认为 true。",
  }),
})

export const Output = Schema.Struct({
  sessionID: SessionSchema.ID,
  messageID: SessionMessage.ID,
  delivery: Schema.Literal("steer"),
  interrupted: Schema.Boolean,
  /** Deliveries from this session still pending in the target, which `recall` can withdraw. */
  pendingFromHere: Schema.Int,
})

/**
 * Interrupts the target only when asked. A false `interrupt` must not touch the target at all, so the decision is a
 * value rather than a skipped side effect buried in the caller.
 */
const interruptFirst = <E>(input: {
  readonly interrupt: boolean
  readonly target: () => Effect.Effect<boolean, E>
}): Effect.Effect<{ interrupted: boolean }, E> =>
  input.interrupt
    ? input.target().pipe(Effect.map((interrupted) => ({ interrupted })))
    : Effect.succeed({ interrupted: false })

export const Plugin = {
  id: "vulkara.tool.send",
  effect: Effect.fn("SendTool.Plugin")(function* (ctx: Context) {
    const permission = yield* Permission.Service
    const fs = yield* FSUtil.Service

    yield* ctx.tool
      .transform((editor) =>
        editor.add({
          name,
          icon: "tool-send",
          options: { codemode: false },
          description,
          input: Input,
          output: Output,
          execute: (input, context) =>
            Effect.gen(function* () {
              const problem = Delivery.replyProblem(input)
              if (problem) return yield* new ToolFailure({ message: problem })

              const { from, target } = yield* Delivery.assertTarget({ ctx, permission, context, to: input.to, action: name })

              // Assemble first: a bad attachment must fail without having touched the target.
              const prepared = yield* Delivery.assemble({ fs, from, target, message: input, mode: "steer" })

              // Interruption is a separate decision from delivery: a failed interruption sends nothing.
              const { interrupted } = yield* interruptFirst({
                interrupt: input.interrupt ?? false,
                target: () =>
                  ctx.session
                    .interrupt({ sessionID: target.id })
                    .pipe(
                      Effect.map((result) => result.interrupted),
                      Effect.mapError(
                        (error) =>
                          new ToolFailure({
                            message: `无法中断 ${target.id}；未发送任何内容`,
                            error,
                          }),
                      ),
                    ),
              })

              const pendingFromHere = yield* Delivery.pendingFromHere(ctx, target.id, from.id)
              const admitted = yield* Delivery.admit(ctx, {
                target,
                mode: "steer",
                resume: input.resume ?? true,
                ...prepared,
              })
              const title = target.title ?? target.id

              return {
                output: {
                  sessionID: target.id,
                  messageID: admitted.id,
                  delivery: "steer" as const,
                  interrupted,
                  pendingFromHere,
                },
                content: [
                  `已发送给 @${title}（${target.id}）；将在它的下一个步骤边界投递。`,
                  `messageID: ${admitted.id}`,
                  ...(prepared.attachments?.length
                    ? [`已附加：${prepared.attachments.map((file) => file.name).join("、")}`]
                    : []),
                  describeInterruption(input.interrupt ?? false, interrupted),
                  pendingFromHere > 0
                    ? `本会话有 ${pendingFromHere} 条更早的消息仍在目标中待处理。它们保持原样；如果旧计划不应执行，请用此目标调用 recall 撤回。`
                    : "本会话没有更早的消息在目标中待处理。",
                ].join("\n"),
                metadata: { sessionID: target.id, messageID: admitted.id, intent: prepared.intent },
              }
            }),
        }),
      )
      .pipe(Effect.orDie)
  }),
}

const describeInterruption = (requested: boolean, interrupted: boolean) => {
  if (!requested) return "目标未被中断；消息将等待下一个步骤边界。"
  return interrupted
    ? "目标当前步骤已在投递前中断。"
    : "目标没有正在运行的步骤可中断；消息将等待下一个步骤边界。"
}
