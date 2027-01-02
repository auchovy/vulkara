// PMT [270102]: btw 小窗会话通过 metadata 标记隔离，只在小窗展示，不进入主工作区列表与搜索。
import type { SessionMetadata } from "@vulkara/client/promise"
// PMT [270102]: 复用 schema 共享的关闭思考档位判定。
import { lowerReasoningVariant } from "@vulkara/schema/model"
import { encodeFilePath } from "@vulkara/util/path"

export function isBtwSession(metadata: SessionMetadata | undefined) {
  return metadata?.btwIsolated === true
}

export function btwSessionMetadata(): SessionMetadata {
  return { btwIsolated: true }
}

export function excludeBtwSessions<T extends { metadata?: SessionMetadata }>(sessions: readonly T[]) {
  return sessions.filter((session) => !isBtwSession(session.metadata))
}

// PMT [270102]: 隔离会话关闭思考复用 kernel 同一套判定，避免对无默认推理的模型强制开启 low 档思考。
export function quietVariant(model: { variants?: ReadonlyArray<{ id: string }> } | undefined, selected?: string) {
  const variants = model?.variants

  if (!variants) return undefined

  return lowerReasoningVariant(variants, selected)
}

// PMT [270102]: 小窗附件走服务端可读的 data URL 或本地 file URI，与主 composer 发送格式一致。
export function btwFileUri(path: string) {
  return `file://${encodeFilePath(path)}`
}
