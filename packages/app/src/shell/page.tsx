import type { JSX, ParentProps } from "solid-js"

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

/**
 * The one page title treatment: optional breadcrumb above the title, a 17px title, a 13px
 * description, and actions pinned to the trailing edge. Screens must not invent a second one.
 */
export function PageHeader(props: {
  title: string
  description?: string
  breadcrumb?: JSX.Element
  actions?: JSX.Element
  /** Keep the contents on the session reading measure while the rule spans the whole panel. */
  inset?: boolean
}) {
  return (
    <header
      class={`flex shrink-0 items-start gap-4 border-b border-v2-border-border-muted py-3 ${props.inset ? "" : "px-6"}`}
    >
      <div class={props.inset ? "mx-auto flex w-full max-w-session items-start gap-4 px-6" : "contents"}>
        <div class="flex min-w-0 flex-1 flex-col gap-1">
          {props.breadcrumb}
          <h1 class="text-[20px] leading-[24px] font-semibold tracking-[-0.2px]">{props.title}</h1>
          {props.description ? (
            <p class="text-[13px] leading-[var(--line-height-compact)] text-v2-text-text-muted">{props.description}</p>
          ) : null}
        </div>
        {props.actions ? <div class="flex shrink-0 items-center gap-2">{props.actions}</div> : null}
      </div>
    </header>
  )
}

/** A filter row that sits directly under PageHeader, separated from the content it filters. */
export function PageToolbar(props: ParentProps<{ class?: string }>) {
  return (
    <div
      class={`flex shrink-0 items-center gap-2 border-b border-v2-border-border-muted px-6 py-3 ${props.class ?? ""}`}
    >
      {props.children}
    </div>
  )
}
