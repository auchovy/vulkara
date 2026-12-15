import type { ParentProps } from "solid-js"

/**
 * The shared layout every full-page screen sits on: it fills the workspace and draws no surface of its own. The
 * canvas belongs to the workspace container, so a screen chooses its content, never its frame — a panel that paints
 * its own fill would cover the workspace's light and square off its corner.
 */
export function PagePanel(props: ParentProps<{ class?: string }>) {
  return (
    <div
      data-slot="page-panel"
      class={`flex min-h-0 flex-1 flex-col self-stretch overflow-hidden ${props.class ?? ""}`}
    >
      {props.children}
    </div>
  )
}

