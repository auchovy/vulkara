import { createMemo, For, Show, type JSX } from "solid-js"
import { Tabs } from "@vulkara/ui/tabs"
import { useLanguage } from "@/runtime/i18n/language"
import { useSessionViews } from "@/runtime/plugin/session-views"
import { useLayout } from "@/shell/state/layout"
import { findSessionTab, useTabs, type Tab } from "@/shell/tabs/tabs"

/**
 * The session tab strip (会话 tab 栏), the answer page's views named under the conversation's title: the conversation,
 * the context panel that takes its place, and any view a plugin adds after them. A draft or any other route has no
 * answer page, so the strip is absent.
 */
export function SessionViewTabs(): JSX.Element {
  const language = useLanguage()
  const layout = useLayout()
  const tabs = useTabs()
  const views = useSessionViews()

  const target = createMemo(() => {
    const route = layout.route()

    if (route.type !== "session") return

    return findSessionTab(tabs.store, route.server, route.sessionId)
  })

  // A view its plugin stops offering keeps its stored key, so it comes back with the plugin; the conversation shows
  // until then, and the strip must select something it lists.
  const shown = (tab: Tab) => {
    const view = tabs.mainView(tab)

    return view === "context" || views.entry(view) ? view : "chat"
  }

  return (
    <Show when={target()}>
      {(tab) => (
        <Tabs value={shown(tab())} variant="line" data-slot="replica-session-views">
          {/* The strip carries no rule of its own: the bar's rule closes it off, and the selected tab's mark sits on
              that line. */}
          <Tabs.List aria-label={language.t("session.view.select")} class="!h-full !gap-5 !px-0 before:!hidden">
            <Tabs.Trigger
              value="chat"
              data-replica-control
              class="!border-b-0"
              classes={{ button: "!px-0" }}
              onClick={() => tabs.setMainView(tab(), "chat")}
            >
              {language.t("session.view.chat")}
            </Tabs.Trigger>
            <Tabs.Trigger
              value="context"
              data-replica-control
              class="!border-b-0"
              classes={{ button: "!px-0" }}
              onClick={() => tabs.setMainView(tab(), "context")}
            >
              {language.t("session.view.context")}
            </Tabs.Trigger>
            <For each={views.keys()}>
              {(key) => (
                <Show when={views.entry(key)}>
                  {(entry) => (
                    <Tabs.Trigger
                      value={key}
                      data-replica-control
                      class="!border-b-0"
                      classes={{ button: "!px-0" }}
                      onClick={() => tabs.setMainView(tab(), key)}
                    >
                      {entry().view.title}
                    </Tabs.Trigger>
                  )}
                </Show>
              )}
            </For>
          </Tabs.List>
        </Tabs>
      )}
    </Show>
  )
}
