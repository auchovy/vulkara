import { Popover as Kobalte } from "@kobalte/core/popover"
import { ComponentProps, ParentProps, splitProps } from "solid-js"

/**
 * The one floating surface in the client. Every card that hangs off a trigger is this component, so a card added
 * later cannot drift into a second look: the translucent material, the 12px radius, the hairline and the floating
 * elevation all come from `popover.css` under `data-component="popover-content"`. Callers own the width and the
 * padding; the surface stays here.
 */
export function PopoverCard(
  props: ParentProps<ComponentProps<typeof Kobalte.Content>> & { ref?: (el: HTMLElement | undefined) => void },
) {
  const [local, rest] = splitProps(props, ["ref"])

  return <Kobalte.Content ref={local.ref} {...rest} data-component="popover-content" />
}
