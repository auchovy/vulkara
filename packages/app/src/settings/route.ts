export type SettingsRootTab =
  | "general"
  | "appearance"
  | "notifications"
  | "shortcuts"
  | "projects"
  | "trash"
  | "workspaces"
  | "providers"
  | "models"
  | "extensions"
  | "memory"
  | "servers"
  | "experimental"
  | "about"

declare const pluginTab: unique symbol

/** A root page a GUI plugin contributes; the value is its SettingsPage id. */
export type SettingsPluginTab = string & { readonly [pluginTab]: true }

/** Root pages that show one server's settings: the selected server, or the default one. */
export type SettingsServerTab =
  | "projects"
  | "trash"
  | "workspaces"
  | "providers"
  | "models"
  | "extensions"
  | "memory"

export type SettingsProjectTab = "general" | "workspaces" | "extensions"

type SettingsViewState = {
  target?: string
  subtab?: "mcps" | "plugins" | "skills" | "lsps"
  searchActivation?: number
}

type SettingsProjectView = { type: "project"; server: string; project: string; tab: SettingsProjectTab }

/** `server` on a root view is the server its per-server pages show; without it they show the default server. */
export type SettingsView = (
  | { type: "root"; tab: SettingsRootTab | SettingsPluginTab; server?: string }
  | SettingsProjectView
) &
  SettingsViewState

/** A view of a page the host owns. */
export type SettingsHostView = ({ type: "root"; tab: SettingsRootTab; server?: string } | SettingsProjectView) &
  SettingsViewState

export type SettingsTransientView = Pick<SettingsView, "target" | "searchActivation">

const rootTabs: Record<SettingsRootTab, true> = {
  general: true,
  appearance: true,
  notifications: true,
  shortcuts: true,
  projects: true,
  trash: true,
  workspaces: true,
  providers: true,
  models: true,
  extensions: true,
  memory: true,
  servers: true,
  experimental: true,
  about: true,
}

const projectTabs: Record<SettingsProjectTab, true> = {
  general: true,
  workspaces: true,
  extensions: true,
}

const subtabs: Record<NonNullable<SettingsView["subtab"]>, true> = {
  mcps: true,
  plugins: true,
  skills: true,
  lsps: true,
}

export function parseSettingsView(
  search: string,
  transient?: SettingsTransientView,
  pluginTabs?: ReadonlySet<string>,
): SettingsView {
  const params = new URLSearchParams(search)
  // PMT ISSUE [261228]: 用户要求打开设置页默认选中外观，因此无 tab 参数时默认解析到外观。
  const tab = params.get("tab") ?? "appearance"
  const server = params.get("server") ?? undefined
  const project = params.get("project")
  const subtab = params.get("subtab")
  const nested = subtab && isSubtab(subtab) && tab === "extensions" ? subtab : undefined

  if (project && server && isProjectTab(tab))
    return { type: "project", server, project, tab, subtab: nested, ...transient }

  // Links to a server's own page, which the Servers page replaced, name a server without a tab.
  if (!project && server && !params.has("tab")) return { type: "root", tab: "servers", server, ...transient }

  // The desktop's Plugins page is now the Plugins tab of Extensions, so links to it and `layout.settings("plugins")`
  // land on the first tab Extensions actually has.
  if (!project && tab === "plugins") return { type: "root", tab: "extensions", server, subtab: "mcps", ...transient }

  if (!project && isRootTab(tab))
    return {
      type: "root",
      tab,
      server,
      // Root Extensions shows MCPs and LSPs; skills belong to a project's page.
      subtab: nested === "skills" ? undefined : nested,
      ...transient,
    }

  if (!project && pluginTabs && isPluginTab(tab, pluginTabs))
    return { type: "root", tab, server, subtab: undefined, ...transient }

  // PMT ISSUE [261228]: 用户要求打开设置页默认选中外观，非法 tab 回退时也落到外观。
  return { type: "root", tab: "appearance", ...transient }
}

export function settingsViewUrl(view: SettingsView) {
  const params = new URLSearchParams()

  if (view.server) params.set("server", view.server)

  if (view.type === "project") params.set("project", view.project)

  // A server without a tab names the Servers page, so a root view with a server always names its tab.
  // PMT ISSUE [261228]: 默认根页面改为外观后，外观页的规范地址同为 /settings，不再写入 tab 参数。
  if (view.tab !== "appearance" || (view.type === "root" && view.server)) params.set("tab", view.tab)

  if (view.tab === "extensions" && view.subtab) params.set("subtab", view.subtab)
  const search = params.toString()

  return search ? `/settings?${search}` : "/settings"
}

type RedirectServer = { key: string; connected: boolean; starting: boolean }

/** Where a view must go when the server it names is gone, or a project's server is unavailable. */
export function settingsViewRedirect(input: {
  view: SettingsView
  /** False while the saved, WSL, and SSH server lists load; a restored route waits for them. */
  loaded: boolean
  servers: readonly RedirectServer[]
  /** The directories the named server lists as projects; undefined while that list has not loaded. */
  projects?: ReadonlySet<string>
}): SettingsView | undefined {
  const view = input.view

  if (!view.server || !input.loaded) return
  const server = input.servers.find((item) => item.key === view.server)

  if (view.type === "root") return server ? undefined : { ...view, server: undefined }

  if (!server) return { type: "root", tab: "projects" }

  // A starting WSL or SSH server connects shortly; only an unavailable one leaves the project page.
  if (!server.connected && !server.starting) return { type: "root", tab: "projects", server: server.key }

  // A folder that was never added as a project has no page to configure, so the list it belongs to is the page
  // instead of an empty surface.
  if (input.projects && !input.projects.has(view.project))
    return { type: "root", tab: "projects", server: server.key }
}

export function isRootTab(value: string): value is SettingsRootTab {
  return Object.hasOwn(rootTabs, value)
}

/** Host tabs win over a plugin page with the same id. */
export function isPluginTab(value: string, tabs: ReadonlySet<string>): value is SettingsPluginTab {
  return !isRootTab(value) && tabs.has(value)
}

export function isProjectTab(value: string): value is SettingsProjectTab {
  return Object.hasOwn(projectTabs, value)
}

function isSubtab(value: string): value is NonNullable<SettingsView["subtab"]> {
  return Object.hasOwn(subtabs, value)
}
