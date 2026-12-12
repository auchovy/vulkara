export * as SendTool from "./send.js"

import { ToolFailure } from "@vulkara/ai/effect"
import type { Context } from "@vulkara/vix/effect/plugin"
import { SessionMessage } from "@vulkara/schema/session-message"
import { FSUtil } from "@vulkara/util/fs-util"
import { Effect, Schema } from "effect"
import { Permission } from "../../permission.js"
import { SessionSchema } from "../../session/schema.js"
import { Delivery } from "./delivery.js"

export const name = "send"

export const description = [
  "Send a message to another session. It does not wait in the target's queue: the message is delivered at the target's next step boundary, and the target's current step keeps running until then.",
  "Use it when the user explicitly wants something handed to another session: tell it about a change, ask it to do work, ask for a result or progress, hand over ownership, or answer a message this session received. This is the default way to talk to another session.",
  "Do not use it when the user only mentions, cites, or compares another session; when this session can finish the work itself; when the target is unclear; or when there is nothing to say. Never use it to talk to the user: your reply is the way to answer them. A session cannot send to itself.",
  "Use `sendinbox` instead when the message must wait until the target finishes its current work, when several messages must arrive in a fixed order, or when the user asks to queue it. That tool queues; this one reaches the target at its next step boundary.",
  '`intent` defaults to "request", which asks the target to do the work and answer with "reply". Use "note" for background information that needs no answer, "reply" to answer a message received (then `replyTo` is required), and "handoff" to transfer ownership of a task.',
  "`to` is a session address: `ses_xxx`, `@session:ses_xxx`, or the exact title of a session in this project. An ambiguous title fails with the candidates; ask the user which one instead of guessing.",
  "Pass `interrupt: true` only when the target is running work that must stop now; if the interruption fails, nothing is sent. Delivery alone never cancels earlier messages: withdraw a wrong one with `recall` before the target reads it instead of sending a correction on top.",
  "`files` attaches workspace files to the message. Pass paths relative to the current project directory or absolute paths inside it; a path outside the project directory is rejected.",
].join("\n")

export const Input = Schema.Struct({
  ...Delivery.MessageInput.fields,
  interrupt: Schema.optionalKey(Schema.Boolean).annotate({
    description:
      "Stop the target's current step before delivering. Defaults to false. Use it only when that work must not continue; if the interruption fails, nothing is sent.",
  }),
  resume: Schema.optionalKey(Schema.Boolean).annotate({
    description: "Whether an idle target should start working immediately. Defaults to true.",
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
                            message: `Could not interrupt ${target.id}; nothing was sent`,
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
                  `Sent to @${title} (${target.id}); delivered at its next step boundary.`,
                  `messageID: ${admitted.id}`,
                  ...(prepared.attachments?.length
                    ? [`attached: ${prepared.attachments.map((file) => file.name).join(", ")}`]
                    : []),
                  describeInterruption(input.interrupt ?? false, interrupted),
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

const describeInterruption = (requested: boolean, interrupted: boolean) => {
  if (!requested) return "The target was not interrupted; the message waits for the next step boundary."
  return interrupted
    ? "The target's current step was interrupted before delivery."
    : "The target had no running step to interrupt; the message waits for the next step boundary."
}
