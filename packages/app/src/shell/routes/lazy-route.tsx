import { createResource, createRoot, Show, untrack, type Component, type Resource } from "solid-js"

type LazyRoute<P extends object> = Component<P> & { preload: () => Promise<void> }

/**
 * A code-split route whose resolution survives the router rebuilding it.
 *
 * `lazy()` from solid-js keeps the resolved module in a closure that an `onCleanup` clears as soon as the
 * mounted instance is disposed. solid-router keys its outlet by the matched path, so every session switch
 * rebuilds the routed subtree: each switch lost the resolved component, created a fresh resource, and left the
 * route's Suspense boundary showing an empty panel for a frame. Resolving module-level instead makes the second
 * and every later switch render synchronously, and only the first load reaches the fallback.
 *
 * The resource lives in a root of its own so disposing the route cannot cancel it mid-flight. `Show` reads it
 * as a child expression rather than as a value the component returns, because a component's return value is
 * read once: returning the resource's value would leave the fallback on screen after the module resolved.
 */
export function lazyRoute<P extends object>(load: () => Promise<Component<P>>): LazyRoute<P> {
  let loading: Promise<Component<P>> | undefined
  let resource: Resource<Component<P>> | undefined

  const loadOnce = () => (loading ??= load())
  const getResource = () => (resource ??= createRoot(() => createResource(loadOnce)[0]))

  const Route = ((props: P) => (
    <Show when={getResource()()}>{(resolved) => untrack(() => resolved()(props))}</Show>
  )) as LazyRoute<P>

  Route.preload = () => loadOnce().then(() => undefined)

  return Route
}
