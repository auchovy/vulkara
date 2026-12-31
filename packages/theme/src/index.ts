export { withAlpha, type HexColor } from "./color"

// PMT [261231]: 主题可切换，列出所有主题 id 并校验存储值。
export const THEME_IDS = ["vulkara", "vulkara-v2"] as const

export type ThemeId = (typeof THEME_IDS)[number]

// PMT [261231]: 默认主题为以白色浅色模式起步的 vulkara-v2。
// PMT [261231]: 默认主题改回 vulkara。
export const DEFAULT_THEME_ID: ThemeId = "vulkara"

export function isThemeId(value: string): value is ThemeId {
  return (THEME_IDS as readonly string[]).includes(value)
}
