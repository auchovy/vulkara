import { createMemo, Show, type JSX } from "solid-js"
import { Tabs } from "@vulkara/ui/tabs"
import { useLanguage } from "@/runtime/i18n/language"
import { useLayout } from "@/shell/state/layout"
import { findSessionTab, useTabs } from "@/shell/tabs/tabs"

/**
 * The answer page's two views, named under the conversation's title: the conversation itself, and the context panel
 * that takes its place. A draft or any other route has no answer page, so the strip is absent there.
 */
export function SessionViewTabs(): JSX.Element {
  const language = useLanguage()
  const layout = useLayout()
  const tabs = useTabs()

  const target = createMemo(() => {
    const route = layout.route()

    if (route.type !== "session") return

    return findSessionTab(tabs.store, route.server, route.sessionId)
  })

  return (
    <Show when={target()}>
      {(tab) => (
        <Tabs value={tabs.mainView(tab())} variant="line" data-slot="replica-session-views">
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
          </Tabs.List>
        </Tabs>
      )}
    </Show>
  )
}
