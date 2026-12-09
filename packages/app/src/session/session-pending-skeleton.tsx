import { createSignal, onCleanup } from "solid-js"
import "./session-pending.css"

// Design 17: a resolution faster than this shows the session directly, without flashing the skeleton.
export const PENDING_SKELETON_DELAY_MS = 400

/**
 * The timeline's shape while the session resolves.
 *
 * Shared with the route's Suspense fallback: the router rebuilds its subtree on every session switch, and the
 * first switch to a session whose chunk is still loading has to wait somewhere. Showing the same skeleton there
 * means the wait reads as loading instead of an empty panel.
 */
export function SessionPendingSkeleton() {
  const [revealed, setRevealed] = createSignal(false)
  const timer = setTimeout(() => setRevealed(true), PENDING_SKELETON_DELAY_MS)
  onCleanup(() => clearTimeout(timer))

  return (
    <div
      aria-hidden="true"
      data-component="session-pending-skeleton"
      data-visible={revealed() || undefined}
      class="mx-auto w-full min-w-0 px-4 pb-5 pt-3 md:max-w-session md:px-6"
    >
      <div class="flex flex-col gap-3">
        <span class="h-16 w-full rounded-[8px] bg-v2-background-bg-layer-02" />
        <span class="h-3 w-full rounded-[4px] bg-v2-background-bg-layer-02" />
        <span class="h-3 w-11/12 rounded-[4px] bg-v2-background-bg-layer-02" />
        <span class="h-3 w-2/3 rounded-[4px] bg-v2-background-bg-layer-02" />
      </div>
    </div>
  )
}
