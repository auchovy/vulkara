import { createEffect, createMemo, createSignal, For, on, Suspense } from "solid-js"
import { SessionPanelFrame } from "@/session/session-frame"
import { SessionPendingSkeleton } from "@/session/session-pending-skeleton"
import type { ServerConnection } from "@/runtime/server/registry"
import { SessionLayerRoute } from "@/shell/routes/preload"
import { useCurrentRoute } from "@/shell/state/layout"
import { useTabs } from "@/shell/tabs/tabs"

/**
 * Session screens live here, in the shell, instead of inside the router's outlet.
 *
 * solid-router keys its outlet by the matched path, so switching between two conversations rebuilt the route:
 * the transcript was taken out of the document and a new one inserted, which made Chromium restyle the whole
 * subtree — 1–2 s on a long session, and the reason a switch felt slower the longer the conversation was. A
 * layer here survives the route. Switching hides the outgoing layer with `content-visibility: hidden` and shows
 * the incoming one; Chromium skips style and layout of hidden content but keeps both, so a layer that has been
 * on screen before comes back in about a frame.
 *
 * The trade is memory: a layer keeps its session's DOM and its store subscriptions. Retention is bounded to the
 * routed session and the two most recent ones, and a tab the user closes drops its layer at once.
 */
const RETAINED_LAYERS = 3

type Layer = {
  id: string
  server: ServerConnection.Key
  sessionID: string
}

const layerID = (server: ServerConnection.Key, sessionID: string) => `${server}:${sessionID}`

export function SessionStage() {
  const route = useCurrentRoute()
  const tabs = useTabs()
  const [layers, setLayers] = createSignal<readonly Layer[]>([])
  // Layers keep their identity while they are retained: `For` keys on the item, and a new object per activation
  // would mount a new session on every switch. `recent` orders them for retention; the array itself is never
  // reordered, because reordering makes `For` move the nodes, and moving a transcript in the document is the
  // restyle this file exists to avoid.
  const byID = new Map<string, Layer>()
  const recent = new Map<string, number>()
  let tick = 0

  const activeID = createMemo(() => {
    const current = route()

    return current.type === "session" ? layerID(current.server, current.sessionId) : undefined
  })

  // Drop the least recently shown layers, keeping this one and the array's order intact.
  const retain = (previous: readonly Layer[], incoming: Layer) => {
    const keep = previous
      .filter((item) => item.id !== incoming.id)
      .sort((a, b) => (recent.get(b.id) ?? 0) - (recent.get(a.id) ?? 0))
      .slice(0, RETAINED_LAYERS - 1)

    const kept = new Set(keep)

    for (const layer of previous) {
      if (kept.has(layer) || layer.id === incoming.id) continue

      byID.delete(layer.id)
      recent.delete(layer.id)
    }

    return [...previous.filter((layer) => kept.has(layer)), incoming]
  }

  createEffect(() => {
    const current = route()

    if (current.type !== "session") return

    const id = layerID(current.server, current.sessionId)
    const existing = byID.get(id)
    const layer = existing ?? { id, server: current.server, sessionID: current.sessionId }

    recent.set(id, ++tick)

    if (existing) return

    byID.set(id, layer)
    setLayers((previous) => (previous.length < RETAINED_LAYERS ? [...previous, layer] : retain(previous, layer)))
  })

  // Closing the tab disposes its layer now rather than when two other sessions push it out: a closed conversation
  // should hold neither DOM nor subscriptions. The routed layer always stays, so the stage never blanks itself
  // while the route it belongs to is still on screen.
  const openLayers = createMemo(() => {
    const open = new Set([activeID()])

    for (const tab of tabs.store) {
      if (tab.type !== "session") continue

      open.add(layerID(tab.server, tab.sessionId))

      if (tab.routeSessionId) open.add(layerID(tab.server, tab.routeSessionId))
    }

    return open
  })

  createEffect(() => {
    const open = openLayers()

    setLayers((previous) => {
      const kept = previous.filter((layer) => open.has(layer.id))

      if (kept.length === previous.length) return previous

      for (const layer of previous) {
        if (open.has(layer.id)) continue

        byID.delete(layer.id)
        recent.delete(layer.id)
      }

      return kept
    })
  })

  return (
    /* One layer is painted at a time: parked ones are skipped by style, layout, hit testing and the accessibility
       tree, all from `content-visibility: hidden`. Do not also set `inert`, `aria-hidden` or a toggled
       `pointer-events` here. Each of those toggles is a document-wide style invalidation — the attribute selectors
       behind the first two cannot be narrowed, and a `pointer-events` change discards the hit-test cache — and
       Chromium then restyles every node in the document: 750–1000 ms per switch on a long session, which is
       exactly the cost parking the layer exists to avoid. `content-visibility` alone also makes the layer take no
       pointer events, so the static `pointer-events-auto` below only re-enables input for the painted layer while
       the stage keeps the parked ones out of the page's hit testing. */
    <div data-slot="session-stage" class="pointer-events-none absolute inset-0 flex min-h-0 min-w-0 flex-col">
      <For each={layers()}>
        {(layer) => {
          const active = () => activeID() === layer.id
          let element: HTMLDivElement | undefined

          // A selection left inside a parked layer is still a selection to Chromium. When focus moves on, clearing
          // it dirties the parked display-locked subtree and forces a restyle of the whole former layer: 485 nodes
          // and ~25 ms on every new session. The composer restores its caret from the draft when the layer returns,
          // so dropping the selection as the layer parks loses nothing that is on screen.
          createEffect(
            on(active, (shown) => {
              if (shown || !element) return
              const selection = window.getSelection()

              if (!selection?.rangeCount) return
              const inside = (node: Node | null) => {
                const target = node instanceof Element ? node : node?.parentElement

                return !!target && element!.contains(target)
              }

              if (inside(selection.anchorNode) || inside(selection.focusNode)) selection.removeAllRanges()
            }),
          )

          return (
            <div
              data-session-layer={layer.id}
              ref={(node) => {
                element = node
              }}
              class="pointer-events-auto absolute inset-0 flex min-h-0 min-w-0 flex-col"
              style={{ "content-visibility": active() ? "visible" : "hidden" }}
            >
              <Suspense fallback={<SessionLayerSkeleton />}>
                <SessionLayerRoute server={layer.server} sessionID={layer.sessionID} active={active()} />
              </Suspense>
            </div>
          )
        }}
      </For>
      {/* Keeps every layer off `:last-child`. Adding or dropping a sibling otherwise flips the previous layer's
          `:last-child` state, and Blink answers the structural pseudo rules in accordion, list and markdown by
          invalidating that layer's whole subtree: ~485 elements and ~25 ms of style on every switch. */}
      <span hidden aria-hidden="true" />
    </div>
  )
}

// The first visit to a session still downloads its chunk; the skeleton fills the panel until it lands, the way the
// route's own Suspense did before the screen moved here.
function SessionLayerSkeleton() {
  return (
    <div class="flex min-h-0 flex-1 ps-0 pe-[var(--shell-inline-inset,8px)] pb-[var(--shell-bottom-inset,8px)] pt-[var(--shell-top-inset,8px)]">
      <SessionPanelFrame raised>
        <div data-scrollable class="min-h-0 flex-1 overflow-y-auto">
          <SessionPendingSkeleton />
        </div>
      </SessionPanelFrame>
    </div>
  )
}
