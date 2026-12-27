// PMT ISSUE [261227]: 把运行时指令通知的差异计算、按来源渲染与通知序号推进规则从 core/instruction-state 收进统一上下文模块。
export * as Notices from "./notices.js"

import { Option, Schema } from "effect"

export interface NoticeSource<Key extends string = string, Value = Schema.Json> {
  readonly key: Key
  readonly initial: (value: Value) => string | undefined
  readonly changed: (previous: Value, current: Value) => string | undefined
  readonly removed?: (previous: Value) => string | undefined
}

export interface RenderedNotice<Key extends string = string> {
  readonly key: Key
  readonly text: string
  // PMT ISSUE [261227]: notices() 总是为每条通知分配序号，收紧为必填以匹配 core 的通知记录类型。
  readonly seq: number
}

/** Keys whose notified hash differs from their current hash. */
export const changedKeys = (
  notified: Readonly<Record<string, string | undefined>>,
  current: Readonly<Record<string, string | undefined>>,
) =>
  [...new Set([...Object.keys(notified), ...Object.keys(current)])].filter(
    (key) => notified[key] !== current[key],
  )

/**
 * Per-source notices for the in-flight version. The diff starts from what the model has already been told
 * (`notified_values`), not from the frozen epoch baseline, so a changed source is stated once.
 */
export const notices = <Key extends string>(input: {
  readonly sources: ReadonlyArray<NoticeSource<Key, Schema.Json>>
  readonly previous: Readonly<Record<string, Schema.Json>>
  readonly delta: Readonly<Record<string, Option.Option<Schema.Json>>>
  readonly seq: Readonly<Record<string, number>>
}): ReadonlyArray<RenderedNotice<Key>> =>
  input.sources.flatMap((source) => {
    if (!Object.hasOwn(input.delta, source.key)) return []
    const current = input.delta[source.key]!
    const nextSeq = (input.seq[source.key] ?? 0) + 1
    if (Option.isNone(current)) {
      if (!Object.hasOwn(input.previous, source.key)) return []
      const text = source.removed?.(input.previous[source.key]!)
      return text === undefined ? [] : [{ key: source.key, text, seq: nextSeq }]
    }
    const text = Object.hasOwn(input.previous, source.key)
      ? source.changed(input.previous[source.key]!, current.value)
      : source.initial(current.value)
    return text === undefined ? [] : [{ key: source.key, text, seq: nextSeq }]
  })

/** Each shipped notice advances its own sequence; a key whose source rendered no text consumes nothing. */
export const nextSeq = (
  seq: Readonly<Record<string, number>>,
  keys: ReadonlyArray<string>,
): Record<string, number> => {
  const next = { ...seq }
  for (const key of keys) next[key] = (next[key] ?? 0) + 1
  return next
}
