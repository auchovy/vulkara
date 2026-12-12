import { createMemo } from "solid-js"
import { canUseServer } from "@/runtime/server/health-machine"
import { ServerConnection, useServers } from "@/runtime/server/registry"
import { useGlobal } from "@/runtime/server/runtime"
import { useCurrentRoute } from "@/shell/state/layout"
import { createSessionInbox } from "@/shell/titlebar/inbox-model"

/**
 * What the first screen shows once the app has mounted: the sidebar's projects and session index, then the restored
 * route's transcript. The desktop window holds its splash until all of it is on screen, so revealing never opens an
 * empty shell that fills in afterwards.
 */
export function useFirstScreenReady() {
  const global = useGlobal()
  const servers = useServers()
  const route = useCurrentRoute()
  const inbox = createSessionInbox()

  // A server whose health check failed never answers. Showing its empty rows is the answer.
  const usable = (key: ServerConnection.Key) => canUseServer(global.servers.health[key])

  const projects = createMemo(() =>
    servers.visible.every((conn) => {
      const key = ServerConnection.key(conn)

      return !usable(key) || !!global.serverCtx(key)?.sync.project.ready()
    }),
  )

  // The sidebar lists one index of the newest root sessions per server, settled once every reachable server answered.
  const sessions = createMemo(() => !inbox.loading())

  // Only the route's own server answers for its transcript, and only while it can: a session that cannot load
  // renders its own panel instead of holding the window.
  const transcript = createMemo(() => {
    const current = route()

    // A session the route cannot read renders its own panel; only the route's own server answers for a transcript.
    if (current.type !== "session" || !usable(current.server)) return true

    return global.serverCtx(current.server)?.data.session.message.settled(current.sessionId) ?? true
  })

  return () => projects() && sessions() && transcript()
}
