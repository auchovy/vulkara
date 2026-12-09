import { lazy, onCleanup, Suspense } from "solid-js"
import { createStore } from "solid-js/store"
import { ReferencesTitle } from "@vulkara/session-ui/references/panel"
import { createKeyed, LinkHandler, Panel, type MountedSession, type PanelTab, type Plugin } from "@vulkara/vix/gui"
import type References from "./index"
import { onIdle } from "@vulkara/vix/gui/builtin"

/**
 * The References panel: one tab per session. A book mark in a reply's footer opens it and retargets it at that
 * answer, so following another answer replaces the page instead of adding another tab.
 */
const setup: Plugin.Setup<typeof References> = (ctx) => {
  const ReferencesTab = lazy(() => import("./panel"))
  onCleanup(
    onIdle(() => {
      void ReferencesTab.preload()
    }),
  )

  const tabID = "turn"

  // The answer each session's tab shows; before any click the newest answer is the page's subject.
  const [chosen, setChosen] = createStore<Record<string, string | undefined>>({})

  // Tab objects per session, reused so strip updates and session switches do not rebuild a trigger.
  const tabs = new Map<string, PanelTab>()

  // Drops the tab objects and targets of sessions whose shell tab closed.
  createKeyed(
    () => [...ctx.sessions.list().map((session) => session.key), ctx.sessions.current()?.key].join("\u0000"),
    () => {
      const keep = new Set([...ctx.sessions.list().map((session) => session.key), ctx.sessions.current()?.key])
      tabs.forEach((_tab, key) => {
        if (keep.has(key)) return

        tabs.delete(key)
        setChosen(key, undefined)
      })
    },
  )

  const history = (session: MountedSession) => session.server.data.session.message.list(session.id)

  const target = (session: MountedSession) => {
    const picked = chosen[session.key]

    if (picked) return picked

    return [...history(session)].reverse().find((message) => message.type === "assistant")?.id
  }

  ctx.add(LinkHandler, {
    // Above the file handler, which matches every link and would otherwise claim this one as a path.
    priority: 1,
    match: (link) => link.origin === ctx.id && !!link.session,
    open(link) {
      if (!link.session) return

      setChosen(link.session.key, link.href)
      ctx.layout.open(`${ctx.id}:${tabID}`, link.session, { tab: "select" })
    },
  })

  ctx.add(Panel, {
    id: tabID,
    region: "side",
    transient: true,
    list: (input) => {
      if (!input.open.includes(tabID)) return []

      const existing = tabs.get(input.session.key)

      if (existing) return [existing]

      const tab: PanelTab = {
        id: tabID,
        get title() {
          return ctx.t("tab.title")
        },
        label: () => <ReferencesTitle />,
      }

      tabs.set(input.session.key, tab)

      return [tab]
    },
    render: (props) => (
      <Suspense>
        <ReferencesTab session={props.session} from={() => target(props.session)} />
      </Suspense>
    ),
    close: (input) => {
      tabs.delete(input.session.key)
    },
  })
}

export default setup
