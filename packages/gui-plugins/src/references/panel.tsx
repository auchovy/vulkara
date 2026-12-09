import { createMemo } from "solid-js"
import { turnReferences } from "@vulkara/session-ui/references"
import { ReferencesPanel } from "@vulkara/session-ui/references/panel"
import { usePlugin, type MountedSession } from "@vulkara/vix/gui"
import type References from "./index"
import { Browser } from "@vulkara/vix/gui/browser"

export default function ReferencesTab(props: { session: MountedSession; from: () => string | undefined }) {
  const ctx = usePlugin<typeof References>()

  const references = createMemo(() => {
    const from = props.from()

    return from === undefined
      ? []
      : turnReferences(props.session.server.data.session.message.list(props.session.id), from)
  })

  const openFile = (path: string) => {
    ctx.links.open({ href: path, exact: true, origin: "file", session: props.session })
  }

  const openWeb = (url: string) => {
    const pane = ctx.use(Browser)()

    if (pane.status === "active" && pane.value.canOpen(props.session)) return pane.value.open(props.session, url)
    ctx.system.openExternal(url)
  }

  return (
    <div class="flex h-full min-h-0 flex-col bg-v2-background-bg-base" data-slot="session-references-panel">
      <div class="min-h-0 flex-1 overflow-y-auto" data-scrollable>
        <ReferencesPanel references={references()} onOpenFile={openFile} onOpenWeb={openWeb} />
      </div>
    </div>
  )
}
