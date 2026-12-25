// PMT ISSUE [261225]: the 2D canvas and the 3D scene read the same design-token palette, so the graph colours and
// tick font stay in one place instead of drifting apart in each block.
export type PlotPalette = {
  readonly series: readonly string[]
  readonly grid: string
  readonly axis: string
  readonly tick: string
  readonly background: string
  readonly font: string
}

// PMT ISSUE [261225]: plot rows pair a series index with its swatch colour; both engines share the same six slots.
export const SERIES_COUNT = 6

// PMT ISSUE [261225]: graph colours come from the design tokens on the host; this fallback keeps the graph legible
// before the host resolves its custom properties. The font has no literal fallback: it comes from the host's computed
// code font so the user's font choice always applies.
const DEFAULT_PALETTE: Omit<PlotPalette, "font"> = {
  series: ["#3b82f6", "#10b981", "#ef4444", "#f59e0b", "#06b6d4", "#9ca3af"],
  grid: "rgba(128, 128, 128, 0.25)",
  axis: "rgba(128, 128, 128, 0.5)",
  tick: "rgba(128, 128, 128, 0.85)",
  background: "#ffffff",
}

export function readPalette(element: HTMLElement): PlotPalette {
  const style = getComputedStyle(element)
  const read = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback

  return {
    series: DEFAULT_PALETTE.series.map((fallback, index) => read(`--plot-series-${index}`, fallback)),
    grid: read("--v2-border-border-muted", DEFAULT_PALETTE.grid),
    axis: read("--v2-border-border-strong", DEFAULT_PALETTE.axis),
    tick: read("--v2-text-text-faint", DEFAULT_PALETTE.tick),
    background: read("--v2-background-bg-layer-02", DEFAULT_PALETTE.background),
    // PMT ISSUE [261225]: the tick font is whatever code font the host resolved; never a literal family fallback.
    font: read("--font-family-mono", style.fontFamily),
  }
}
