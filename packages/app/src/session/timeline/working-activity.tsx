import { Icon } from "@vulkara/ui/icon"
import type { IconName } from "@vulkara/ui/icons/catalog"
import { Show, createEffect, createSignal, onCleanup } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { formatWorkingDuration, type WorkingStep } from "./working-step"

const stepIcons: Record<WorkingStep["kind"], IconName> = {
  thinking: "outline-brain",
  command: "outline-console",
  read: "open-file",
  edit: "pencil-line",
  search: "magnifying-glass",
  list: "file-tree",
  browse: "outline-globe",
  "web-search": "magnifying-glass-menu",
  subagent: "providers",
  skill: "graduation-cap",
  tool: "cube",
}

// The activity feed shares one disclosure state, so an expanded step stays expanded while the turn
// streams and clicking any expandable step opens or closes all of them at once.
const [activityExpanded, setActivityExpanded] = createSignal(false)

export function SessionWorkingHeader(props: { started: number }) {
  const language = useLanguage()
  const [now, setNow] = createSignal(Date.now())

  createEffect(() => {
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    onCleanup(() => window.clearInterval(timer))
  })

  const elapsed = () => Math.max(0, now() - props.started)
  const showDuration = () => elapsed() >= 1000

  return (
    <div data-component="session-working" role="status" class="min-w-0 w-full">
      <div class="flex items-center gap-1.5 whitespace-nowrap text-[15px] leading-text-base text-v2-text-text-faint">
        {/* The worked header sits in the transcript for the whole run. A shimmer here repaints through its mask on
            every frame, which on a long session costs most of the main thread; the label reads the same still. */}
        <span>
          {showDuration() ? language.t("session.working.for") : language.t("session.timeline.working")}
        </span>
        <Show when={showDuration()}>
          <span data-slot="session-working-duration" class="tabular-nums">
            {formatWorkingDuration(elapsed())}
          </span>
        </Show>
      </div>
      <div data-slot="session-working-divider" class="mt-2 w-full border-t border-v2-border-border-muted" />
    </div>
  )
}

// The same header the turn showed while it worked, frozen once the turn settles.
// A settled turn folds its working steps behind this header and keeps only the final answer, so the header doubles
// as the disclosure control whenever there is something to fold away.
export function SessionWorkedHeader(props: {
  started: number
  completed: number
  expandable?: boolean
  expanded?: boolean
  onToggle?: () => void
}) {
  return <SettledHeader state="worked" {...props} />
}

// A turn the user stopped settles as interrupted instead of worked. It never folds: the steps it was in the middle
// of stay visible under the header, which is what the user wants to see after stopping a run.
export function SessionInterruptedHeader(props: { started: number; completed: number }) {
  return <SettledHeader state="interrupted" started={props.started} completed={props.completed} />
}

function SettledHeader(props: {
  state: "worked" | "interrupted"
  started: number
  completed: number
  expandable?: boolean
  expanded?: boolean
  onToggle?: () => void
}) {
  const language = useLanguage()
  const duration = () => Math.max(0, props.completed - props.started)
  const showDuration = () => duration() >= 1000
  const label = () =>
    language.t(
      props.state === "interrupted"
        ? showDuration()
          ? "session.interrupted.for"
          : "session.interrupted"
        : showDuration()
          ? "session.worked.for"
          : "session.worked",
    )
  const content = () => (
    <>
      <span>{label()}</span>
      <Show when={showDuration()}>
        <span data-slot={`session-${props.state}-duration`} class="tabular-nums">
          {formatWorkingDuration(duration())}
        </span>
      </Show>
      <Show when={props.expandable}>
        <span class="ms-auto shrink-0 text-v2-icon-icon-muted">
          <Icon
            name="chevron-down"
            size="small"
            class={`transition-transform ${props.expanded ? "" : "-rotate-90 rtl:rotate-90"}`}
          />
        </span>
      </Show>
    </>
  )
  const row = () => (
    <div class="flex min-w-0 w-full items-center gap-1.5 whitespace-nowrap text-[15px] leading-text-base text-v2-text-text-faint">
      {content()}
    </div>
  )

  return (
    <div data-component={`session-${props.state}`} role="status" class="min-w-0 w-full">
      <Show when={props.expandable} fallback={row()}>
        <button
          type="button"
          class="flex min-w-0 w-full items-center gap-1.5 text-start focus-visible:outline-none focus-visible:[box-shadow:inset_0_0_0_1px_var(--v2-border-border-focus)]"
          aria-expanded={props.expanded}
          aria-label={language.t(props.expanded ? "session.worked.collapse" : "session.worked.expand")}
          onClick={() => props.onToggle?.()}
        >
          {row()}
        </button>
      </Show>
      <div data-slot={`session-${props.state}-divider`} class="mt-2 w-full border-t border-v2-border-border-muted" />
    </div>
  )
}

export function SessionAssistantActivity(props: { step?: WorkingStep; onOpenFile: (path: string) => void }) {
  return <Show when={props.step}>{(step) => <WorkingStepRow step={step()} onOpenFile={props.onOpenFile} />}</Show>
}

function WorkingStepRow(props: { step: WorkingStep; onOpenFile: (path: string) => void }) {
  return (
    <div
      data-component="session-assistant-activity"
      data-state={props.step.running ? "running" : "completed"}
      class="flex min-w-0 items-start gap-2 pb-2 pt-1 ps-0.5 text-[15px] leading-text-base text-v2-text-text-muted"
    >
      {/* The icon centers on the label's line box. Its own size changes with the icon set, so a fixed
          margin cannot hold it in place; the line-height box does. */}
      <span class="flex h-[var(--line-height-base)] shrink-0 items-center">
        <Icon
          name={stepIcons[props.step.kind]}
          size="small"
          data-state={props.step.running ? "running" : "completed"}
          class="text-v2-icon-icon-muted data-[state=running]:text-v2-icon-icon-accent"
        />
      </span>
      <WorkingStepText step={props.step} onOpenFile={props.onOpenFile} />
    </div>
  )
}

function WorkingStepText(props: { step: WorkingStep; onOpenFile: (path: string) => void }) {
  const language = useLanguage()
  const label = () => {
    switch (props.step.kind) {
      case "thinking":
        return language.t("session.working.step.thinking")
      case "command":
        return props.step.running
          ? language.t("session.working.step.runCommand")
          : language.t("session.working.step.ranCommand")
      case "read":
        return language.t("session.working.step.read")
      case "edit":
        return language.t("session.working.step.edit")
      case "search":
        return language.t("session.working.step.search")
      case "list":
        return language.t("session.working.step.list")
      case "browse":
        return language.t("session.working.step.browse")
      case "web-search":
        return language.t("session.working.step.webSearch")
      case "subagent":
        return language.t("session.working.step.subagent")
      case "skill":
        return language.t("session.working.step.skill")
      case "tool":
        return props.step.label ?? "tool"
    }
  }

  const expandable = () => !!props.step.detail && (props.step.kind === "command" || props.step.kind === "thinking")

  // A running step shows its label still. The sweep only decorated it, and a mask-backed sweep per row is another
  // full repaint every frame on top of the header's.
  const content = () => <span>{label()}</span>

  return (
    <span class="flex min-w-0 flex-1 flex-col">
      <span class="flex min-w-0 items-center gap-1.5">
        <Show when={expandable()} fallback={content()}>
          <button
            type="button"
            data-slot="session-working-activity-label"
            aria-expanded={activityExpanded()}
            class="min-w-0 rounded text-start hover:text-v2-text-text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-v2-border-border-focus"
            onClick={() => setActivityExpanded((value) => !value)}
          >
            {content()}
          </button>
        </Show>
        <Show when={props.step.file && props.step.path}>
          <a
            data-slot="session-working-file"
            href={props.step.path}
            class="min-w-0 truncate text-v2-text-text-base underline decoration-v2-border-border-strong underline-offset-2 hover:decoration-current focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-v2-border-border-focus"
            onClick={(event) => {
              event.preventDefault()
              if (props.step.path) props.onOpenFile(props.step.path)
            }}
          >
            {props.step.file}
          </a>
          <Show when={props.step.extraFiles}>
            {(count) => <span class="shrink-0 text-v2-text-text-faint">+{count()}</span>}
          </Show>
        </Show>
        <Show when={expandable()}>
          <button
            type="button"
            data-slot="session-working-activity-toggle"
            aria-expanded={activityExpanded()}
            aria-label={props.step.detail}
            class="shrink-0 rounded p-0.5 text-v2-icon-icon-muted hover:text-v2-text-text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-v2-border-border-focus"
            onClick={() => setActivityExpanded((value) => !value)}
          >
            <Icon
              name="chevron-down"
              size="small"
              class="transition-transform"
              classList={{ "-rotate-90 rtl:rotate-90": !activityExpanded() }}
            />
          </button>
        </Show>
      </span>
      <Show when={activityExpanded() && expandable()}>
        <Show
          when={props.step.kind === "command"}
          fallback={
            <div
              data-slot="session-working-thinking-detail"
              class="mt-1 max-w-full whitespace-pre-wrap [overflow-wrap:anywhere] text-[13px] leading-text-base text-v2-text-text-faint"
            >
              {props.step.detail}
            </div>
          }
        >
          <code
            data-slot="session-working-command-detail"
            class="mt-1 block max-w-full whitespace-pre-wrap [overflow-wrap:anywhere] font-mono text-[13px] font-[400] leading-text-base tracking-[-0.04px] text-v2-text-text-faint"
          >
            {props.step.detail}
          </code>
        </Show>
      </Show>
    </span>
  )
}
