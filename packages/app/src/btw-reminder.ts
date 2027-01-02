// PMT [270102]: btw 小窗与主工作区切换时按上次状态注入系统提示，避免重复注入。
import type { SessionMetadata } from "@vulkara/client/promise"
import { Option, Schema } from "effect"

// PMT [270102]: 记录上一次 btw 提示时的面板宽高，供同一会话每条消息比对。
const BtwState = Schema.Struct({
  width: Schema.optional(Schema.Finite),
  height: Schema.optional(Schema.Finite),
})

const decodeBtwState = Schema.decodeUnknownOption(BtwState)

// PMT [270102]: btw 与主工作区是隔离会话，跨界面的最近发送来源记在共享全局存储中。
export const BTW_SURFACE_STORAGE_KEY = "btw.surface"

export type BtwSurface = "btw" | "main"

export function parseBtwSurface(value: string | null | undefined): BtwSurface | undefined {
  return value === "btw" || value === "main" ? value : undefined
}

export type BtwReminderResult = { text?: string; metadata?: SessionMetadata }

const previousState = (metadata: SessionMetadata | undefined) => {
  const raw = metadata?.btw

  if (raw === undefined) return undefined

  const decoded = decodeBtwState(raw)

  return Option.isSome(decoded) ? decoded.value : undefined
}

// PMT [270102]: btw 提示包含当前可用宽高，并要求模型输出精简、在该尺寸下可读。
const btwReminder = (width: number, height: number) =>
  `<system-reminder>
当前用户正在 btw 小窗口面板中对话，面板可用宽高约为 ${width}×${height} px。请尽量精简输出，控制表格、代码块与长段落的宽度，确保内容在该面板尺寸下可直接阅读。
</system-reminder>`

// PMT [270102]: 从 btw 切回主工作区时提示模型恢复正常输出。
const mainReminder = () =>
  `<system-reminder>
当前用户已离开 btw 小窗口，正在主工作区中对话。请按正常方式回答，不再受 btw 小窗口的精简与宽度限制。
</system-reminder>`

// PMT [270102]: 根据当前面板宽高决定是否需要在 btw 会话注入提示，并生成更新后的会话 metadata。
export function resolveBtwReminder(input: {
  width?: number
  height?: number
  metadata: SessionMetadata | undefined
}): BtwReminderResult {
  const width = input.width === undefined ? undefined : Math.round(input.width)
  const height = input.height === undefined ? undefined : Math.round(input.height)

  if (width === undefined || height === undefined) return {}

  const previous = previousState(input.metadata)

  // PMT [270102]: btw 面板每条消息都比对宽高，未变化则不重复注入。
  if (previous?.width === width && previous.height === height) return {}

  return {
    text: btwReminder(width, height),
    metadata: { ...input.metadata, btw: { width, height } },
  }
}

// PMT [270102]: 仅当上一次发送来自 btw 时，切回主工作区才注入一次正常回答提示。
export function resolveMainReminder(previous: BtwSurface | undefined) {
  return previous === "btw" ? mainReminder() : undefined
}

// PMT [270102]: 提醒块置于模型可见文本前，界面通过 displayText 只显示用户原文。
export function applyReminder(text: string, reminder: string | undefined) {
  return reminder ? `${reminder}\n\n${text}` : text
}
