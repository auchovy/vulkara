import { Icon } from "@vulkara/ui/icon"
import { Loader } from "@vulkara/ui/loader"
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { useWorkspace } from "./context"
import { transition, visibleHits, type SearchState } from "./search-machine"
import type { SearchHit } from "./data"

const DEBOUNCE_MS = 260

/**
 * Search runs against the same server index Agents retrieve from, and keeps the shelf's language:
 * ruled typographic rows grouped by book instead of a card list.
 */
export function SearchView() {
  const ws = useWorkspace()
  const language = useLanguage()

  const [state, setState] = createSignal<SearchState>({ status: "idle" })

  let attempt = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let input!: HTMLInputElement

  const hits = createMemo(() => visibleHits(state()))

  const groups = createMemo(() => {
    const grouped = new Map<string, { name: string; hits: SearchHit[] }>()

    for (const hit of hits()) {
      const group = grouped.get(hit.libraryID) ?? { name: hit.libraryName, hits: [] }

      group.hits.push(hit)
      grouped.set(hit.libraryID, group)
    }

    return [...grouped.values()]
  })

  const failureMessage = () => {
    const current = state()

    return current.status === "failed" ? current.message : ""
  }

  const elapsed = () => {
    const current = state()

    return current.status === "ready" ? current.elapsed : 0
  }

  const run = async (query: string) => {
    const current = ++attempt

    setState((state) => transition(state, { type: "query.submitted", query, attempt: current }))

    const started = Date.now()

    try {
      const found = await ws.data.search(query)

      setState((state) =>
        transition(state, { type: "query.completed", attempt: current, hits: found, elapsed: Date.now() - started }),
      )
    } catch (error) {
      setState((state) =>
        transition(state, {
          type: "query.failed",
          attempt: current,
          message: error instanceof Error ? error.message : String(error),
        }),
      )
    }
  }

  createEffect(() => {
    const query = ws.ui.store.searchQuery.trim()

    if (timer) clearTimeout(timer)

    if (!query) {
      attempt += 1
      setState((state) => transition(state, { type: "query.cleared" }))

      return
    }

    timer = setTimeout(() => void run(query), DEBOUNCE_MS)
  })

  onCleanup(() => {
    if (timer) clearTimeout(timer)
  })

  onMount(() => input.focus())

  createEffect(() => {
    // The shortcut reopens search on an already visible view, so focus is an explicit event.
    ws.ui.store.searchFocused
    input?.focus()
  })

  const openHit = async (hit: SearchHit) => {
    await ws.data.refreshLibrary().catch(() => undefined)
    ws.openLibrary(hit.libraryID)
    ws.openDocument(hit.libraryID, hit.path)
  }

  const clear = () => {
    ws.ui.setStore("searchQuery", "")
    input?.focus()
  }

  return (
    <div class="kb-search-page">
      <header class="kb-topbar">
        <div class="kb-crumb">
          <b>{language.t("knowledge.workspace.title")}</b>
          <span>{language.t("knowledge.workspace.search.title")}</span>
        </div>
        <div class="kb-topbar-actions">
          <button class="kb-back" type="button" onClick={() => ws.ui.go("libraries")}>
            <Icon name="outline-arrow-left" />
            {language.t("knowledge.workspace.shelf.title")}
          </button>
        </div>
      </header>

      <main class="kb-shelf-scroll" data-scrollable>
        <div class="kb-shelf-inner kb-search-inner">
          <h1 class="kb-shelf-title">{language.t("knowledge.workspace.search.heading")}</h1>

          <label class="kb-search-line">
            <Icon name="magnifying-glass" />
            <input
              ref={input}
              type="search"
              placeholder={language.t("knowledge.workspace.search.placeholder")}
              aria-label={language.t("knowledge.workspace.search.placeholder")}
              autocomplete="off"
              spellcheck={false}
              value={ws.ui.store.searchQuery}
              onInput={(event) => ws.ui.setStore("searchQuery", event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void run(ws.ui.store.searchQuery.trim())
              }}
            />
            <Show when={ws.ui.store.searchQuery}>
              <button
                class="kb-icon-only"
                type="button"
                aria-label={language.t("knowledge.workspace.search.clear")}
                onClick={clear}
              >
                <Icon name="close" />
              </button>
            </Show>
          </label>

          <div class="kb-search-meta">
            <Show
              when={ws.ui.store.searchQuery.trim()}
              fallback={<span>{language.t("knowledge.workspace.search.idle")}</span>}
            >
              <span>{language.t("knowledge.workspace.search.found", { count: hits().length })}</span>
              <Show when={state().status !== "searching"}>
                <span class="kb-bar" aria-hidden="true" />
                <span>
                  {language.t("knowledge.workspace.search.elapsed", { ms: elapsed() })}
                </span>
              </Show>
            </Show>
          </div>

          <Show
            when={state().status !== "idle"}
            fallback={
              <div class="kb-search-state">
                <p>{language.t("knowledge.workspace.search.empty.title")}</p>
                <p class="kb-quiet">{language.t("knowledge.workspace.search.empty.hint")}</p>
              </div>
            }
          >
            <Show
              when={state().status !== "searching"}
              fallback={
                <div class="kb-search-state" role="status">
                  <Loader class="kb-import-spin" />
                  <span>{language.t("knowledge.workspace.search.searching")}</span>
                </div>
              }
            >
              <Show
                when={state().status !== "failed"}
                fallback={
                  <div class="kb-search-state">
                    <p>{language.t("knowledge.workspace.search.failed.title")}</p>
                    <p class="kb-quiet">{failureMessage()}</p>
                    <button class="kb-back" type="button" onClick={() => void run(ws.ui.store.searchQuery)}>
                      {language.t("knowledge.workspace.search.retry")}
                    </button>
                  </div>
                }
              >
                <Show
                  when={groups().length > 0}
                  fallback={
                    <div class="kb-search-state">
                      <p>
                        {language.t("knowledge.workspace.search.none.title", {
                          query: ws.ui.store.searchQuery.trim(),
                        })}
                      </p>
                      <p class="kb-quiet">{language.t("knowledge.workspace.search.none.hint")}</p>
                    </div>
                  }
                >
                  <For each={groups()}>
                    {(group) => (
                      <section class="kb-result-group">
                        <h2 class="kb-result-lib">
                          {group.name}
                          <span class="kb-num">{group.hits.length}</span>
                        </h2>
                        <For each={group.hits}>
                          {(hit) => (
                            <button class="kb-result" type="button" onClick={() => void openHit(hit)}>
                              <span class="kb-result-head">
                                <span class="kb-result-name">{hit.name}</span>
                                <span class="kb-result-part">
                                  {language.t("knowledge.workspace.search.part", { ordinal: hit.ordinal + 1 })}
                                </span>
                              </span>
                              <span class="kb-result-text">
                                <Highlight text={hit.text} query={ws.ui.store.searchQuery} />
                              </span>
                            </button>
                          )}
                        </For>
                      </section>
                    )}
                  </For>
                </Show>
              </Show>
            </Show>
          </Show>
        </div>
      </main>
    </div>
  )
}

/** The query stays visible inside the passage that matched. */
function Highlight(props: { text: string; query: string }) {
  const pieces = createMemo(() => {
    const query = props.query.trim()

    if (!query) return [{ text: props.text, match: false }]

    const lower = props.text.toLocaleLowerCase()
    const needle = query.toLocaleLowerCase()
    const parts: Array<{ text: string; match: boolean }> = []
    let at = 0

    while (at < props.text.length) {
      const found = lower.indexOf(needle, at)

      if (found === -1) {
        parts.push({ text: props.text.slice(at), match: false })
        break
      }

      if (found > at) parts.push({ text: props.text.slice(at, found), match: false })
      parts.push({ text: props.text.slice(found, found + needle.length), match: true })
      at = found + needle.length
    }

    return parts
  })

  return (
    <For each={pieces()}>
      {(piece) => (
        <Show when={piece.match} fallback={<>{piece.text}</>}>
          <mark>{piece.text}</mark>
        </Show>
      )}
    </For>
  )
}
