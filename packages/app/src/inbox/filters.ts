import type { InboxItem } from "./model"
import { INBOX_FILTERS } from "@/shell/state/layout"

export { INBOX_FILTERS }

export const INBOX_KIND_ICONS = {
  approval: "check",
  question: "bubble-5",
  failure: "outline-hexagonal-warning",
  output: "terminal",
  result: "file-document",
} as const

/** Knowledge notices borrow the library mark, so a finished index never reads as a generic document. */
export function inboxItemIcon(item: InboxItem) {
  return item.source.type === "knowledge" ? "library" : INBOX_KIND_ICONS[item.kind]
}
