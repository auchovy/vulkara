/**
 * A restore joins the remembered anchor page to the newest window and leaves the rows between them unloaded.
 * That hole has no box in the transcript, so scrolling past the anchor page jumps straight into the newest
 * window: the rows the reader remembers never render and nothing can page them back in. This machine owns
 * paging that hole in as the reader scrolls toward the newest content, so the transcript stays continuous.
 *
 * It is separate from `history-machine` on purpose. That machine treats "exhausted" as one terminal phase,
 * because older content only ever has one end. A hole has two edges and its own progress, and folding it into
 * the older-page lifecycle would make each direction's terminal state block the other.
 */
export type GapTarget = {
  readonly sessionKey: string
  readonly sessionID: string
}

// `inactive`: no hole. `idle`: a hole the reader may page in. `loading`: one page of it is in flight.
export type TimelineGapState =
  | { readonly status: "inactive"; readonly attempt: number }
  | { readonly status: "idle"; readonly target: GapTarget; readonly attempt: number }
  | { readonly status: "loading"; readonly target: GapTarget; readonly attempt: number }

export type TimelineGapEvent =
  | {
      readonly type: "sync"
      readonly target: GapTarget | undefined
      /** The store still holds a hole between the anchor page and the newest window. */
      readonly gap: boolean
    }
  /** The reader scrolled near the hole's newest edge. */
  | { readonly type: "edge.reached" }
  | { readonly type: "page.loaded"; readonly attempt: number; readonly gap: boolean }
  | { readonly type: "page.failed"; readonly attempt: number }
  | { readonly type: "page.timed-out"; readonly attempt: number }
  | { readonly type: "disposed" }

export type TimelineGapEffect =
  | { readonly type: "load.start"; readonly sessionID: string; readonly attempt: number }
  | { readonly type: "load.abort" }

export type TimelineGapTransition = {
  readonly state: TimelineGapState
  readonly effects: readonly TimelineGapEffect[]
}

export const GAP_EDGE_EVENT: TimelineGapEvent = Object.freeze({ type: "edge.reached" })

export const DISPOSED_GAP_EVENT: TimelineGapEvent = Object.freeze({ type: "disposed" })

const NO_EFFECTS: readonly TimelineGapEffect[] = Object.freeze([])

const LOAD_ABORT: readonly TimelineGapEffect[] = Object.freeze([{ type: "load.abort" }])

export function createTimelineGapState(): TimelineGapState {
  return { status: "inactive", attempt: 0 }
}

export function transitionTimelineGap(
  state: TimelineGapState,
  event: TimelineGapEvent,
): TimelineGapTransition {
  if (event.type === "disposed") return deactivate(state)

  if (event.type === "sync") return synced(state, event)

  if (state.status === "inactive") return unchanged(state)

  // Only an idle hole pages. A load in flight is serialized by the store, and a second request would double it.
  if (event.type === "edge.reached") {
    if (state.status !== "idle") return unchanged(state)

    const attempt = state.attempt + 1

    return changed({ status: "loading", target: state.target, attempt }, [
      { type: "load.start", sessionID: state.target.sessionID, attempt },
    ])
  }

  if (state.status !== "loading" || state.attempt !== event.attempt) return unchanged(state)

  const attempt = state.attempt + 1

  // The page either moved the hole's edge (another page may follow on the next scroll) or closed it.
  if (event.type === "page.loaded")
    return event.gap
      ? changed({ status: "idle", target: state.target, attempt })
      : changed({ status: "inactive", attempt })

  // A failure parks the fill until the reader scrolls again. Nothing pushes the view here, so returning to
  // `idle` cannot retry by itself; a timed-out page aborts its request on the way out.
  return changed(
    { status: "idle", target: state.target, attempt },
    event.type === "page.timed-out" ? LOAD_ABORT : NO_EFFECTS,
  )
}

function synced(
  state: TimelineGapState,
  event: Extract<TimelineGapEvent, { type: "sync" }>,
): TimelineGapTransition {
  if (!event.target) return state.status === "inactive" ? unchanged(state) : deactivate(state)

  if (!event.gap)
    return state.status === "inactive"
      ? unchanged(state)
      : changed({ status: "inactive", attempt: state.attempt + 1 }, state.status === "loading" ? LOAD_ABORT : NO_EFFECTS)

  if (state.status === "inactive" || !sameTarget(state.target, event.target))
    return changed(
      { status: "idle", target: event.target, attempt: state.attempt + 1 },
      state.status === "loading" ? LOAD_ABORT : NO_EFFECTS,
    )

  return unchanged(state)
}

function deactivate(state: TimelineGapState): TimelineGapTransition {
  if (state.status === "inactive") return unchanged(state)

  return changed(
    { status: "inactive", attempt: state.attempt + 1 },
    state.status === "loading" ? LOAD_ABORT : NO_EFFECTS,
  )
}

function sameTarget(left: GapTarget, right: GapTarget) {
  return left.sessionKey === right.sessionKey && left.sessionID === right.sessionID
}

function changed(
  state: TimelineGapState,
  effects: readonly TimelineGapEffect[] = NO_EFFECTS,
): TimelineGapTransition {
  return { state, effects }
}

function unchanged(state: TimelineGapState): TimelineGapTransition {
  return { state, effects: NO_EFFECTS }
}
