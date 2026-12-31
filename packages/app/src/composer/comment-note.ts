import type { SessionMessageUser } from "@vulkara/client/promise"
import { textBytes } from "@vulkara/session-ui/message-file"
import { Option, Schema } from "effect"
import { Persistence } from "@/runtime/persistence/schema"
import { uuid } from "@vulkara/util/uuid"
import { FileSelection } from "@/workspaces/files/types"
import { durableNote, LegacyBrowserNote, NoteComment, QuoteComment, type ContextItem } from "./schema"

const PromptFileComment = Persistence.struct({
  type: Schema.optional(Schema.Literal("file")),
  path: Schema.String,
  selection: Persistence.optional(FileSelection),
  comment: Schema.String,
  preview: Persistence.optional(Schema.String),
  origin: Persistence.optional(Schema.Literals(["review", "file"])),
})

type PromptFileComment = typeof PromptFileComment.Type

export type PromptComment = PromptFileComment | NoteComment | QuoteComment

/** An attachment the model receives as a path on the server rather than inline bytes. */
export const PromptAttachmentReference = Persistence.struct({
  name: Schema.String,
  mime: Schema.String,
  path: Schema.String,
  // PMT [261231]: 粘贴长文本转成的 txt 附件携带文本大小，消息气泡的附件卡片据此显示大小。
  size: Schema.optional(Schema.Finite),
})

export type PromptAttachmentReference = typeof PromptAttachmentReference.Type

// PMT [261231]: 把输入框里的路径附件转成随消息保存的引用，粘贴文本转成的 txt 带上文本大小。
export function attachmentReference(part: {
  filename: string
  mime: string
  path: string
  pastedText?: string
}): PromptAttachmentReference {
  return {
    name: part.filename,
    mime: part.mime,
    path: part.path,
    ...(part.pastedText !== undefined ? { size: textBytes(part.pastedText) } : {}),
  }
}

// Presentation metadata needs a comments list, which prompts from other clients lack; a malformed comment or
// attachment is skipped rather than discarding the rest.
const decodePromptPresentation = Schema.decodeUnknownOption(
  Schema.Struct({
    displayText: Schema.String,
    comments: Schema.Array(Schema.Unknown),
    attachments: Persistence.array(PromptAttachmentReference),
  }),
)

const decodePromptComment = Schema.decodeUnknownOption(
  Schema.Union([NoteComment, QuoteComment, LegacyBrowserNote, PromptFileComment]),
)

export function readPromptPresentation(metadata: SessionMessageUser["metadata"]) {
  return Option.getOrUndefined(
    Option.map(decodePromptPresentation(metadata), (presentation) => ({
      displayText: presentation.displayText,
      attachments: presentation.attachments,
      comments: presentation.comments.flatMap((item): PromptComment[] => Option.toArray(decodePromptComment(item))),
    })),
  )
}

export function formatAttachmentReference(input: PromptAttachmentReference) {
  return `Attached file: \`${input.path}\``
}

/** A note reads with its live subject while it stays in the app process that attached it. */
export function formatNoteComment(input: NoteComment) {
  if (!input.comment.trim()) return `The user referenced ${input.live?.subject ?? input.subject}.`

  return `用户对 ${input.live?.subject ?? input.subject} 做出了以下评论：${input.comment}`
}

/** Each quoted line is prefixed, so quoted text cannot end the quote early and read as the user's own words. */
export function formatQuoteComment(input: QuoteComment) {
  const quote = `用户引用了以下来自${input.source?.subject ?? "对话中更早"}的内容：\n${input.text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n")}`

  if (!input.comment) return quote

  return `${quote}\n\n用户对这段引用做出了以下评论：${input.comment}`
}

/** Restores a sent comment to the composer, for example after a revert or fork. */
export function commentContextItem(comment: PromptComment): ContextItem {
  // The message may predate this app process, so a note's live references can no longer be trusted.
  if (comment.type === "note") return { ...durableNote(comment), commentID: uuid() }

  if (comment.type === "quote") return { ...comment, commentID: uuid() }

  return {
    type: "file",
    path: comment.path,
    selection: comment.selection,
    comment: comment.comment,
    preview: comment.preview,
    commentOrigin: comment.origin,
  }
}

export function formatCommentNote(input: { path: string; selection?: FileSelection; comment: string }) {
  const start = input.selection ? Math.min(input.selection.startLine, input.selection.endLine) : undefined
  const end = input.selection ? Math.max(input.selection.startLine, input.selection.endLine) : undefined

  const prefix =
    start === undefined || end === undefined
      ? `用户对文件 ${input.path} `
      : start === end
        ? `用户对 ${input.path} 的第 ${start} 行`
        : `用户对 ${input.path} 的第 ${start} 行至第 ${end} 行`

  return `${prefix}做出了以下评论：${input.comment}`
}
