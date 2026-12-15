export * as SessionCreateTool from "./session-create.js"

import { ToolFailure } from "@vulkara/ai/effect"
import type { Context } from "@vulkara/vkx/effect/plugin"
import { Effect, Schema } from "effect"
import { Permission } from "../../permission.js"
import { SessionSchema } from "../../session/schema.js"

export const name = "create"

export const description = [
  "在本项目中创建新会话并返回其 id。会话是对话，不是文件。",
  "新会话完全独立：它会出现在会话列表中，并像其他会话一样接收消息。它只出于展示目的与此会话关联，不是子 agent。",
  "当工作应在全新上下文中继续而不是在本会话中进行时使用：例如会占满本会话的长任务，或交给另一个 agent 的任务。",
  "传入 `prompt` 让新会话立即以第一条消息开始；省略则让会话保持空闲，之后再向它发送消息。",
  "本会话看不到新会话内部发生的事情。像对待任何其他会话一样，用 `send({ to, text })` 联系它。",
  "如果要启动一个执行此任务并向你回报的 agent，请改用 `subagent`。",
].join("\n")

export const Input = Schema.Struct({
  title: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1)).annotate({
      description: "会话标题。默认为服务器选择的标题。",
    }),
  ),
  prompt: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1)).annotate({
      description:
        "新会话的第一条消息。请写成完整、自包含的请求：新会话看不到本会话的历史。",
    }),
  ),
})

export const Output = Schema.Struct({
  sessionID: SessionSchema.ID,
})

export const Plugin = {
  id: "vulkara.tool.session-create",
  effect: Effect.fn("SessionCreateTool.Plugin")(function* (ctx: Context) {
    const permission = yield* Permission.Service

    yield* ctx.tool
      .transform((editor) =>
        editor.add({
          name,
          icon: "tool-create",
          options: { codemode: false },
          description,
          input: Input,
          output: Output,
          execute: (input, context) =>
            Effect.gen(function* () {
              yield* permission
                .assert({
                  action: name,
                  resources: ["*"],
                  save: ["*"],
                  ...Permission.invocation(context),
                })
                .pipe(
                  Effect.mapError((error) => new ToolFailure({ message: "不允许创建会话", error })),
                )

              const parent = yield* ctx.session
                .get({ sessionID: context.sessionID })
                .pipe(Effect.orElseSucceed(() => undefined))

              // The new session starts with no history, so it needs to know where it came from and why it exists.
              // This is its own system prompt, not a message: it stays in context for every request.
              const purpose = (input.prompt ?? input.title)?.replaceAll(/\s+/g, " ").trim().slice(0, 240)
              const instructions = [
                "你是一个独立会话，由另一个会话通过 create 工具创建，不是子 agent。",
                "和任何会话一样，你可以接收来自用户和其他会话的消息，并保有自己的完整历史。",
                `创建你的会话是 "${parent?.title?.trim() || context.sessionID}"（${context.sessionID}）。`,
                input.title ? `创建时你被赋予标题 "${input.title}"。` : undefined,
                purpose ? `创建者声明的目的是：${purpose}` : "创建者没有声明具体目的。",
                "创建者看不到你如何工作；它只会用 send 给你发送后续消息，并在需要时索取你的结果。",
              ]
                .filter((line): line is string => line !== undefined)
                .join("\n")

              const created = yield* ctx.session
                .create({
                  // The parent is display lineage, not subagent ownership: the new session appears in the session list
                  // and is driven by `send`, while only `subagent` marks an internal child agent.
                  parentID: context.sessionID,
                  title: input.title,
                  metadata: { createdBy: { sessionID: context.sessionID } },
                  prompt: instructions,
                })
                .pipe(Effect.mapError((error) => new ToolFailure({ message: "创建会话失败", error })))

              if (input.prompt) {
                yield* ctx.session
                  .prompt({ sessionID: created.id, text: input.prompt, delivery: "kinbox", resume: true })
                  .pipe(
                    Effect.mapError(
                      (error) =>
                        new ToolFailure({
                          message: `已创建会话 ${created.id}，但其第一条消息未能投递`,
                          error,
                        }),
                    ),
                  )
              }

              const title = created.title ?? created.id

              return {
                output: { sessionID: created.id },
                content: [
                  `已创建会话 @${title}（${created.id}）。`,
                  input.prompt
                    ? "它将从你传入的消息开始运行。"
                    : "它保持空闲，直到收到消息。",
                  `稍后用 send({ to: "${created.id}", text: "..." }) 联系它。`,
                ].join("\n"),
                metadata: { sessionID: created.id },
              }
            }),
        }),
      )
      .pipe(Effect.orDie)
  }),
}
