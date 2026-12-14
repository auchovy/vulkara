import { useQueryClient } from "@tanstack/solid-query"
import { ServerConnection } from "@/runtime/server/registry"
import { useGlobal } from "@/runtime/server/runtime"

/**
 * Refreshes the lists a project change reaches. Home's index and the sidebar's session lists read sessions from the
 * server, so a project that just left the lists or came back would keep its rows until something else refetched them.
 * The trash page is one of those lists: queries do not refetch on mount, so a page cached while empty would stay empty
 * after a Project was moved to the trash.
 */
export function useProjectListsRefresh() {
  const queryClient = useQueryClient()

  const global = useGlobal()

  return (conn: ServerConnection.Any) => {
    void queryClient.invalidateQueries({ queryKey: ["home-sessions", conn], exact: true })
    void queryClient.invalidateQueries({ queryKey: ["inbox-sessions", conn], exact: true })
    void queryClient.invalidateQueries({ queryKey: ["inbox-archived-sessions", conn], exact: true })

    const ctx = global.serverCtx(ServerConnection.key(conn))

    if (!ctx) return

    void queryClient.invalidateQueries({ queryKey: [ctx.sdk.scope, "project-trash"], exact: true })
    void queryClient.invalidateQueries({ queryKey: [ctx.sdk.scope, "session-trash"], exact: true })
    void queryClient.invalidateQueries({
      queryKey: [ctx.sdk.scope, "settings-workspace-project-metadata"],
      exact: true,
    })
  }
}
