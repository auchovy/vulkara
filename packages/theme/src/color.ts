export type HexColor = `#${string}`

export function withAlpha(color: HexColor, alpha: number): string {
  const h = color.replace("#", "")
  const full =
    h.length === 3 || h.length === 4
      ? h
          .split("")
          .map((c) => c + c)
          .join("")
      : h
  const num = parseInt(full.length === 8 ? full.slice(0, 6) : full, 16)

  return `rgba(${(num >> 16) & 255}, ${(num >> 8) & 255}, ${num & 255}, ${alpha})`
}
