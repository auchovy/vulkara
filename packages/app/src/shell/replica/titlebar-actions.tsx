import { Show } from "solid-js"

import { Icon } from "@vulkara/ui/icon"
import { Tooltip } from "@vulkara/ui/tooltip"
import { useLanguage } from "@/runtime/i18n/language"
import { useLayout } from "@/shell/state/layout"
import { findSessionTab, useTabs } from "@/shell/tabs/tabs"
import { FpsMeter } from "./fps-meter"

const BUTTON =
  "flex shrink-0 items-center justify-center rounded-[var(--radius-control)] text-[var(--color-icon-secondary)] hover:bg-[var(--color-hover)] hover:text-[var(--color-icon-primary)] focus-visible:outline-none focus-visible:[box-shadow:inset_0_0_0_1px_var(--color-icon-secondary)] disabled:opacity-40 disabled:pointer-events-none"

/** The routed conversation's tab, the one the layout opens its side region for. */
function reviewTarget(layout: ReturnType<typeof useLayout>, tabs: ReturnType<typeof useTabs>) {
  const route = layout.route()

  if (route.type !== "session") return

  return findSessionTab(tabs.store, route.server, route.sessionId)
}

/**
 * The review toggle that opens and closes the side region. It rides the same trailing edge whether the region is
 * open or closed — the workspace bar while closed, the region's own head once it opens — so it never leaves the spot
 * the user just clicked.
 */
export function ReviewToggle(props: { empty?: boolean }) {
  const language = useLanguage()
  const layout = useLayout()
  const tabs = useTabs()

  return (
    <Show when={reviewTarget(layout, tabs)}>
      {(tab) => (
        <Tooltip placement="bottom" value={language.t("command.review.toggle")}>
          <button
            type="button"
            data-session-only
            data-shell-empty={props.empty ? "" : undefined}
            data-replica-control
            data-ui="titlebar-review"
            data-slot="session-review-toggle"
            class={`${BUTTON} size-7`}
            aria-label={language.t("command.review.toggle")}
            aria-expanded={tabs.region(tab(), "side")}
            aria-controls="review-panel"
            onClick={() => tabs.setRegion(tab(), "side", !tabs.region(tab(), "side"))}
          >
            <Icon name={tabs.region(tab(), "side") ? "layout-right-full" : "layout-right"} size="small" />
          </button>
        </Tooltip>
      )}
    </Show>
  )
}

/**
 * The review toggle and the FPS meter ride whichever head is over the window's trailing edge: the workspace bar
 * while the side panel is closed, and the panel's own head once it opens, so they never sit in the empty strip
 * beside the panel.
 */
export function ReplicaTitlebarActions(props: { placement: "workspace" | "panel"; fps?: boolean; empty?: boolean }) {
  const layout = useLayout()
  const tabs = useTabs()

  const reviewOpen = () => {
    const tab = reviewTarget(layout, tabs)

    return tab ? tabs.region(tab, "side") : false
  }

  return (
    <Show when={props.placement === "workspace" ? !reviewOpen() : reviewOpen()}>
      {/* One head carries the toggle at a time: the workspace bar while the region is closed, the region's head after. */}
      <ReviewToggle empty={props.empty} />
      <Show when={props.fps !== false && layout.perfMonitor.enabled()}>
        <FpsMeter />
      </Show>
    </Show>
  )
}
