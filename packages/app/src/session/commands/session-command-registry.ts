import { createSignal } from "solid-js"
import type { CommandOption } from "@/shell/commands/command"

export type SessionCommandKind = "session" | "composer"

export type PublishedSessionCommands = {
  key: string
  kind: SessionCommandKind
  options: () => CommandOption[]
}

const [published, setPublished] = createSignal<PublishedSessionCommands[]>([])

/** Publishes one view's commands. The cleanup withdraws them when the view is disposed. */
export function publishSessionCommands(entry: PublishedSessionCommands) {
  setPublished((list) => [entry, ...list.filter((item) => item !== entry)])

  return () => setPublished((list) => list.filter((item) => item !== entry))
}

/** The commands of the view selected on the route, if that view published them. */
export function selectedSessionCommands(kind: SessionCommandKind, key: string | undefined) {
  if (!key) return undefined

  return published().find((entry) => entry.kind === kind && entry.key === key)
}
