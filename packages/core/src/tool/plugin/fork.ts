export * as ForkTool from "./fork.js"

import { ToolFailure } from "@vulkara/ai/effect"
import type { Context } from "@vulkara/vkx/effect/plugin"
import { SessionFork } from "@vulkara/schema/session-fork"
import { SessionMessage } from "@vulkara/schema/session-message"
import { DateTime, Effect, Schema } from "effect"
import { Permission } from "../../permission.js"
import { SessionSchema } from "../../session/schema.js"
import { ForkEmptyError, MessageNotFoundError, NotFoundError } from "../../session/error.js"
import { SessionTarget } from "./session-target.js"

export const name = "fork"

export const description = [
  "把会话历史复制到一个尚未开始的新会话，以便尝试不同方案而不丢失原始会话。",
  "只做复制：不会投递消息、不会唤醒新会话、不会切换当前会话，也不会中断源会话。之后用 `send` 或 `sendinbox` 给副本安排工作。",
  "`to` 是要复制的会话：ses_xxx、@session:ses_xxx，或本项目中的准确会话标题。省略则 fork 当前会话。fork 另一个会话会复制它的全部历史；这只是报告，不会要求确认。",
  "`before` 复制到该消息之前（不包含该消息）的历史。省略则复制到最新消息（包含）。",
  "无论哪种方式，源会话都不变。结果是一个拥有自己 id 的独立会话。",
].join("\n")

export const Input = Schema.Struct({
  to: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))).annotate({
    description: "要复制的会话。省略则 fork 当前会话。",
  }),
  before: Schema.optionalKey(SessionMessage.ID).annotate({
    description: "复制此消息之前的历史。省略则复制到最新消息（包含）。",
  }),
})

export const Output = Schema.Struct({
  id: SessionSchema.ID,
  title: Schema.optional(Schema.String),
  parentID: Schema.optional(SessionSchema.ID),
  directory: Schema.String,
  boundary: SessionFork.Boundary,
  created: Schema.String,
})

export const Plugin = {
  id: "vulkara.tool.fork",
  effect: Effect.fn("ForkTool.Plugin")(function* (ctx: Context) {
    const permission = yield* Permission.Service

    yield* ctx.tool
      .transform((editor) =>
        editor.add({
          name,
          icon: "tool-fork",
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
              // Omitting `to` forks the caller, which is the common case: branch from here without naming it.
              const target = input.to === undefined ? from : yield* SessionTarget.resolve(ctx, input.to)

              yield* permission
                .assert({
                  action: name,
                  resources: [target.id],
                  save: [target.id],
                  ...Permission.invocation(context),
                })
                .pipe(
                  Effect.mapError(
                    (error) => new ToolFailure({ message: `不允许 fork ${target.id}`, error }),
                  ),
                )

              const forked = yield* ctx.session
                .fork({
                  sessionID: target.id,
                  ...(input.before === undefined ? {} : { before: input.before }),
                })
                .pipe(
                  Effect.catch((error) => {
                    // A wrapped error's own message wins over this one, so the curated text stays unwrapped.
                    if (error instanceof ForkEmptyError)
                      return Effect.fail(
                        new ToolFailure({
                          message: `无法 fork ${target.id}：该会话还没有消息，没有可复制的历史。`,
                        }),
                      )
                    if (error instanceof MessageNotFoundError)
                      return Effect.fail(
                        new ToolFailure({
                          message: `消息 ${input.before} 不在 ${target.id} 中，因此它之前没有可 fork 的内容。`,
                        }),
                      )
                    if (error instanceof NotFoundError)
                      return Effect.fail(new ToolFailure({ message: `会话未找到：${target.id}` }))

                    return Effect.fail(new ToolFailure({ message: `无法 fork ${target.id}`, error }))
                  }),
                )

              const boundary = forked.fork?.boundary
              if (!boundary)
                return yield* new ToolFailure({
                  message: `已 fork 的会话 ${forked.id} 没有记录边界，因此无法确定复制点。`,
                })

              return {
                output: {
                  id: forked.id,
                  title: forked.title,
                  parentID: forked.parentID,
                  directory: forked.location.directory,
                  boundary,
                  created: DateTime.formatIso(forked.time.created),
                },
                content: [
                  `已将 @${target.title ?? target.id}（${target.id}）fork 到 @${forked.title ?? forked.id}（${forked.id}）。`,
                  `副本包含消息 ${boundary.messageID} ${boundary.type === "before" ? "之前" : "及之前"}的历史。`,
                  "这只是副本：没有投递任何消息，没有启动任何步骤，源会话保持不变。",
                  "准备好后，用 send 或 sendinbox 给新会话安排工作。",
                ].join("\n"),
                metadata: { sessionID: forked.id, source: target.id },
              }
            }),
        }),
      )
      .pipe(Effect.orDie)
  }),
}
