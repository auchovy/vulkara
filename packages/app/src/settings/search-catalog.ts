import type { useLanguage } from "@/runtime/i18n/language"
import type { SettingsProjectTab, SettingsRootTab, SettingsServerTab } from "./surface"

type Label = Parameters<ReturnType<typeof useLanguage>["t"]>[0]

// Metadata only: search must not mount settings pages or fetch their catalogs.
type Entry<Tab> = {
  tab: Tab
  label: Label
  target?: string
  keywords?: string
  description?: Label
  section?: Label
  subtab?: "mcps" | "lsps"
  available?: "desktop" | "browser" | "mobile"
}

export const clientSettings: Entry<SettingsRootTab>[] = [
  { tab: "general", label: "settings.nav.general" },
  { tab: "appearance", label: "settings.general.section.appearance" },
  { tab: "notifications", label: "settings.tab.notifications" },
  { tab: "shortcuts", label: "settings.shortcuts.title", keywords: "keybind keyboard hotkey" },
  { tab: "about", label: "settings.nav.versionInfo", keywords: "about version license credits 关于 版本 许可 致谢" },
  { tab: "experimental", label: "settings.tab.experimental", keywords: "experiments preview beta" },
  { tab: "general", label: "settings.general.row.language.title", target: "settings-language" },
  {
    tab: "general",
    label: "settings.workspaces.default.title",
    target: "settings-workspace-destination",
    description: "settings.workspaces.default.description",
    keywords: "worktree workspace default destination",
  },
  {
    tab: "general",
    label: "command.permissions.autoaccept.enable",
    target: "settings-auto-accept-permissions",
    description: "settings.permissions.autoAccept.default.description",
    keywords: "permissions approve allow auto accept default",
  },
  {
    tab: "general",
    label: "settings.general.row.followUpBehavior.title",
    target: "settings-follow-up-behavior",
    keywords: "queue steer follow up",
  },
  {
    tab: "general",
    label: "settings.general.row.pinchZoom.title",
    target: "settings-pinch-zoom",
    available: "desktop",
  },
  {
    tab: "general",
    label: "settings.general.row.spellcheck.title",
    target: "settings-spellcheck",
    keywords: "spelling spell check dictionary",
    available: "desktop",
  },
  {
    tab: "general",
    label: "settings.general.row.mobileTitlebarBottom.title",
    target: "settings-mobile-titlebar-bottom",
    available: "mobile",
  },
  {
    tab: "general",
    label: "settings.general.row.showCustomAgents.title",
    target: "settings-show-custom-agents",
  },
  {
    tab: "experimental",
    label: "settings.experimental.row.newQuestionUI.title",
    target: "settings-new-question-ui",
    description: "settings.experimental.row.newQuestionUI.description",
    keywords: "question answers keyboard dock redesign",
  },
  {
    tab: "experimental",
    label: "settings.experimental.row.crossDeviceShare.title",
    target: "settings-cross-device-share",
    description: "settings.experimental.row.crossDeviceShare.description",
    keywords: "share machine device cross-device transfer",
  },
  {
    tab: "appearance",
    label: "settings.general.row.colorScheme.title",
    target: "settings-color-scheme",
    keywords: "dark mode light mode system",
  },
  // PMT [261231]: 主题切换配置项的设置搜索入口。
  {
    tab: "appearance",
    label: "settings.appearance.row.theme.title",
    target: "settings-theme",
    keywords: "theme vulkara appearance",
  },
  {
    tab: "appearance",
    label: "settings.general.row.uiFont.title",
    target: "settings-ui-font",
    keywords: "interface typeface",
  },
  {
    tab: "appearance",
    label: "settings.general.row.font.title",
    target: "settings-code-font",
    keywords: "code typeface",
  },
  {
    tab: "appearance",
    label: "settings.general.row.terminalFont.title",
    target: "settings-terminal-font",
    keywords: "terminal typeface",
  },
  {
    tab: "appearance",
    label: "settings.appearance.row.zoom.title",
    target: "settings-zoom",
    keywords: "scale size text font larger bigger accessibility",
    available: "desktop",
  },
  {
    tab: "appearance",
    label: "settings.appearance.row.reduceMotion.title",
    target: "settings-reduce-motion",
    keywords: "animation accessibility",
  },
  {
    tab: "notifications",
    label: "settings.general.notifications.agent.title",
    target: "settings-notifications-agent",
    section: "settings.general.section.notifications",
    description: "settings.general.notifications.agent.description",
    keywords: "desktop notifications agent",
  },
  {
    tab: "notifications",
    label: "settings.general.notifications.permissions.title",
    target: "settings-notifications-permissions",
    section: "settings.general.section.notifications",
    description: "settings.general.notifications.permissions.description",
    keywords: "desktop notifications permissions",
  },
  {
    tab: "notifications",
    label: "settings.general.notifications.questions.title",
    target: "settings-notifications-questions",
    section: "settings.general.section.notifications",
    description: "settings.general.notifications.questions.description",
    keywords: "desktop notifications questions mcp elicitation input",
  },
  {
    tab: "notifications",
    label: "settings.general.notifications.errors.title",
    target: "settings-notifications-errors",
    section: "settings.general.section.notifications",
    description: "settings.general.notifications.errors.description",
    keywords: "desktop notifications errors",
  },
  {
    tab: "notifications",
    label: "settings.general.sounds.agent.title",
    target: "settings-sounds-agent",
    section: "settings.general.section.sounds",
    description: "settings.general.sounds.agent.description",
    keywords: "sound audio agent",
  },
  {
    tab: "notifications",
    label: "settings.general.sounds.permissions.title",
    target: "settings-sounds-permissions",
    section: "settings.general.section.sounds",
    description: "settings.general.sounds.permissions.description",
    keywords: "sound audio permissions",
  },
  {
    tab: "notifications",
    label: "settings.general.sounds.questions.title",
    target: "settings-sounds-questions",
    section: "settings.general.section.sounds",
    description: "settings.general.sounds.questions.description",
    keywords: "sound audio questions mcp elicitation input",
  },
  {
    tab: "notifications",
    label: "settings.general.sounds.errors.title",
    target: "settings-sounds-errors",
    section: "settings.general.section.sounds",
    description: "settings.general.sounds.errors.description",
    keywords: "sound audio errors",
  },
]

// Pages showing the selected server, and rows of its card on the Servers page.
export const serverSettings: Entry<SettingsServerTab | "servers">[] = [
  { tab: "projects", label: "settings.tab.projects" },
  { tab: "trash", label: "settings.tab.trash", keywords: "trash deleted restore recycle bin 回收站 删除" },
  { tab: "workspaces", label: "settings.tab.workspaces", keywords: "workspaces disk usage cleanup delete" },
  { tab: "providers", label: "settings.providers.title", keywords: "connect api key credentials" },
  { tab: "models", label: "settings.models.title", keywords: "model picker visibility" },
  { tab: "extensions", label: "settings.tab.extensions" },
  {
    tab: "extensions",
    subtab: "mcps",
    label: "settings.extensions.tab.mcps",
    keywords: "model context protocol tools",
  },
  { tab: "memory", label: "settings.tab.memory", keywords: "memory recall remember 记忆" },
  {
    tab: "memory",
    label: "settings.memory.row.inject.title",
    target: "settings-memory-inject",
    description: "settings.memory.row.inject.description",
    keywords: "memory injection auto inject trigger vector semantic embedding 注入 检索",
  },
  {
    tab: "memory",
    label: "settings.memory.row.budget.title",
    target: "settings-memory-inject-budget",
    description: "settings.memory.row.budget.description",
    keywords: "memory injected characters budget token limit 字符 上限",
  },
  {
    tab: "memory",
    label: "settings.memory.row.listing.title",
    target: "settings-memory-max-entries",
    description: "settings.memory.row.listing.description",
    keywords: "memory listing entries limit 条数 上限",
  },
  {
    tab: "servers",
    label: "settings.general.row.shell.title",
    target: "settings-shell",
    description: "settings.general.row.shell.description",
    keywords: "bash zsh powershell",
  },
]

export const projectSettings: Entry<SettingsProjectTab>[] = [
  { tab: "general", label: "project.settings.name.title", target: "settings-project-name", keywords: "rename" },
  {
    tab: "general",
    label: "project.settings.path.title",
    target: "settings-project-path",
    keywords: "directory folder move 路径 目录",
  },
  { tab: "general", label: "dialog.project.edit.icon", target: "settings-project-icon" },
  { tab: "general", label: "dialog.project.edit.color", target: "settings-project-color" },
  {
    tab: "general",
    label: "command.permissions.autoaccept.enable",
    target: "settings-project-auto-accept-permissions",
    keywords: "permissions approve allow auto accept",
  },
  { tab: "workspaces", label: "settings.tab.workspaces", keywords: "workspaces disk usage cleanup delete" },
  { tab: "extensions", label: "settings.tab.extensions" },
  { tab: "extensions", subtab: "mcps", label: "settings.extensions.tab.mcps", keywords: "model context protocol tools" },
  { tab: "extensions", subtab: "lsps", label: "project.settings.extensions.tab.lsps", keywords: "language servers" },
]
