import { type ValidComponent } from "solid-js"
import { Dynamic } from "solid-js/web"
import "./text-shimmer.css"

// The sweep, its mask and both travelling layers are gone: a mask-backed layer cannot run on the compositor, so
// every frame of it repainted on the main thread, which on a long transcript cost more than the label was worth.
// The component keeps its name and data attributes because layout and tests key on them; it now renders the label.
export const TextShimmer = <T extends ValidComponent = "span">(props: {
  text: string
  class?: string
  as?: T
  active?: boolean
  /** Kept for callers that stagger characters; the staggered layers no longer exist. */
  offset?: number
}) => (
  <Dynamic
    component={props.as ?? "span"}
    data-component="text-shimmer"
    data-active={(props.active ?? true) ? "true" : "false"}
    class={props.class}
    aria-label={props.text}
  >
    <span data-slot="text-shimmer-char" aria-hidden="true">
      {props.text}
    </span>
  </Dynamic>
)
