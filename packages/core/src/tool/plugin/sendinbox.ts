export * as SendInboxTool from "./sendinbox.js"

import { ToolFailure } from "@vulkara/ai/effect"
import type { Context } from "@vulkara/vix/effect/plugin"
import { SessionMessage } from "@vulkara/schema/session-message"
import { FSUtil } from "@vulkara/util/fs-util"
import { Effect, Schema } from "effect"
import { Permission } from "../../permission.js"
import { SessionSchema } from "../../session/schema.js"
import { Delivery } from "./delivery.js"

export const name = "sendinbox"

export const description = [
  "Queue a message in another session's inbox. It is not injected into the current work: the target finishes its current step first, then runs queued messages in arrival order. Nothing is delivered early.",
  "Use it when order or timing matters: the work must strictly follow what the target is already doing, several messages must run in a fixed order, or the user explicitly asks to queue a message for later.",
  "Do not use it for a correction or a new direction the target must pick up now: use `send`, which reaches the target at its next step boundary. Do not use it when the user only mentions, cites, or compares another session, when this session can finish the work, when the target is unclear, or when there is nothing to say. Never use it to talk to the user: your reply is the way to answer them. A session cannot send to itself.",
  '`intent` defaults to "request", which asks the target to do the work and answer with "reply". Use "note" for background information that needs no answer, and "handoff" to transfer ownership of a task. Answering a message usually belongs in `send`; queue a reply only when it must wait for the target to finish its current work, and then pass `replyTo` with the sessionID and messageID it answers.',
  "`to` is a session address: `ses_xxx`, `@session:ses_xxx`, or the exact title of a session in this project. An ambiguous title fails with the candidates; ask the user which one instead of guessing.",
  "If you queued the wrong thing, withdraw it with `recall` before the target reads it. Queued messages are never cancelled automatically.",
  "`files` attaches workspace files to the message. Pass paths relative to the current project directory or absolute paths inside it; a path outside the project directory is rejected.",
].join("\n")

export const Input = Schema.Struct({
  ...Delivery.MessageInput.fields,
  resume: Schema.optionalKey(Schema.Boolean).annotate({
    description: "Whether an idle target should start working immediately. Defaults to true.",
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
                  `Queued for @${title} (${target.id}); it runs after the target finishes its current work, in arrival order.`,
                  `messageID: ${admitted.id}`,
                  ...(prepared.attachments?.length
                    ? [`attached: ${prepared.attachments.map((file) => file.name).join(", ")}`]
                    : []),
                  pendingFromHere > 0
                    ? `${pendingFromHere} earlier message from this session is still pending in the target. It was left in place; call recall with this target to withdraw it if the old plan must not run.`
                    : "No earlier message from this session is pending in the target.",
                ].join("\n"),
                metadata: { sessionID: target.id, messageID: admitted.id, intent: prepared.intent },
              }
            }),
        }),
      )
      .pipe(Effect.orDie)
  }),
}
