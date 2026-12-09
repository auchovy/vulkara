import { useCommand } from "@/shell/commands/command"
import { useSelectedSessionKey } from "@/session/route-view-cache"
import { selectedSessionCommands, type SessionCommandKind } from "./session-command-registry"

const kinds = ["session", "composer"] as const satisfies readonly SessionCommandKind[]

// The only owner of the session and composer command keys. Every cached session view publishes its
// options elsewhere; this reads the one the route selected, so a detached view can never answer a
// command meant for the visible one.
export function SessionCommandBridge() {
  const command = useCommand()
  const selected = useSelectedSessionKey()

  for (const kind of kinds) {
    command.register(kind, () => {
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
