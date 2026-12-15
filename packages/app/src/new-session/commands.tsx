import { useDialog } from "@vulkara/ui/context/dialog"
import { useSettingsCommand } from "@/settings/command"
import { useCommand } from "@/shell/commands/command"
import { useCurrentRoute } from "@/shell/state/layout"
import { useLanguage } from "@/runtime/i18n/language"
import { projectSearchCommand } from "@/shell/titlebar/titlebar"

export function useNewSessionCommands(input: {
  restoreFocus: () => void
  project: {
    empty: () => boolean
    open: () => void
  }
  workspace: {
    enabled: () => boolean
    cycle: () => void
  }
}) {
  const command = useCommand()
  const dialog = useDialog()
  const language = useLanguage()
  const route = useCurrentRoute()

  useSettingsCommand()
  command.register("palette", () => [
    {
      id: "command.palette",
      title: language.t("command.palette"),
      hidden: true,
      onSelect: async () => {
        const { Spotlight } = await import("@/shell/commands/spotlight")
        void dialog.show(() => <Spotlight />)
      },
    },
  ])
  command.register("new-session", () => {
    // 草稿页只在首页和草稿路由可见；即使卸载尚未完成，离开该路由后也不再暴露这些命令。
    if (route().type !== "home" && route().type !== "draft") return []

    return [
      {
        id: "input.focus",
        title: language.t("command.input.focus"),
        category: language.t("command.category.view"),
        keybind: "ctrl+l",
        onSelect: input.restoreFocus,
      },
      {
        id: "session.location.cycle",
        title: language.t("command.session.location.cycle"),
        category: language.t("command.category.workspace"),
        keybind: "mod+alt+l",
        disabled: !input.workspace.enabled(),
        onSelect: input.workspace.cycle,
      },
    ]
  })
  // Shadows the titlebar's command of the same key while the draft is mounted, so it searches projects in place.
  command.register(projectSearchCommand.id, () => [
    {
      ...projectSearchCommand,
      title: language.t("session.new.project.search"),
      category: language.t("command.category.project"),
      disabled: input.project.empty(),
      onSelect: input.project.open,
    },
  ])
}
