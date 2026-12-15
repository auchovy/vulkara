export * as Delivery from "./delivery.js"

import { ToolFailure } from "@vulkara/ai/effect"
import type { Context } from "@vulkara/vkx/effect/plugin"
import { SessionMessage } from "@vulkara/schema/session-message"
import type { Tool } from "@vulkara/schema/tool"
import { FSUtil } from "@vulkara/util/fs-util"
import { getFilename } from "@vulkara/util/path"
import { Clock, Effect, Schema } from "effect"
import { basename, isAbsolute, join } from "path"
import { pathToFileURL } from "url"
import { Mime } from "../../mime.js"
import { Permission } from "../../permission.js"
import { SessionSchema } from "../../session/schema.js"
import { SessionTarget } from "./session-target.js"
import { Timestamp } from "./timestamp.js"

/** How the target receives the message: at its next step boundary, or after its current work finishes. */
export type Mode = "steer" | "kinbox"

export type FileInput = { readonly path: string; readonly name?: string; readonly description?: string }

/** The message fields both cross-session tools send. `send` adds interruption; `sendinbox` adds nothing. */
export const MessageInput = Schema.Struct({
  to: Schema.String.check(Schema.isMinLength(1)).annotate({
    description: "目标会话：ses_xxx、@session:ses_xxx，或本项目中的准确会话标题。",
  }),
  text: Schema.String.check(Schema.isMinLength(1)).annotate({
    description: "消息正文。写出目标会话行动所需的信息；它看不到本会话的历史。",
  }),
  files: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        path: Schema.String.check(Schema.isMinLength(1)).annotate({
          description: "项目目录内文件的工作区相对路径或绝对路径。",
        }),
        name: Schema.optionalKey(Schema.String).annotate({
          description: "显示名称。默认为文件的 basename。",
        }),
        description: Schema.optionalKey(Schema.String).annotate({
          description: "关于该文件是什么的简短说明，显示在附件旁。",
        }),
      }),
    ),
  ).annotate({
    description: "要附加到消息的文件。每个文件都从源项目目录读取。",
  }),
  intent: Schema.optionalKey(Schema.Literals(["request", "reply", "note", "handoff"])).annotate({
    description:
      '目标应如何处理这条消息。默认为 "request"。回答消息时使用 "reply" 并提供 replyTo。',
  }),
  replyTo: Schema.optionalKey(
    Schema.Struct({
      sessionID: SessionSchema.ID,
      messageID: SessionMessage.ID,
    }),
  ).annotate({
    description: "正在回答的消息。intent 为 reply 时必填。",
  }),
  expectsReply: Schema.optionalKey(Schema.Boolean).annotate({
    description: "目标是否应回复。request 和 handoff 默认 true。",
  }),
  deadline: Schema.optionalKey(Schema.String).annotate({
    description: "期望回复的时间，可以是 ISO 日期或简短的人类可读描述。",
  }),
})

export type MessageInput = typeof MessageInput.Type

export type Attachment = {
  readonly uri: string
  readonly name: string
  readonly description?: string
  readonly mime: string
  readonly path: string
}

export type Envelope = {
  readonly kind: "session.delivery"
  readonly id: SessionMessage.ID
  readonly from: {
    readonly sessionID: SessionSchema.ID
    readonly title?: string
    readonly directory: string
    readonly agent?: string
  }
  readonly to: SessionSchema.ID
  readonly mode: Mode
  readonly intent: "request" | "reply" | "note" | "handoff"
  readonly replyTo: { readonly sessionID: SessionSchema.ID; readonly messageID: SessionMessage.ID } | undefined
  readonly expectsReply: boolean
  readonly deadline: string | undefined
}

/** An `intent: "reply"` names the message it answers; without `replyTo` there is nothing to attach the answer to. */
export const replyProblem = (input: MessageInput) =>
  (input.intent ?? "request") === "reply" && input.replyTo === undefined
    ? 'intent "reply" 需要 replyTo，包含所回答消息的 sessionID 和 messageID。'
    : undefined

/**
 * Resolves the sender and the target and authorizes the send. Both tools address sessions identically, so the
 * resolution, the self check and the permission prompt live here instead of drifting apart in each tool.
 */
export const assertTarget = Effect.fn("Delivery.assertTarget")(function* (input: {
  readonly ctx: Context
  readonly permission: Permission.Interface
  readonly context: Tool.Context
  readonly to: string
  readonly action: string
}) {
  const from = yield* input.ctx.session
    .get({ sessionID: input.context.sessionID })
    .pipe(
      Effect.mapError(
        (error) => new ToolFailure({ message: `当前会话未找到：${input.context.sessionID}`, error }),
      ),
    )
  const target = yield* SessionTarget.resolve(input.ctx, input.to)

  if (target.id === from.id)
    return yield* new ToolFailure({ message: "会话不能给自己发送消息。" })

  yield* input.permission
    .assert({
      action: input.action,
      resources: [target.id],
      save: [target.id],
      ...Permission.invocation(input.context),
    })
    .pipe(
      Effect.mapError((error) => new ToolFailure({ message: `不允许向 ${target.id} 发送消息`, error })),
    )

  return { from, target }
})

/**
 * Attachments travel two ways: `prompt.files` gives the target's model the bytes, while
 * `metadata.attachments` gives the client the name, mime and path it renders beside the message. Resolve both from
 * one read so they cannot disagree.
 */
export const resolveAttachments = Effect.fn("Delivery.resolveAttachments")(function* (
  fs: FSUtil.Interface,
  directory: string,
  files: readonly FileInput[] | undefined,
) {
  if (!files?.length) return undefined
  const root = yield* fs.resolve(directory)
  return yield* Effect.forEach(
    files,
    (file) =>
      Effect.gen(function* () {
        const absolute = yield* fs
          .resolve(isAbsolute(file.path) ? file.path : join(directory, file.path))
          .pipe(Effect.mapError(() => new ToolFailure({ message: `无法解析附件文件：${file.path}` })))
        if (!FSUtil.contains(root, absolute))
          return yield* new ToolFailure({
            message: `无法附加 ${file.path}：它在项目目录之外。`,
          })
        const info = yield* fs
          .stat(absolute)
          .pipe(Effect.mapError(() => new ToolFailure({ message: `附件文件未找到：${file.path}` })))
        if (info.type !== "File")
          return yield* new ToolFailure({ message: `无法附加 ${file.path}：它不是文件。` })
        const bytes = yield* fs
          .readFile(absolute)
          .pipe(Effect.mapError(() => new ToolFailure({ message: `无法读取附件文件：${file.path}` })))
        return {
          uri: pathToFileURL(absolute).href,
          name: file.name ?? basename(absolute),
          description: file.description,
          mime: Mime.detect(bytes),
          path: absolute,
        }
      }),
    { concurrency: 4 },
  )
})

/** One message's model-visible envelope, the mail header a person reads, and the attachments both carry. */
export const assemble = Effect.fn("Delivery.assemble")(function* (input: {
  readonly fs: FSUtil.Interface
  readonly from: SessionSchema.Info
  readonly target: SessionSchema.Info
  readonly message: MessageInput
  readonly mode: Mode
}) {
  const attachments = yield* resolveAttachments(input.fs, input.from.location.directory, input.message.files)
  const messageID = SessionMessage.ID.create()
  const sentAt = Timestamp.local(yield* Clock.currentTimeMillis)
  const intent = input.message.intent ?? "request"
  const expectsReply = input.message.expectsReply ?? (intent === "request" || intent === "handoff")
  const replyTo =
    input.message.replyTo === undefined
      ? undefined
      : `${input.message.replyTo.sessionID}/${input.message.replyTo.messageID}`

  const envelope: Envelope = {
    kind: "session.delivery",
    id: messageID,
    from: {
      sessionID: input.from.id,
      title: input.from.title,
      directory: input.from.location.directory,
      agent: input.from.agent,
    },
    to: input.target.id,
    mode: input.mode,
    intent,
    replyTo: input.message.replyTo,
    expectsReply,
    deadline: input.message.deadline,
  }

  const arrival =
    input.mode === "steer"
      ? "在目标的下一个步骤边界；目标的当前步骤会继续运行直到那时"
      : "在目标完成当前工作之后，按到达顺序执行"
  const text = [
    "⟦跨会话消息⟧",
    `from: @${input.from.title ?? input.from.id} (${input.from.id})${input.from.agent ? ` · ${input.from.agent}` : ""}`,
    `project: ${input.from.location.directory}`,
    `delivery: ${arrival}`,
    `intent: ${intent}`,
    `reply_to: ${replyTo ?? "无"}`,
    `expects_reply: ${expectsReply ? "是" : "否"}${input.message.deadline ? `（截止 ${input.message.deadline}）` : ""}`,
    ...(expectsReply
      ? [
          `reply_with: send({ to: "${input.from.id}", intent: "reply", replyTo: { sessionID: "${input.from.id}", messageID: "${messageID}" }, text: "..." })`,
        ]
      : []),
    `sent_at: ${sentAt}`,
    "⟦消息⟧",
    input.message.text,
    ...(attachments?.length
      ? ["⟦附件⟧", ...attachments.map((file) => `${file.name}: ${file.path}`)]
      : []),
  ].join("\n")

  // What a person reads in place of the envelope above: a mail header. A session link shows the title and agent while
  // its tooltip carries the full address, and the project path renders as its folder name through the Markdown
  // local-path decoration.
  const sessionLink = (session: { id: string; title?: string; agent?: string }) => {
    const title = session.title ?? session.id
    // A fresh session has no agent yet, so naming one would invent a choice the user never made.
    const suffix = session.agent ? ` · ${session.agent}` : ""
    // A title is arbitrary text, so it must not close the link or its quoted tooltip early.
    const escaped = title.replace(/([\\[\]])/g, "\\$1")
    const tooltip = `@${title} (${session.id})${suffix}`.replace(/([\\"])/g, "\\$1")

    return `[@${escaped}${suffix}](@session:${session.id} "${tooltip}")`
  }
  const displayText = [
    // Each mail-header line ends with a backslash so Markdown keeps its own line instead of folding the block into
    // one paragraph.
    `from: ${sessionLink(input.from)}\\`,
    `to: ${sessionLink(input.target)}\\`,
    `project: [${getFilename(input.from.location.directory)}](@project:${input.from.location.directory})\\`,
    `intent: ${intent}\\`,
    `expects_reply: ${expectsReply ? "yes" : "no"}${input.message.deadline ? `, by ${input.message.deadline}` : ""}\\`,
    `sent_at: ${sentAt}`,
    "",
    "---",
    "",
    input.message.text,
  ].join("\n")

  return { messageID, sentAt, attachments, intent, expectsReply, envelope, text, displayText }
})

/** What this session already delivered that the target has not read yet, which `recall` can withdraw. */
export const pendingFromHere = Effect.fn("Delivery.pendingFromHere")(function* (
  ctx: Context,
  target: SessionSchema.ID,
  from: SessionSchema.ID,
) {
  const pending = yield* ctx.session
    .inbox.list({ sessionID: target })
    .pipe(Effect.mapError((error) => new ToolFailure({ message: `无法读取 ${target} 的队列`, error })))
  return pending.filter((item) => SessionTarget.deliveredBy(item) === from).length
})

export const admit = Effect.fn("Delivery.admit")(function* (
  ctx: Context,
  input: {
    readonly target: SessionSchema.Info
    readonly mode: Mode
    readonly resume: boolean
    readonly messageID: SessionMessage.ID
    readonly text: string
    readonly displayText: string
    readonly envelope: Envelope
    readonly attachments: readonly Attachment[] | undefined
  },
) {
  return yield* ctx.session
    .prompt({
      id: input.messageID,
      sessionID: input.target.id,
      text: input.text,
      files: input.attachments?.map((file) => ({
        uri: file.uri,
        name: file.name,
        description: file.description,
      })),
      // Presentation needs all three fields; a missing one drops the whole record and shows `text`.
      metadata: {
        delivery: input.envelope,
        displayText: input.displayText,
        comments: [],
        attachments: input.attachments?.map((file) => ({
          name: file.name,
          mime: file.mime,
          path: file.path,
        })) ?? [],
      },
      delivery: input.mode,
      resume: input.resume,
    })
    .pipe(
      Effect.mapError((error) => new ToolFailure({ message: `发送消息到 ${input.target.id} 失败`, error })),
    )
})
