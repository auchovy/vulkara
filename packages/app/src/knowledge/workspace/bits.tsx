import { Icon } from "@vulkara/ui/icon"
import { createMemo, For, Show, type ComponentProps } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import type { KnowledgeFileStatus } from "../store"

/** Every icon the workspace may name, taken from the one icon set the app ships. */
export type IconName = ComponentProps<typeof Icon>["name"]

/** Tab stays inside the book; Escape and the scrim own dismissal. */
export function trapModalTab(event: KeyboardEvent, node: HTMLElement | undefined) {
  if (event.key !== "Tab" || !node) return

  const focusable = [
    ...node.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ]

  const first = focusable[0]
  const last = focusable[focusable.length - 1]

  if (!first || !last) return

  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault()
    last.focus()

    return
  }

  if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first.focus()
  }
}

/** Page numbers for a contents list that cannot hold every chapter: first, last, the current window, and gaps. */
export function Pager(props: { page: number; count: number; onPage: (page: number) => void }) {
  const language = useLanguage()
  const items = createMemo(() => pagerItems(props.page, props.count))

  return (
    <Show when={props.count > 1}>
      <nav class="kb-pager" aria-label={language.t("knowledge.workspace.pager.label")}>
        <For each={items()}>
          {(item) => (
            <Show
              when={item > 0}
              fallback={
                <span class="kb-pager-gap" aria-hidden="true">
                  …
                </span>
              }
            >
              <button
                type="button"
                aria-current={item === props.page ? "page" : undefined}
                aria-label={language.t("knowledge.workspace.pager.page", { page: item })}
                onClick={() => props.onPage(item)}
              >
                {item}
              </button>
            </Show>
          )}
        </For>
      </nav>
    </Show>
  )
}

/** 0 marks an omitted run between two page numbers. */
function pagerItems(page: number, count: number) {
  if (count <= 7) return Array.from({ length: count }, (_, index) => index + 1)

  const numbers = [...new Set([1, page - 1, page, page + 1, count])]
    .filter((item) => item >= 1 && item <= count)
    .sort((left, right) => left - right)

  return numbers.flatMap((item, index) => {
    const previous = numbers[index - 1]

    return previous !== undefined && item - previous > 1 ? [0, item] : [item]
  })
}

/** Four cover tones; a library keeps the same spine colour across visits. */
export function libraryTone(name: string) {
  let hash = 7

  for (let index = 0; index < name.length; index += 1) {
    hash = (hash * 31 + name.charCodeAt(index)) | 0
  }

  return Math.abs(hash) % 4
}

/** A failed chapter carries the one warning the contents list shows. */
export function fileState(status: KnowledgeFileStatus) {
  if (status === "failed") return "flag"

  if (status === "ready") return "ready"

  return "busy"
}
