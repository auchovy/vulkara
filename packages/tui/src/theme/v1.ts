import type { ThemeV1Json } from "@vulkara/theme/tui/v1"

export type { ColorValue, Theme, ThemeColor, ThemeV1Json } from "@vulkara/theme/tui/v1"

/** No V1 themes ship with the TUI: it offers the V2 Vulkara theme only. */
export const DEFAULT_THEMES: Record<string, ThemeV1Json> = {}
