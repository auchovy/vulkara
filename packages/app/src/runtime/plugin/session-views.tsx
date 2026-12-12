import { createMemo, type Accessor, type JSX } from "solid-js"
import { SessionView, type MountedSession, type SessionScreen } from "@vulkara/vix/gui"
import { usePluginHost } from "./host"
import { Contribution } from "./render"

export type SessionViewEntry = {
  readonly plugin: string
  readonly key: string
  readonly view: SessionView
}

/** The stored key of a view: `${plugin}:${id}`, so two plugins can name a view the same. */
export function sessionViewKey(plugin: string, id: string) {
  return `${plugin}:${id}`
}

/**
 * The views plugins offer on the answer page's session tab strip (会话 tab 栏), in strip order. Only the keys are
 * compared downstream, so a title that follows the language updates its tab in place instead of rebuilding it.
 */
export function useSessionViews() {
  const host = usePluginHost()

  const entries = createMemo<SessionViewEntry[]>(() =>
    host
      .items(SessionView)
      .map((item) => ({ plugin: item.plugin, key: sessionViewKey(item.plugin, item.value.id), view: item.value }))
      .toSorted((a, b) => (a.view.order ?? 0) - (b.view.order ?? 0)),
  )

  const keys = createMemo(() => entries().map((entry) => entry.key), undefined, {
    equals: (a, b) => a.length === b.length && a.every((key, index) => key === b[index]),
  })

  return {
    keys,
    entry: (key: string) => entries().find((entry) => entry.key === key),
  }
}

/** One plugin view in the answer page's place: the conversation stays mounted behind it, hidden and inert. */
export function SessionViewContent(props: {
  entry: SessionViewEntry
  session: Accessor<MountedSession>
  screen: SessionScreen
  /** The view is the one on screen; a view kept behind another reads false. */
  visible: boolean
}): JSX.Element {
  return (
    <div data-slot="session-plugin-view" class="flex size-full min-h-0 flex-col overflow-hidden">
      <Contribution plugin={props.entry.plugin}>
        {() =>
          props.entry.view.render({
            get session() {
              return props.session()
            },
            screen: props.screen,
            visible: () => props.visible,
          })
        }
      </Contribution>
    </div>
  )
}
