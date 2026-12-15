/**
 * Plumbing shared by the sidebar's row-to-row visual cues. Every cue paints into a fixed layer over the sidebar, so
 * they share the row selector and the stacking rules instead of carrying a copy each.
 */

/** Fixed, non-interactive layer over the sidebar. Callers own the position, size and content. */
export function mountOverlay(element: HTMLElement | SVGElement, zIndex: number) {
  Object.assign(element.style, { position: "fixed", pointerEvents: "none", zIndex: String(zIndex) })
  document.body.appendChild(element)
}

let frame = 0

const followers = new Set<() => void>()

function pump() {
  for (const follow of followers) follow()

  frame = followers.size > 0 ? requestAnimationFrame(pump) : 0
}

/**
 * Overlays keep viewport coordinates from the moment they mount. A row that moves afterwards — a new row inserted
 * above it, the list reordering — would leave the cue behind, so callers register an update that re-reads the row
 * while the cue is alive. Returns the unregister function to call when the cue finishes.
 */
export function followRow(update: () => void) {
  followers.add(update)

  if (frame === 0) frame = requestAnimationFrame(pump)

  return () => {
    followers.delete(update)

    if (followers.size === 0 && frame !== 0) {
      cancelAnimationFrame(frame)
      frame = 0
    }
  }
}

export function replicaRow(server: string, sessionID: string) {
  return document.querySelector<HTMLElement>(
    `[data-slot="replica-row"][data-session-server="${CSS.escape(server)}"][data-session-id="${CSS.escape(sessionID)}"]`,
  )
}
