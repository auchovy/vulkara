import { For, Show } from "solid-js"
import { useI18n } from "@vulkara/ui/context/i18n"
import { Markdown } from "../components/markdown"
import type { MemoryItem } from "./memory-items"

function scopeLabel(i18n: ReturnType<typeof useI18n>, scope: string | undefined) {
  if (scope === "global") return i18n.t("ui.answer.memory.global")
  return i18n.t("ui.answer.memory.project")
}

/**
 * A memory step opens onto the memories themselves. Each one is a small document rather than a log line: the
 * scope names what it is, the trigger words that pull it in sit beside it, the body is prose, and the tags close
 * it. The generic input/output card stays for tools that only have text.
 */
export function MemoryCard(props: { items: readonly MemoryItem[]; cacheKey: string }) {
  const i18n = useI18n()

  return (
    <section data-slot="answer-memory-card" class="mt-1 ms-[30px] flex flex-col gap-2">
      <For each={props.items}>
        {(entry, index) => (
          <article data-slot="answer-memory-entry">
            <header data-slot="answer-memory-head">
              <span data-slot="answer-memory-scope">{scopeLabel(i18n, entry.scope)}</span>
              <Show when={entry.triggers.length > 0}>
                <span data-slot="answer-memory-triggers">
                  <span data-slot="answer-memory-label">{i18n.t("ui.answer.memory.trigger")}</span>
                  <For each={entry.triggers}>
                    {(trigger) => <code data-slot="answer-memory-trigger">{trigger}</code>}
                  </For>
                </span>
              </Show>
            </header>
            <Markdown
              text={entry.text}
              cacheKey={`${props.cacheKey}:memory:${index()}`}
              class="answer-markdown answer-memory-text"
            />
            <Show when={entry.tags.length > 0}>
              <footer data-slot="answer-memory-tags">
                <For each={entry.tags}>{(tag) => <span data-slot="answer-memory-tag">{tag}</span>}</For>
              </footer>
            </Show>
          </article>
        )}
      </For>
      <Show when={props.items.length === 0}>
        <span data-slot="answer-memory-empty">{i18n.t("ui.answer.memory.empty")}</span>
      </Show>
    </section>
  )
}
