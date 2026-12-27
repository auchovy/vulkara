// PMT ISSUE [261227]: 图片体积预算与不支持媒体替换属于上下文输入规则，从 core/session/model-request 收进统一上下文模块。
export * as Media from "./media.js"

import type {
  ContextContentPart,
  ContextMediaAsset,
  ContextMediaPart,
  ContextMessage,
  ContextToolResultPart,
} from "./types.js"

// PMT ISSUE [261227]: 消息请求保留原始常量名与取值，避免面板和测试口径漂移。
export const IMAGE_BYTES_TRIGGER = 25 * 1024 * 1024 // 25 MiB
export const IMAGE_BYTES_TARGET = 15 * 1024 * 1024 // 15 MiB
export const IMAGE_REMOVED =
  "[This image was removed to reduce the request size and is no longer visible. Do not make claims about its contents from memory. If needed, retrieve it again with an available tool or ask the user to attach it again.]"

const mimeToModality = (mime: string) => {
  if (mime.startsWith("image/")) return "image"
  if (mime.startsWith("audio/")) return "audio"
  if (mime.startsWith("video/")) return "video"
  if (mime === "application/pdf") return "pdf"
}

// xAI rejects any other image type (e.g. GIF) with invalid_image, and the stored image would fail every later turn.
const XAI_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp"])

const unsupportedMedia = (
  mime: string,
  name: string | undefined,
  capabilities: { readonly input: ReadonlyArray<string> },
  provider: string | undefined,
) => {
  const modality = mimeToModality(mime)
  if (!modality) return
  const unsupported = !capabilities.input.some((item) => item.startsWith(modality))
    ? modality
    : provider === "xai" && modality === "image" && !XAI_IMAGE_MIMES.has(mime.toLowerCase())
      ? mime
      : undefined
  if (!unsupported) return
  return `ERROR: Cannot read ${name ? `"${name}"` : modality} (this model does not support ${unsupported} input). Inform the user.`
}

// The inline budget counts base64 characters, which are ASCII, so a string's length is its size without scanning it.
// Remote and provider-referenced media carry no local payload and never count toward the inline budget.
const mediaBytes = (media: ContextMediaAsset) => {
  if (media.source.type === "base64") return media.source.data.length
  if (media.source.type === "bytes") return Math.ceil(media.source.data.byteLength / 3) * 4
  return 0
}

const isMediaPart = (part: ContextContentPart): part is ContextMediaPart => part.type === "media"
const isToolResultPart = (part: ContextContentPart): part is ContextToolResultPart => part.type === "tool-result"

export interface MediaTarget {
  readonly mime: string
  readonly name: string | undefined
  readonly bytes: () => number
}

// PMT ISSUE [261227]: 替换媒体时保留未改消息的引用，改写的消息只换 content；泛型维持调用方的消息联合类型。
// PMT ISSUE [261227]: 重建回调让 core 能把改写的消息还原为 AI 的消息类实例，避免破坏 instanceof 链路。
export const replaceMedia = <M extends ContextMessage>(
  messages: ReadonlyArray<M>,
  replace: (media: MediaTarget) => string | undefined,
  rebuild: (message: M) => M = (message) => message,
): ReadonlyArray<M> => {
  const media = (part: ContextMediaPart) => {
    const text = replace({
      mime: part.media.mediaType,
      name: part.filename,
      bytes: () => mediaBytes(part.media),
    })
    return text === undefined ? part : { type: "text" as const, text }
  }
  const toolResult = (part: ContextToolResultPart) => {
    if (part.result.type !== "content" || !Array.isArray(part.result.value)) return part
    const result = part.result
    const value = (
      result.value as ReadonlyArray<{ readonly type: string; readonly mime?: string; readonly name?: string; readonly uri?: string }>
    ).map((item) => {
      if (item.type !== "file") return item
      const text = replace({ mime: item.mime ?? "", name: item.name, bytes: () => item.uri?.length ?? 0 })
      return text === undefined ? item : { type: "text", text }
    })
    return value.every((item, index) => item === (result.value as ReadonlyArray<unknown>)[index])
      ? part
      : { ...part, result: { ...result, value } }
  }
  return messages.map((message) => {
    switch (message.role) {
      case "system":
        return message
      case "user": {
        const content = message.content.map((part) => (isMediaPart(part) ? media(part) : part))
        return sameParts(content, message.content) ? message : rebuild({ ...message, content } as M)
      }
      case "assistant": {
        const content = message.content.map((part) => {
          if (isMediaPart(part)) return media(part)
          return isToolResultPart(part) ? toolResult(part) : part
        })
        return sameParts(content, message.content) ? message : rebuild({ ...message, content } as M)
      }
      case "tool": {
        const content = message.content.map((part) => (isToolResultPart(part) ? toolResult(part) : part))
        return sameParts(content, message.content) ? message : rebuild({ ...message, content } as M)
      }
      default:
        return message
    }
  })
}

const sameParts = (
  next: ReadonlyArray<ContextContentPart>,
  previous: ReadonlyArray<ContextContentPart>,
) => next.every((part, index) => part === previous[index])

// PMT ISSUE [261227]: 不支持的图片/音频/视频/pdf 就地替换成可见错误文本，不改变任何未受影响的消息。
export const unsupportedParts = <M extends ContextMessage>(
  messages: ReadonlyArray<M>,
  capabilities: { readonly input: ReadonlyArray<string> },
  provider?: string,
  rebuild?: (message: M) => M,
) =>
  replaceMedia(
    messages,
    (media) => unsupportedMedia(media.mime, media.name, capabilities, provider),
    rebuild,
  )

const isImage = (mime: string) => mime.toLowerCase().startsWith("image/")

// PMT ISSUE [261227]: 图片预算沿用按总字节触发、回退到目标值的策略，替换前缀保持稳定以复用 prompt cache。
export const boundImages = <M extends ContextMessage>(
  messages: ReadonlyArray<M>,
  rebuild?: (message: M) => M,
) => {
  const sizes = messages.flatMap((message) =>
    message.content.flatMap((part) => {
      if (isMediaPart(part)) return isImage(part.media.mediaType) ? [mediaBytes(part.media)] : []
      if (!isToolResultPart(part) || part.result.type !== "content" || !Array.isArray(part.result.value)) return []
      return (part.result.value as ReadonlyArray<{ readonly type: string; readonly mime?: string; readonly uri?: string }>).flatMap(
        (item) => (item.type === "file" && item.mime && isImage(item.mime) ? [item.uri?.length ?? 0] : []),
      )
    }),
  )
  // Replay the images in order, dropping the oldest down to the target whenever the kept payload passes the trigger.
  // A new image then moves the cut only every (trigger - target) bytes instead of on every request, so the replaced
  // prefix, and with it the provider's prompt cache, stays the same between cuts.
  let cut = 0
  let kept = 0
  for (const size of sizes) {
    kept += size
    if (kept <= IMAGE_BYTES_TRIGGER) continue
    while (kept > IMAGE_BYTES_TARGET) kept -= sizes[cut++]!
  }
  if (cut === 0) return messages

  let index = 0
  return replaceMedia(
    messages,
    (media) => {
      if (!isImage(media.mime)) return
      return index++ < cut ? IMAGE_REMOVED : undefined
    },
    rebuild,
  )
}
