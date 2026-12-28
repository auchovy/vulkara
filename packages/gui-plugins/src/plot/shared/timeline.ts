// PMT ISSUE [261228]: any parameter slider can animate through its range as a looping timeline; parameter names are
// chosen by the document, not fixed. The math stays pure so it can be tested without a DOM.
// PMT ISSUE [261228]: one full sweep of the parameter's range takes this long at 1x speed.
export const TIMELINE_PERIOD_SECONDS = 8

export const TIMELINE_SPEEDS = [0.5, 1, 2] as const

/**
 * Advances the timeline parameter by `elapsed` seconds at `speed` and wraps it around `[min, max]`, so playback
 * loops seamlessly. A `current` outside the range is folded back in before advancing.
 */
export function advanceTime(current: number, elapsed: number, min: number, max: number, speed: number): number {
  const span = max - min

  if (!(span > 0) || !Number.isFinite(span)) return min
  const step = (span / TIMELINE_PERIOD_SECONDS) * Math.max(0, elapsed) * speed
  const start = Number.isFinite(current) ? current : min
  const offset = ((start - min + step) % span + span) % span

  return min + offset
}
