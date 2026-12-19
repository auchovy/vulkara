import { createMemo, For, onCleanup, onMount, Show, type JSX } from "solid-js"
import { Tabs } from "@vulkara/ui/tabs"
import { Tooltip } from "@vulkara/ui/tooltip"
import { useLanguage } from "@/runtime/i18n/language"
import { useSessionViews } from "@/runtime/plugin/session-views"
import { Contribution } from "@/runtime/plugin/render"
import { useLayout } from "@/shell/state/layout"
import { findSessionTab, useTabs, type Tab } from "@/shell/tabs/tabs"
import { ContextUsageHint } from "./context-usage-hint"

/**
 * The session tab strip (会话 tab 栏), the answer page's views named under the conversation's title: the conversation,
 * the context panel that takes its place, and any view a plugin adds after them. A draft or any other route has no
 * answer page, so the strip is absent.
 */
export function SessionViewTabs(): JSX.Element {
  const layout = useLayout()
  const tabs = useTabs()

  const target = createMemo(() => {
    const route = layout.route()

    if (route.type !== "session") return

    return findSessionTab(tabs.store, route.server, route.sessionId)
  })

  return <Show when={target()}>{(tab) => <SessionViews tab={tab()} />}</Show>
}

/**
 * The strip. It reports itself on the shell root, because the workspace's head is measured up there and the strip is
 * the head's second row: the root asking `:has([data-slot="replica-titlebar"] [data-slot="replica-session-views"])`
 * made Chromium re-resolve the style of the whole window whenever anything in it was inserted.
 */
function SessionViews(props: { readonly tab: Tab }): JSX.Element {
  const language = useLanguage()
  const tabs = useTabs()
  const views = useSessionViews()
  let strip!: HTMLDivElement

  onMount(() => {
    // Only the bar's own row moves the workspace's head; the panel's copy (Windows) leaves it where it is, which is
    // what the old `:has([data-slot="replica-titlebar"] [data-slot="replica-session-views"])` asked for. The flag sits
    // on the two elements it styles: on the shell root, Blink's invalidation set matched every `[data-slot]` element
    // in the window on each route change.
    const bar = strip.closest<HTMLElement>('[data-slot="replica-titlebar-main"]')
    const main = bar?.closest("[data-replica]")?.querySelector<HTMLElement>('[data-slot="replica-main"]')

    if (!bar || !main) return

    bar.setAttribute("data-session-views", "")
    main.setAttribute("data-session-views", "")
    onCleanup(() => {
      bar.removeAttribute("data-session-views")
      main.removeAttribute("data-session-views")
    })
  })

  // A view its plugin stops offering keeps its stored key, so it comes back with the plugin; the conversation shows
  // until then, and the strip must select something it lists.
  const shown = (tab: Tab) => {
    const view = tabs.mainView(tab)

    return view === "context" || views.entry(view) ? view : "chat"
  }

  return (
    <Tabs ref={strip} value={shown(props.tab)} variant="line" data-slot="replica-session-views">
      {/* The strip carries no rule of its own: the bar's rule closes it off, and the selected tab's mark sits on
          that line. */}
      <Tabs.List aria-label={language.t("session.view.select")} class="!h-full !gap-5 !px-0 before:!hidden">
        <SessionTab value="chat" select={() => tabs.setMainView(props.tab, "chat")}>
          {language.t("session.view.chat")}
        </SessionTab>
        <SessionTab
          value="context"
          tooltip={() => <ContextUsageHint />}
          select={() => tabs.setMainView(props.tab, "context")}
        >
          {language.t("session.view.context")}
        </SessionTab>
        <For each={views.keys()}>
          {(key) => (
            <Show when={views.entry(key)}>
              {(entry) => (
                <SessionTab
                  value={key}
                  plugin={entry().plugin}
                  tooltip={entry().view.tooltip}
                  select={() => tabs.setMainView(props.tab, key)}
                >
                  {entry().view.title}
                </SessionTab>
              )}
            </Show>
          )}
        </For>
      </Tabs.List>
    </Tabs>
  )
}

/**
 * One tab of the strip. A tab with something to say about itself carries the host's tooltip — the context view's
 * numbers, a plugin's own note — and the button keeps its place, so content that follows the session updates the open
 * tooltip in place. A plugin's content renders under that plugin's context and error isolation, like every other
 * contribution.
 */
function SessionTab(props: {
  readonly value: string
  readonly plugin?: string
  readonly tooltip?: () => JSX.Element
  readonly select: () => void
  readonly children: JSX.Element
}): JSX.Element {
  const trigger = (
    <Tabs.Trigger
      value={props.value}
      data-replica-control
      class="!border-b-0"
      classes={{ button: "!px-0" }}
      onClick={props.select}
    >
      {props.children}
    </Tabs.Trigger>
  )

  return (
    <Show when={props.tooltip} fallback={trigger}>
      {(tooltip) => (
        <Tooltip
          placement="bottom"
          value={props.plugin ? <Contribution plugin={props.plugin}>{() => tooltip()()}</Contribution> : tooltip()()}
        >
          {trigger}
        </Tooltip>
      )}
    </Show>
  )
}
