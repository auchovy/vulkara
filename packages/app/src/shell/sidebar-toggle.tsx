import { createEffect, onCleanup, Show } from "solid-js"
import { Icon } from "@vulkara/ui/icon"
import { IconButton } from "@vulkara/ui/icon-button"
import { Keybind } from "@vulkara/ui/keybind"
import { Tooltip } from "@vulkara/ui/tooltip"
import { useCommand } from "@/shell/commands/command"
import { useLanguage } from "@/runtime/i18n/language"
import { useSettings } from "@/settings/model"
import { sidebarUnread } from "@/shell/sidebar-peek"

// The toggle's dot for sidebar sessions with unread activity, shown while the sidebar is closed.
function UnreadBadge(props: { show: boolean; ring: "base" | "deep" }) {
  return (
    <Show when={props.show}>
      <span
        data-slot="sidebar-toggle-unread"
        aria-hidden="true"
        class="pointer-events-none absolute -top-0.5 -end-0.5 size-[7px] rounded-full bg-v2-background-bg-accent"
        classList={{
          "shadow-[0_0_0_1.5px_var(--v2-background-bg-base)]": props.ring === "base",
          "shadow-[0_0_0_1.5px_var(--v2-background-bg-deep)]": props.ring === "deep",
        }}
      />
    </Show>
  )
}

// The desktop window sets `trafficLightPosition: { x: 14, y: 14 }`, and the titlebar moves the buttons down to share the
// header's center line in vertical tabs. macOS 26 and later draw 14px buttons on a 23px pitch, so the zoom button ends
// 74px from the window edge. macOS 15 and earlier end at 68px.
const macTrafficLightsBaseWidth = 74

// Native buttons stay 14pt while their centers follow renderer zoom.
export function macVerticalTrafficLights(zoom: number) {
  const x = 27 * zoom - 7

  const y = 32 * zoom - 7

  return { x, y, width: x + macTrafficLightsBaseWidth - 14 }
}

/**
 * `handoff` makes this one of the two vertical-tabs toggles that read as one icon: "out" sits in the sidebar's header
 * and shows only while the sidebar rests open; "in" shows otherwise, travelling from the header's spot to the
 * collapsed one on the sidebar's spring as its glyph turns from the open one to the closed one.
 */
export function SidebarToggle(props: { handoff?: "out" | "in" }) {
  const command = useCommand()
  const language = useLanguage()
  const settings = useSettings()
  const keybind = () => command.keybindParts("sidebar.toggle")
  const side = props.handoff
  let full: SVGSVGElement | undefined
  let outline: HTMLSpanElement | undefined
  const unread = () => !settings.appearance.sidebarOpen() && sidebarUnread()

  const paints = {
    out: (button: HTMLElement, closed: number) => {
      travel.header = button
      button.style.opacity = closed === 0 ? "" : "0"
    },
    in: (button: HTMLElement, closed: number) => {
      travel.toggle = button
      const moving = closed > 0 && closed < 1
      travel.dx = moving ? travel.x * (1 - closed) : 0
      travel.dy = moving ? travel.y * (1 - closed) : 0
      button.style.opacity = closed === 0 ? "0" : ""
      button.style.transform = moving ? `translate3d(${travel.dx}px, ${travel.dy}px, 0)` : ""

      if (full) full.style.opacity = `${1 - closed}`

      if (outline) outline.style.opacity = `${closed}`
    },
  }

  const ref = side ? collapsedRef(paints[side]) : undefined

  return (
    <Tooltip
      class="shrink-0 [app-region:no-drag]"
      placement="bottom"
      // Held shut while the closed sidebar peeks on hover, where it would cover the peek.
      forceOpen={!settings.appearance.sidebarOpen() ? false : undefined}
      value={
        <>
          {language.t("command.sidebar.toggle")}
          <Show when={keybind().length > 0}>
            <Keybind keys={keybind()} variant="neutral" />
          </Show>
        </>
      }
    >
      <IconButton
        ref={ref}
        type="button"
        variant="ghost-muted"
        size="large"
        class="shrink-0 rounded-[var(--radius-control)]"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => settings.appearance.setSidebarOpen(!settings.appearance.sidebarOpen())}
        aria-label={language.t(unread() ? "command.sidebar.toggle.unread" : "command.sidebar.toggle")}
        aria-expanded={settings.appearance.sidebarOpen()}
        aria-controls="vertical-tabs-sidebar"
        icon={
          side === "in" ? (
            <span class="relative -top-px flex">
              <Icon ref={full} name="layout-left-full" />
              <span ref={outline} class="absolute inset-0 flex">
                <Icon name="layout-left" />
                <UnreadBadge show={unread()} ring="base" />
              </span>
            </span>
          ) : (
            <span class="relative -top-px flex">
              <Icon
                name={
                  side === "out" || (!side && settings.appearance.sidebarOpen()) ? "layout-left-full" : "layout-left"
                }
              />
              <UnreadBadge show={!side && unread()} ring="deep" />
            </span>
          )
        }
      />
    </Tooltip>
  )
}

// How far closed the left sidebar is, from 0 to 1, shared by the handoff toggles.
const collapsed = { closed: 0, slots: new Set<() => void>() }

// The two vertical-tabs toggles, how far the header one rests from the collapsed one (x, y), and the offset the
// collapsed one is drawn at now (dx, dy).
type Travel = { header?: HTMLElement; toggle?: HTMLElement; x: number; y: number; dx: number; dy: number }

const travel: Travel = {
  x: 0,
  y: 0,
  dx: 0,
  dy: 0,
}

/** A ref whose element `paint` styles from how far closed the sidebar is, now and on every frame of its motion. */
function collapsedRef(paint: (element: HTMLElement, closed: number) => void) {
  let target: HTMLElement | undefined

  const repaint = () => {
    if (target) paint(target, collapsed.closed)
  }

  collapsed.slots.add(repaint)
  onCleanup(() => collapsed.slots.delete(repaint))
  createEffect(repaint)

  return (element: HTMLElement) => {
    target = element
    repaint()
  }
}
