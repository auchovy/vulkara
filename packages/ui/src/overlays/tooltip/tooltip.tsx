import { Content, Portal, Root, Trigger } from "@kobalte/core/tooltip"
import { createEffect, createRenderEffect, onCleanup, Show, splitProps, untrack, type JSX } from "solid-js"
import type { ComponentProps } from "solid-js"
import { createStore } from "solid-js/store"
import "./tooltip.css"

export interface TooltipProps extends ComponentProps<typeof Root> {
  value: JSX.Element
  appearance?: "standard" | "compact" | "large"
  class?: string
  contentClass?: string
  contentStyle?: JSX.CSSProperties
  inactive?: boolean
  forceOpen?: boolean
  triggerTabIndex?: number
}

type TriggerHandlers = {
  ref?: (element: HTMLElement) => void
  onPointerEnter?: (event: PointerEvent) => void
  onPointerLeave?: (event: PointerEvent) => void
  onPointerDown?: (event: PointerEvent) => void
  onClick?: (event: MouseEvent) => void
  onFocus?: (event: FocusEvent) => void
  onBlur?: (event: FocusEvent) => void
  "aria-describedby"?: string
  "data-expanded"?: string
  "data-closed"?: string
}

export function Tooltip(props: TooltipProps) {
  let ref: HTMLDivElement | undefined
  let handlers: TriggerHandlers | undefined

  const [state, setState] = createStore({
    open: false,
    block: false,
    expand: false,
    // Kobalte's tooltip costs dozens of computations and listeners per trigger, and most triggers (an action on every
    // timeline row, a copy button on every code block) are never hovered. It mounts on the first interaction that
    // could open it, or as soon as a caller controls it with forceOpen.
    mounted: false,
  })

  const [local, others] = splitProps(props, [
    "children",
    "appearance",
    "class",
    "contentClass",
    "contentStyle",
    "inactive",
    "forceOpen",
    "triggerTabIndex",
    "ignoreSafeArea",
    "value",
  ])

  const close = () => setState("open", false)
  const controlled = () => local.forceOpen !== undefined

  const inside = () => {
    const active = document.activeElement

    if (!ref || !active) return false

    return ref.contains(active)
  }

  const drop = (expand = state.expand) => {
    if (expand || !state.block) return

    if (ref?.matches(":hover")) return

    if (inside()) return
    setState("block", false)
  }

  const sync = () => {
    // Expanded panels still need tooltips; only an open popup suppresses its trigger's tooltip.
    const expand = !!ref?.querySelector(
      '[aria-haspopup]:not([aria-haspopup="false"]):is([aria-expanded="true"], [data-expanded])',
    )

    setState("expand", expand)

    if (expand) {
      setState("block", true)
      close()

      return
    }

    drop(expand)
  }

  const leave = () => {
    // Kobalte's own pointerleave handler runs after this one and only starts the
    // skip-delay window for neighbouring tooltips if it still sees this one open.
    queueMicrotask(() => {
      if (!inside()) close()
      drop()
    })
  }

  const mount = (event: PointerEvent | FocusEvent) => {
    if (!state.mounted) setState("mounted", true)

    // Kobalte attached its listeners while this event was being dispatched, too late to receive it.
    if (event instanceof PointerEvent) handlers?.onPointerEnter?.(event)
    else handlers?.onFocus?.(event)
  }

  // A controlled tooltip mounts from the first render. Deriving this instead of writing `mounted` in a computed
  // keeps the store untouched during the render pass, where a write can re-enter the tree still mounting.
  const mounted = () => controlled() || state.mounted

  createEffect(() => {
    if (!ref || !mounted()) return
    untrack(sync)
    const obs = new MutationObserver(sync)
    obs.observe(ref, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["aria-expanded", "data-expanded", "aria-haspopup"],
    })
    onCleanup(() => obs.disconnect())
  })

  let justClickedTrigger = false

  // Kobalte's trigger takes over the element rendered below instead of rendering one, so mounting the tooltip leaves
  // the trigger and its children in place, with their focus and hover.
  const adopt = (triggerProps: TriggerHandlers) => {
    handlers = triggerProps
    // A caller can drop `forceOpen`, which unmounts Kobalte again; the element must not forward to that dead trigger.
    onCleanup(() => {
      handlers = undefined
    })

    if (!ref) return null
    // Hand the anchor element back to Kobalte for positioning. Spreading its whole props proxy here walked every
    // mergeProps source and rebuilt getters during render; on a retried transition that recursion overflowed the stack.
    triggerProps.ref?.(ref)

    // Copy the three attributes Kobalte's own trigger would own. Reading them by name tracks their getters without
    // enumerating the proxy, so an open tooltip still links itself to its trigger and marks the expanded state.
    createRenderEffect(() => {
      if (!ref) return
      syncAttribute(ref, "aria-describedby", triggerProps["aria-describedby"])
      syncAttribute(ref, "data-expanded", triggerProps["data-expanded"])
      syncAttribute(ref, "data-closed", triggerProps["data-closed"])
    })

    return null
  }

  return (
    <Show when={!local.inactive} fallback={local.children}>
      <div
        ref={(el) => {
          ref = el
          // Kobalte's trigger sets this on the element it renders; it sets it again here once it mounts.
          el.setAttribute("type", "button")
        }}
        data-closed=""
        tabIndex={local.triggerTabIndex}
        data-component="tooltip-v2-trigger"
        class={local.class}
        onPointerEnter={mount}
        onFocus={mount}
        onPointerLeave={(event) => handlers?.onPointerLeave?.(event)}
        onPointerDown={(event) => handlers?.onPointerDown?.(event)}
        onClick={(event) => handlers?.onClick?.(event)}
        onBlur={(event) => handlers?.onBlur?.(event)}
        onFocusOut={() => requestAnimationFrame(() => drop())}
      >
        {local.children}
      </div>
      <Show when={mounted()}>
        <Root
          gutter={4}
          openDelay={400}
          skipDelayDuration={300}
          {...others}
          closeDelay={0}
          ignoreSafeArea={local.ignoreSafeArea ?? true}
          open={controlled() ? local.forceOpen : state.open}
          onOpenChange={(open) => {
            if (controlled()) return

            if (state.block && open) return

            if (justClickedTrigger) {
              justClickedTrigger = false

              return
            }

            setState("open", open)
          }}
        >
          {/* Kobalte calls leave inside its own pointerleave listener. As a separate listener, its microtask would
              close the tooltip before Kobalte's listener ran, which then skipped the skip-delay window. */}
          <Trigger as={adopt} onPointerLeave={leave} />
          <Portal>
            <Content
              ref={(el) => {
                const theme = ref?.closest("[data-theme]")?.getAttribute("data-theme")

                if (theme) el.setAttribute("data-theme", theme)
              }}
              data-component="tooltip-v2"
              data-appearance={local.appearance ?? "compact"}
              data-placement={props.placement}
              data-force-open={local.forceOpen}
              class={local.contentClass}
              style={local.contentStyle}
              onPointerDownOutside={(e) => {
                if (ref === e.target || (e.target instanceof Node && ref?.contains(e.target))) {
                  justClickedTrigger = true
                }

                e.preventDefault()
              }}
            >
              {local.value}
            </Content>
          </Portal>
        </Root>
      </Show>
    </Show>
  )
}

function syncAttribute(element: HTMLElement, name: string, value: string | undefined) {
  if (value === undefined) element.removeAttribute(name)
  else element.setAttribute(name, value)
}
