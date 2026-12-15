import { useCommand } from "@/shell/commands/command"
import { useCurrentRoute } from "@/shell/state/layout"
import { useSelectedSessionKey } from "@/session/selection"
import { selectedSessionCommands, type SessionCommandKind } from "./session-command-registry"

const kinds = ["session", "composer"] as const satisfies readonly SessionCommandKind[]

// The only owner of the session and composer command keys. Every cached session view publishes its
// options elsewhere; this reads the one the route selected, so a detached view can never answer a
// command meant for the visible one.
export function SessionCommandBridge() {
  const command = useCommand()
  const selected = useSelectedSessionKey()
  const route = useCurrentRoute()

  for (const kind of kinds) {
    command.register(kind, () => {
      // 离开会话路由后保留层仍挂着，选中键可能晚一拍清除；以路由为准，避免和草稿页的命令 id 同时生效。
      if (route().type !== "session") return []

      const entry = selectedSessionCommands(kind, selected())

      if (!entry) return []

      return entry.options().map((option) => ({
        ...option,
        onSelect: (source, input) => {
          if (selected() !== entry.key) return false

          return option.onSelect?.(source, input)
        },
      }))
    })
  }

  return null
}
