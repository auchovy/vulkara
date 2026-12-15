import { Route } from "@solidjs/router"
import { lazy, Show, type ParentProps } from "solid-js"
import { Home } from "@/home/route"
import { useGlobal } from "@/runtime/server/runtime"
import { ServerConnection, useServers } from "@/runtime/server/registry"
import { isServerUnauthorized } from "@/runtime/server/health-machine"
import { LayoutProvider } from "@/shell/state/layout"
import { SettingsSurfaceProvider } from "@/settings/surface"
import Shell from "@/shell/shell"
import { PluginAttachment } from "@/runtime/plugin/root"
import {
  ExploreScreen,
  InboxScreen,
  KnowledgeScreen,
  PluginSurfaceScreen,
  ScheduledScreen,
  SettingsScreen,
} from "./preload"

const ConnectServerScreen = lazy(() =>
  import("@/servers/connect/screen").then((module) => ({ default: module.ConnectServerScreen })),
)

// The dev server and Beta only. Both are fixed at build time, so other builds, prod included, drop the import and never
// contain the lab, its stories or knobs. Beta loads it as its own chunk, only when /components opens.
const ComponentsLab =
  import.meta.env.DEV || import.meta.env.VITE_VULKARA_CHANNEL === "beta"
    ? lazy(() => import("@/components-lab/lab"))
    : undefined

export function AppRoutes() {
  return (
    <Route component={AppLayout}>
      <Route path="/" component={Home} />
      <Route path="/settings" component={SettingsScreen} />
      <Route path="/knowledge" component={KnowledgeScreen} />
      <Route path="/explore" component={ExploreScreen} />
      <Route path="/explore/:section" component={ExploreScreen} />
      <Route path="/explore/:section/:id" component={ExploreScreen} />
      <Route path="/scheduled" component={ScheduledScreen} />
      <Route path="/inbox" component={InboxScreen} />
      <Route path="/plugins/:plugin/:surface" component={PluginSurfaceScreen} />
      <Route
        path="/server/:serverKey/session/:id"
        /* A conversation paints in the shell's session stage, which keeps its DOM across switches; the route only
           has to match so the stage knows which layer is the routed one. */
        component={StageRoute}
      />
      <Route
        path="/new-session"
        /* 草稿画在外壳的草稿阶段里，首页和这条路由共用同一份页面实例；路由只负责匹配，让阶段读出要显示哪份草稿。 */
        component={StageRoute}
      />
      {ComponentsLab && <Route path="/components" component={ComponentsLab} />}
    </Route>
  )
}

function StageRoute() {
  return null
}

function AppLayout(props: ParentProps) {
  const servers = useServers()
  const global = useGlobal()

  // A lone server that rejects our credentials (e.g. the web app before pairing) has nothing else to show.
  const signedOut = () => {
    const only = servers.list.length === 1 ? servers.list[0] : undefined

    if (only?.type !== "http") return

    return isServerUnauthorized(global.servers.health[ServerConnection.key(only)]) ? only : undefined
  }

  return (
    <Show when={servers.list.length > 0 && !signedOut()} fallback={<ConnectServerScreen url={signedOut()?.http.url} />}>
      <LayoutProvider>
        <SettingsSurfaceProvider>
          <PluginAttachment>
            <Shell>{props.children}</Shell>
          </PluginAttachment>
        </SettingsSurfaceProvider>
      </LayoutProvider>
    </Show>
  )
}
