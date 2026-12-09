import { For, Show, createEffect, createMemo, createSignal, type Component } from "solid-js"
import { createStore } from "solid-js/store"
import { Portal } from "solid-js/web"
import { SelectionIndicator } from "@vulkara/ui/selection-indicator"
import { MenuScroll } from "@vulkara/ui/menu-scroll"
import { useLanguage } from "@/runtime/i18n/language"
import { usePlatform } from "@/runtime/platform/platform"
import { isMonospace, quoteFamily, systemFontFamilies, type FontOption } from "@/runtime/platform/fonts"
import "./font-picker.css"

let pickers = 0

/** One shared query: three pickers open in the same settings page, and the API answers once per permission. */
let families: Promise<string[]> | undefined

const loadFamilies = (listSystemFonts?: () => Promise<readonly string[]>) =>
  (families ??= systemFontFamilies(listSystemFonts))

/** The first row: no family chosen, which resolves to the role's built-in stack. */
const DEFAULT_FAMILY = ""

type PickerOption = FontOption & { label?: string }

/** A searchable list of font families: the trigger shows the current face and the panel previews each option. */
export const FontPicker: Component<{
  action: string
  label: string
  value: string
  family: string
  /** Code rows list monospace faces before the rest. */
  monospaceFirst?: boolean
  onSelect: (family: string) => void
}> = (props) => {
  const language = useLanguage()
  const platform = usePlatform()

  // SAFETY: the panel anchors one vertical edge at a time; place() writes a number to `top` or to `bottom` and
  // resets the other to undefined.
  const [state, setState] = createStore({
    open: false,
    query: "",
    active: 0,
    top: undefined as number | undefined,
    bottom: undefined as number | undefined,
    left: 0,
    width: 0,
    maxHeight: 320,
  })

  const [installed, setInstalled] = createSignal<string[]>()
  const listID = `font-picker-${++pickers}`
  let trigger: HTMLButtonElement | undefined
  let panel: HTMLDivElement | undefined
  let list: HTMLDivElement | undefined
  let scroller: HTMLDivElement | undefined
  let search: HTMLInputElement | undefined
  let requested = false

  // `system-ui` was the old picker's sentinel: the same "no family chosen" as an empty store.
  const currentFamily = () => {
    const value = props.value.trim()

    return value === "" || value === "system-ui" ? DEFAULT_FAMILY : value
  }

  const currentLabel = () =>
    currentFamily() === DEFAULT_FAMILY ? language.t("settings.appearance.font.default") : currentFamily()

  const available = createMemo<PickerOption[]>(() => {
    const selected = currentFamily()
    const options: PickerOption[] = (installed() ?? []).map((family) => ({ family, monospace: isMonospace(family) }))

    // A family chosen on another machine may not be installed here: keep it listed so it can be replaced.
    if (selected !== DEFAULT_FAMILY && !options.some((option) => option.family === selected)) {
      options.unshift({ family: selected, monospace: isMonospace(selected) })
    }

    const ordered = props.monospaceFirst
      ? [...options.filter((option) => option.monospace), ...options.filter((option) => !option.monospace)]
      : options

    const system: PickerOption = {
      family: DEFAULT_FAMILY,
      monospace: false,
      label: language.t("settings.appearance.font.default"),
    }

    return [system, ...ordered]
  })

  createEffect(() => {
    if (!state.open || installed() || requested) return

    requested = true
    loadFamilies(platform.listSystemFonts).then(setInstalled)
  })

  const options = createMemo(() => {
    const term = state.query.trim().toLowerCase()

    if (!term) return available()

    return available().filter((option) => `${option.label ?? ""} ${option.family}`.toLowerCase().includes(term))
  })

  const place = () => {
    if (!trigger) return

    const box = trigger.getBoundingClientRect()
    const margin = 8
    // The panel follows the trigger, but a short face name ("System") would leave a panel too narrow for the longer
    // families and their monospace badge, so it opens at a comfortable reading width and stops at the menu maximum.
    const maxWidth = Math.min(360, window.innerWidth - margin * 2)
    const width = Math.min(Math.max(box.width, 300), maxWidth)
    // The panel is wider than a short face name, so it grows from the trigger's end edge like the rows' selects do
    // (bottom-end) instead of starting at the trigger's start edge and sliding across the window.
    const anchor = getComputedStyle(trigger).direction === "rtl" ? box.left : box.right - width
    const left = Math.max(margin, Math.min(anchor, window.innerWidth - width - margin))
    const below = window.innerHeight - box.bottom - margin
    const above = box.top - margin

    if (below < 180 && above > below) {
      setState({
        top: undefined,
        bottom: window.innerHeight - box.top + 6,
        left,
        width,
        maxHeight: Math.min(320, above),
      })

      return
    }

    setState({
      top: box.bottom + 6,
      bottom: undefined,
      left,
      width,
      maxHeight: Math.min(320, below),
    })
  }

  const openPanel = () => {
    const family = currentFamily()
    const index = available().findIndex((option) => option.family === family)
    setState({
      query: "",
      active: index === -1 ? 0 : index,
      open: true,
    })
  }

  const close = (focus = true) => {
    setState({ open: false, query: "" })

    if (focus) trigger?.focus()
  }

  const choose = (option: FontOption) => {
    props.onSelect(option.family)
    close()
  }

  createEffect(() => {
    if (!state.open) return

    const index = state.active
    // Arrow keys can move the cursor past the visible rows, so keep the active row inside the viewport.
    queueMicrotask(() => {
      if (state.active !== index) return

      const option = list?.querySelector<HTMLElement>('[data-slot="font-picker-option"][data-active]')

      if (!option || !scroller) return

      const row = option.getBoundingClientRect()
      const viewport = scroller.getBoundingClientRect()

      if (row.top < viewport.top) scroller.scrollTop -= viewport.top - row.top
      else if (row.bottom > viewport.bottom) scroller.scrollTop += row.bottom - viewport.bottom
    })
  })

  createEffect(() => {
    if (!state.open) return

    place()
    const reposition = () => place()
    window.addEventListener("resize", reposition)
    window.addEventListener("scroll", reposition, true)
    queueMicrotask(() => search?.focus())

    const dismiss = (event: PointerEvent) => {
      const target = event.target

      if (!(target instanceof Node) || trigger?.contains(target) || panel?.contains(target)) return
      close(false)
    }

    document.addEventListener("pointerdown", dismiss, true)

    return () => {
      window.removeEventListener("resize", reposition)
      window.removeEventListener("scroll", reposition, true)
      document.removeEventListener("pointerdown", dismiss, true)
    }
  })

  const keydown = (event: KeyboardEvent) => {
    const items = options()

    if (event.key === "ArrowDown") {
      event.preventDefault()
      setState("active", (index) => (items.length ? (index + 1) % items.length : 0))

      return
    }

    if (event.key === "ArrowUp") {
      event.preventDefault()
      setState("active", (index) => (items.length ? (index - 1 + items.length) % items.length : 0))

      return
    }

    if (event.key === "Home") {
      event.preventDefault()
      setState("active", 0)

      return
    }

    if (event.key === "End") {
      event.preventDefault()
      setState("active", Math.max(0, items.length - 1))

      return
    }

    if (event.key === "Enter") {
      event.preventDefault()
      const option = items[state.active]

      if (option) choose(option)

      return
    }

    if (event.key === "Escape") {
      event.preventDefault()
      close()

      return
    }

    if (event.key === "Tab") close(false)
  }

  return (
    <>
      <button
        ref={trigger}
        type="button"
        data-component="font-picker"
        data-action={props.action}
        data-expanded={state.open ? "" : undefined}
        aria-haspopup="listbox"
        aria-expanded={state.open}
        aria-label={props.label}
        onClick={() => (state.open ? close() : openPanel())}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "Enter" && event.key !== " ") return
          event.preventDefault()
          openPanel()
        }}
      >
        <span data-slot="font-picker-value" style={{ "font-family": props.family }}>
          {currentLabel()}
        </span>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M11 9.5L8 6.5L5 9.5"
            stroke="currentColor"
            stroke-width="1"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </button>

      <Show when={state.open}>
        <Portal>
          <div
            ref={panel}
            data-slot="font-picker-panel"
            style={{
              top: state.top === undefined ? undefined : `${state.top}px`,
              bottom: state.bottom === undefined ? undefined : `${state.bottom}px`,
              left: `${state.left}px`,
              width: `${state.width}px`,
              "max-height": `${state.maxHeight}px`,
            }}
          >
            <input
              ref={search}
              data-slot="font-picker-search"
              role="combobox"
              aria-label={props.label}
              aria-expanded="true"
              aria-controls={listID}
              aria-activedescendant={options()[state.active] ? `${listID}-${state.active}` : undefined}
              aria-autocomplete="list"
              value={state.query}
              placeholder={language.t("common.search.placeholder")}
              spellcheck={false}
              autocorrect="off"
              autocomplete="off"
              autocapitalize="off"
              onInput={(event) => setState({ query: event.currentTarget.value, active: 0 })}
              onKeyDown={keydown}
            />

            <MenuScroll viewportRef={(element) => (scroller = element)}>
              <div ref={list} data-slot="font-picker-list" id={listID} role="listbox" aria-label={props.label}>
                <SelectionIndicator
                  container={() => list}
                  selector={'[data-slot="font-picker-option"][data-active]'}
                  attribute="data-active"
                />
                <For each={options()}>
                  {(option, index) => (
                    <div
                      id={`${listID}-${index()}`}
                      role="option"
                      aria-selected={option.family === currentFamily()}
                      data-slot="font-picker-option"
                      data-active={state.active === index() ? "" : undefined}
                      data-current={option.family === currentFamily() ? "" : undefined}
                      data-monospace={option.monospace ? "" : undefined}
                      style={{
                        "font-family": option.family === DEFAULT_FAMILY ? props.family : quoteFamily(option.family),
                      }}
                      onPointerDown={(event) => {
                        event.preventDefault()
                        choose(option)
                      }}
                      onPointerEnter={() => setState("active", index())}
                    >
                      <span data-slot="font-picker-option-name">{option.label ?? option.family}</span>
                      <Show when={option.monospace}>
                        <span data-slot="font-picker-badge">{language.t("settings.appearance.font.monospace")}</span>
                      </Show>
                      <Show when={option.family === currentFamily()}>
                        <svg
                          data-slot="font-picker-check"
                          width="14"
                          height="14"
                          viewBox="0 0 16 16"
                          fill="none"
                          aria-hidden="true"
                        >
                          <path
                            d="M3.53564 8.17857L6.39279 11.75L12.4642 4.25"
                            stroke="currentColor"
                            stroke-width="1"
                            stroke-linecap="round"
                            stroke-linejoin="round"
                          />
                        </svg>
                      </Show>
                    </div>
                  )}
                </For>
                <Show when={options().length === 0}>
                  <div data-slot="font-picker-empty">{language.t("palette.empty")}</div>
                </Show>
              </div>
            </MenuScroll>
          </div>
        </Portal>
      </Show>
    </>
  )
}
