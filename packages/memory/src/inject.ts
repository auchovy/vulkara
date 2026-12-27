export * as MemoryInject from "./inject.js"
// PMT ISSUE [261227]: 记忆注入格式与字符预算规则统一由 @vulkara/context 提供，memory 只保留包级导出。
import { MemoryContext } from "@vulkara/context"
import type { MemoryRecord } from "./types.js"

export const MAX_ENTRY_CHARS = MemoryContext.MAX_ENTRY_CHARS
export const PROTOCOL_SHORT = MemoryContext.PROTOCOL_SHORT
export const SECTION_HEADER_CHARS = MemoryContext.SECTION_HEADER_CHARS

export type RenderedBlock = MemoryContext.RenderedBlock<MemoryRecord>

export const entryLine = (record: MemoryRecord): string => MemoryContext.entryLine(record)

/** Greedy pack within `budget`; empty input renders to the empty string (inject nothing). */
export const renderBlock = (entries: readonly MemoryRecord[], budget: number): RenderedBlock =>
  MemoryContext.renderBlock(entries, budget)

/**
 * The session index channel: what this session has saved, listed once. It renders separately because the
 * caller sends it as a one-time synthetic message rather than re-sending it every step.
 */
export const renderSessionIndex = (entries: readonly MemoryRecord[], budget: number): RenderedBlock =>
  MemoryContext.renderSessionIndex(entries, budget)
