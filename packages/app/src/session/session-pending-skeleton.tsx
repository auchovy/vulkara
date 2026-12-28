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
      // PMT ISSUE [261228]: 加载骨架要铺满回答窗口的一半高度，避免只在顶部显示一小条
      class="mx-auto h-1/2 w-full min-w-0 px-4 pb-5 pt-3 md:max-w-session md:px-6"
    >
      {/* PMT ISSUE [261228]: 撑满半个回答窗口的高度，让骨架块随容器拉伸 */}
      <div class="flex h-full flex-col gap-3">
        {/* PMT ISSUE [261228]: 主块随半窗高度伸展，铺满骨架区域 */}
        <span class="min-h-16 w-full flex-1 rounded-[8px] bg-v2-background-bg-layer-04" />
        {/* PMT ISSUE [261228]: 原 layer-02 与回答面板同色导致看不清，改用 layer-04 提高对比度 */}
        <span class="h-3 w-full rounded-[4px] bg-v2-background-bg-layer-04" />
        {/* PMT ISSUE [261228]: 同上，提高骨架块与回答面板的对比度 */}
        <span class="h-3 w-11/12 rounded-[4px] bg-v2-background-bg-layer-04" />
        {/* PMT ISSUE [261228]: 同上，提高骨架块与回答面板的对比度 */}
        <span class="h-3 w-2/3 rounded-[4px] bg-v2-background-bg-layer-04" />
      </div>
    </div>
  )
}
