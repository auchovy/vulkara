import { describe, expect, test } from "bun:test"
import {
  createTimelineGapState,
  DISPOSED_GAP_EVENT,
  GAP_EDGE_EVENT,
  transitionTimelineGap,
  type GapTarget,
  type TimelineGapEffect,
  type TimelineGapEvent,
  type TimelineGapState,
} from "./gap-machine"

const sessionA: GapTarget = { sessionKey: "dir:ses_a", sessionID: "ses_a" }

const sessionB: GapTarget = { sessionKey: "dir:ses_b", sessionID: "ses_b" }

// Built the way the driver's sync effect builds it.
const sync = (input: { target?: GapTarget; gap?: boolean } = {}) =>
  ({
    type: "sync",
    target: input.target ?? sessionA,
    gap: input.gap ?? true,
  }) satisfies TimelineGapEvent

function replay(events: TimelineGapEvent[], from = createTimelineGapState()) {
  return events.reduce<{ state: TimelineGapState; effects: TimelineGapEffect[] }>(
    (acc, event) => {
      const next = transitionTimelineGap(acc.state, event)

      return { state: next.state, effects: [...acc.effects, ...next.effects] }
    },
    { state: from, effects: [] },
  )
}

const loading = () => transitionTimelineGap(replay([sync()]).state, GAP_EDGE_EVENT)

function expectIgnored(state: TimelineGapState, event: TimelineGapEvent) {
  const next = transitionTimelineGap(state, event)

  expect(next.state).toBe(state)
  expect(next.effects).toEqual([])
}

describe("gap machine", () => {
  test("a hole arms an idle fill and scrolling to its edge starts one page", () => {
    const idle = replay([sync()]).state
    expect(idle).toEqual({ status: "idle", target: sessionA, attempt: 1 })

    const load = transitionTimelineGap(idle, GAP_EDGE_EVENT)
    expect(load.state).toEqual({ status: "loading", target: sessionA, attempt: 2 })
    expect(load.effects).toEqual([{ type: "load.start", sessionID: "ses_a", attempt: 2 }])
  })

  test("a page that leaves the hole open arms the next scroll, and one that closes it goes inactive", () => {
    const first = loading()
    const open = transitionTimelineGap(first.state, { type: "page.loaded", attempt: 2, gap: true })

    expect(open.state).toEqual({ status: "idle", target: sessionA, attempt: 3 })
    expect(open.effects).toEqual([])

    // Another page only starts from the next scroll event, never from the load that just settled.
    const second = transitionTimelineGap(open.state, GAP_EDGE_EVENT)
    expect(second.state).toEqual({ status: "loading", target: sessionA, attempt: 4 })

    const closed = transitionTimelineGap(second.state, { type: "page.loaded", attempt: 4, gap: false })
    expect(closed.state).toEqual({ status: "inactive", attempt: 5 })
    expect(closed.effects).toEqual([])
    expectIgnored(closed.state, GAP_EDGE_EVENT)
  })

  test("a failed page waits for the reader to scroll again and a timed-out one aborts first", () => {
    const first = loading()
    const failed = transitionTimelineGap(first.state, { type: "page.failed", attempt: 2 })

    expect(failed.state).toEqual({ status: "idle", target: sessionA, attempt: 3 })
    expect(failed.effects).toEqual([])

    const retried = transitionTimelineGap(failed.state, GAP_EDGE_EVENT)
    expect(retried.state.status).toBe("loading")

    const timedOut = transitionTimelineGap(retried.state, { type: "page.timed-out", attempt: 4 })
    expect(timedOut.state).toEqual({ status: "idle", target: sessionA, attempt: 5 })
    expect(timedOut.effects).toEqual([{ type: "load.abort" }])
  })

  test("a result from an earlier attempt is ignored", () => {
    const first = loading()
    const retried = transitionTimelineGap(
      transitionTimelineGap(first.state, { type: "page.failed", attempt: 2 }).state,
      GAP_EDGE_EVENT,
    )

    expectIgnored(retried.state, { type: "page.loaded", attempt: 2, gap: false })
    expectIgnored(retried.state, { type: "page.failed", attempt: 2 })
  })

  test("a live hole does not restart a running page or an idle one", () => {
    const idle = replay([sync()]).state
    expectIgnored(idle, sync())

    const running = loading().state
    expectIgnored(running, sync())
    expectIgnored(running, GAP_EDGE_EVENT)
  })

  test("a hole that closes while a page is in flight aborts it", () => {
    const running = loading().state
    const closed = transitionTimelineGap(running, sync({ gap: false }))

    expect(closed.state).toEqual({ status: "inactive", attempt: 3 })
    expect(closed.effects).toEqual([{ type: "load.abort" }])
    expectIgnored(closed.state, { type: "page.loaded", attempt: 2, gap: true })
  })

  test("a session switch aborts the previous page and ignores its result", () => {
    const running = loading().state
    const switched = transitionTimelineGap(running, sync({ target: sessionB }))

    expect(switched.state).toEqual({ status: "idle", target: sessionB, attempt: 3 })
    expect(switched.effects).toEqual([{ type: "load.abort" }])
    expectIgnored(switched.state, { type: "page.loaded", attempt: 2, gap: false })
  })

  test("leaving the session or disposing releases the page", () => {
    const running = loading().state
    const left = transitionTimelineGap(running, { type: "sync", target: undefined, gap: false })
    expect(left.state).toEqual({ status: "inactive", attempt: 3 })
    expect(left.effects).toEqual([{ type: "load.abort" }])

    const disposed = transitionTimelineGap(running, DISPOSED_GAP_EVENT)
    expect(disposed.state).toEqual({ status: "inactive", attempt: 3 })
    expect(disposed.effects).toEqual([{ type: "load.abort" }])
    expectIgnored(disposed.state, DISPOSED_GAP_EVENT)
  })

  test("a session without a hole never pages", () => {
    const entered = transitionTimelineGap(createTimelineGapState(), sync({ gap: false }))

    expect(entered.state).toEqual({ status: "inactive", attempt: 0 })
    expect(entered.effects).toEqual([])
    expectIgnored(entered.state, GAP_EDGE_EVENT)
  })
})
