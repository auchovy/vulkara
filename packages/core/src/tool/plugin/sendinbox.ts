export * as SendInboxTool from "./sendinbox.js"

import { ToolFailure } from "@vulkara/ai/effect"
import type { Context } from "@vulkara/vkx/effect/plugin"
import { SessionMessage } from "@vulkara/schema/session-message"
import { FSUtil } from "@vulkara/util/fs-util"
import { Effect, Schema } from "effect"
import { Permission } from "../../permission.js"
import { SessionSchema } from "../../session/schema.js"
import { Delivery } from "./delivery.js"

export const name = "sendinbox"

export const description = [
  "在另一个会话的收件箱中排队一条消息。它不会注入当前工作：目标会先完成当前步骤，然后按到达顺序运行排队的消息。不会提前投递任何内容。",
  "当顺序或时机很重要时使用：工作必须严格接在目标当前工作之后、几条消息必须按固定顺序运行，或用户明确要求把消息排队稍后处理。",
  "不要用它发送目标必须立即接收的更正或新方向：请用 `send`，它会在目标的下一个步骤边界送达。如果用户只是提及、引用或比较另一个会话，或本会话能完成工作，或目标不明确，或没有什么可说，就不要使用。绝不要用它和用户说话：你的回复才是回答用户的方式。会话不能给自己发送消息。",
  '`intent` 默认为 "request"，要求目标执行工作并用 "reply" 回答。用 "note" 发送无需回答的背景信息，用 "handoff" 移交任务所有权。回答消息通常应使用 `send`；只有当回复必须等目标完成当前工作时才排队，并传入 `replyTo`，包含所回答的 sessionID 和 messageID。',
  "`to` 是会话地址：`ses_xxx`、`@session:ses_xxx`，或本项目中的准确会话标题。标题有歧义时会返回候选列表并失败；请询问用户是哪一个，不要猜测。",
  "如果排错了内容，在目标读取前用 `recall` 撤回。排队的消息不会自动取消。",
  "`files` 将工作区文件附加到消息。传入相对于当前项目目录的路径，或项目目录内的绝对路径；项目目录之外的路径会被拒绝。",
].join("\n")

export const Input = Schema.Struct({
  ...Delivery.MessageInput.fields,
  resume: Schema.optionalKey(Schema.Boolean).annotate({
    description: "空闲的目标是否应立即开始工作。默认为 true。",
  }),
})

export const Output = Schema.Struct({
  sessionID: SessionSchema.ID,
  messageID: SessionMessage.ID,
  delivery: Schema.Literal("kinbox"),
  /** Deliveries from this session still pending in the target, which `recall` can withdraw. */
  pendingFromHere: Schema.Int,
})

export const Plugin = {
  id: "vulkara.tool.sendinbox",
  effect: Effect.fn("SendInboxTool.Plugin")(function* (ctx: Context) {
    const permission = yield* Permission.Service
    const fs = yield* FSUtil.Service

    yield* ctx.tool
      .transform((editor) =>
        editor.add({
          name,
          icon: "tool-sendinbox",
          options: { codemode: false },
          description,
          input: Input,
          output: Output,
          execute: (input, context) =>
            Effect.gen(function* () {
              const problem = Delivery.replyProblem(input)
              if (problem) return yield* new ToolFailure({ message: problem })

              const { from, target } = yield* Delivery.assertTarget({ ctx, permission, context, to: input.to, action: name })
              const prepared = yield* Delivery.assemble({ fs, from, target, message: input, mode: "kinbox" })
              const pendingFromHere = yield* Delivery.pendingFromHere(ctx, target.id, from.id)
              const admitted = yield* Delivery.admit(ctx, {
                target,
                mode: "kinbox",
                resume: input.resume ?? true,
                ...prepared,
              })
              const title = target.title ?? target.id

              return {
                output: {
                  sessionID: target.id,
                  messageID: admitted.id,
                  delivery: "kinbox" as const,
                  pendingFromHere,
                },
                content: [
                  `已为 @${title}（${target.id}）排队；它会在目标完成当前工作后按到达顺序运行。`,
                  `messageID: ${admitted.id}`,
                  ...(prepared.attachments?.length
                    ? [`已附加：${prepared.attachments.map((file) => file.name).join("、")}`]
                    : []),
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
