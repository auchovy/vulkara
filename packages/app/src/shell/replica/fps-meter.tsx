import { createSignal, onCleanup, onMount } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"

// Frame-rate readout with no recorder behind it: one animation frame loop counts frames per second.
// It never reads the DOM, so it stays cheap on a long transcript.
const GOOD = 55
const FAIR = 40
const WINDOW_MS = 1000

export function FpsMeter() {
  const language = useLanguage()
  const [fps, setFps] = createSignal(0)

  onMount(() => {
    let frames = 0
    let since = performance.now()
    let frame = requestAnimationFrame(function step(now) {
      frames++
      const elapsed = now - since

      if (elapsed >= WINDOW_MS) {
        setFps(Math.round((frames * 1000) / elapsed))
        frames = 0
        since = now
      }

      frame = requestAnimationFrame(step)
    })

    onCleanup(() => cancelAnimationFrame(frame))
  })

  const tone = () =>
    fps() >= GOOD
      ? "var(--v2-state-fg-success)"
      : fps() >= FAIR
        ? "var(--v2-state-fg-warning)"
        : "var(--v2-state-fg-danger)"

  return (
    <div
      data-ui="fps-meter"
      class="flex h-7 shrink-0 items-center gap-1.5 px-2.5 text-[12px] leading-4 text-[var(--color-text-secondary)]"
    >
      <span class="size-1.5 shrink-0 rounded-full" style={{ "background-color": tone() }} aria-hidden="true" />
      <span class="shrink-0 tabular-nums">{fps()}</span>
      <span class="shrink-0 text-[var(--color-text-tertiary)]">{language.t("perf.monitor.fps")}</span>
    </div>
  )
}
