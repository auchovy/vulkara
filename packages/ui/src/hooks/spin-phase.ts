import { onCleanup } from "solid-js"

// PMT ISSUE: spin loops keep running while the window is unfocused; only offscreen clipping pauses them.

// ResizeObserver delivers after style and layout but before paint, so a spinner that mounts or leaves `display: none`
// (which restarts its CSS animation) paints its first frame already in phase.
const resize =
  typeof ResizeObserver === "undefined"
    ? undefined
    : new ResizeObserver((entries) => resyncSpinPhases(entries.map((entry) => entry.target)))

// Spinners scrolled or clipped out of view, or sized to nothing get `data-offscreen`, which their CSS uses to pause.
// Coming back, they resume and re-pin to the shared phase. Unrendered targets (`display: none`, a parked
// `content-visibility: hidden` layer) are left alone instead: writing an attribute inside a display lock queues a
// style invalidation Chromium replays on the whole layer (~600 elements, ~30 ms) the first time it is shown.
// `visibility: hidden` and `opacity: 0` still count as visible.
const listeners = new WeakMap<Element, Set<(visible: boolean) => void>>()

/** Calls `listener` whenever a spin target enters or leaves view, including while it sits inside a hidden layer. */
export function onSpinVisibility(el: Element, listener: (visible: boolean) => void) {
  const set = listeners.get(el) ?? new Set()

  set.add(listener)
  listeners.set(el, set)

  return () => {
    set.delete(listener)

    if (set.size === 0) listeners.delete(el)
  }
}

const visibility =
  typeof IntersectionObserver === "undefined"
    ? undefined
    : new IntersectionObserver((entries) => {
        const targets = entries
          .filter((entry) => entry.isIntersecting || entry.target.checkVisibility())
          .map((entry) => {
            entry.target.toggleAttribute("data-offscreen", !entry.isIntersecting)

            return entry.target
          })

        // Attribute writes invalidate style; applying every toggle first lets the pins below share one style flush.
        resyncSpinPhases(targets)
        entries.forEach((entry) =>
          listeners.get(entry.target)?.forEach((listener) => listener(entry.isIntersecting)),
        )
      })

/** Use as a `ref` on a looping indicator so every instance on screen shares one phase and pauses while hidden. */
export function syncSpinPhase(el: Element) {
  resize?.observe(el)
  visibility?.observe(el)
  // Turning reduced motion back off restarts the animation without resizing anything.
  el.addEventListener("animationstart", () => resyncSpinPhase(el))
  onCleanup(() => {
    resize?.unobserve(el)
    visibility?.unobserve(el)
  })
}

// Setting the start time of a paused CSS animation resumes it and makes it ignore `animation-play-state` from then on,
// so a paused spinner is left alone until it is visible. `getAnimations` flushes style, so a spinner that has just
// lost `data-offscreen` is running again by the time it is pinned.
/** Re-pins visible loops after a spinner mounts, returns from `data-offscreen`, or switches state and resumes loops. */
export function resyncSpinPhase(el: Element) {
  if (el.hasAttribute("data-offscreen")) return

  pinSpinPhase(el)
}

function resyncSpinPhases(elements: readonly Element[]) {
  pinSpinPhases(elements.filter((el) => !el.hasAttribute("data-offscreen")))
}

// Starting every infinite loop at the document timeline's origin puts all instances of one animation in phase.
// Reads all targets before writing any start time so `getAnimations` flushes their style together.
export function pinSpinPhase(el: SpinPhaseTarget) {
  pinSpinPhases([el])
}

function pinSpinPhases(elements: readonly SpinPhaseTarget[]) {
  const animations = elements.flatMap((el) =>
    el
      .getAnimations({ subtree: true })
      .filter(
        (animation) =>
          animation.playState !== "paused" &&
          animation.effect?.getTiming().iterations === Infinity &&
          animation.startTime !== 0,
      ),
  )

  animations.forEach((animation) => {
    animation.startTime = 0
  })
}

type SpinPhaseTarget = {
  getAnimations(options: GetAnimationsOptions): {
    startTime: CSSNumberish | null
    playState: AnimationPlayState
    effect: { getTiming(): EffectTiming } | null
  }[]
}
