import { createEffect, createRoot, untrack } from "solid-js"
import { createStore, unwrap } from "solid-js/store"
import { useLocation, useNavigate } from "@solidjs/router"
import { applyPath, backPath, forwardPath, type HistoryLocation } from "./history"

let shared: ReturnType<typeof createHistory> | undefined

/**
 * The window's back and forward stack. Both titlebars read it, so the replica controls move through the same
 * entries as the app menu commands instead of depending on the browser's own history.
 *
 * One store for the window, not one per caller: a second store sees the other's navigation as an ordinary visit
 * and pushes it, which leaves its own index at the end of the stack and its forward control disabled for good.
 */
export function createTitlebarHistory() {
  // Router primitives resolve through the owner's context, and createRoot() clears the owner, so both reads
  // belong to the caller's scope: inside the root they see no Route and throw.
  const navigate = useNavigate()
  const location = useLocation()

  // The root outlives the component that happened to mount first, so the stack keeps tracking the router.
  shared ??= createRoot(() => createHistory(navigate, location))

  return shared
}

function createHistory(navigate: ReturnType<typeof useNavigate>, location: ReturnType<typeof useLocation>) {
  const [history, setHistory] = createStore<{
    stack: HistoryLocation[]
    index: number
    action: "back" | "forward" | undefined
  }>({
    stack: [],
    index: 0,
    action: undefined,
  })

  const path = () => `${location.pathname}${location.search}${location.hash}`

  createEffect(() => {
    const current = { url: path(), state: location.state }

    untrack(() => {
      const next = applyPath(history, current)

      if (next === history) return
      setHistory(next)
    })
  })

  const back = () => {
    const next = backPath(history)

    if (!next) return
    setHistory(next.state)
    navigate(next.to.url, { state: unwrap(next.to.state) })
  }

  const forward = () => {
    const next = forwardPath(history)

    if (!next) return
    setHistory(next.state)
    navigate(next.to.url, { state: unwrap(next.to.state) })
  }

  return {
    path,
    back,
    forward,
    canBack: () => history.index > 0,
    canForward: () => history.index < history.stack.length - 1,
  }
}
