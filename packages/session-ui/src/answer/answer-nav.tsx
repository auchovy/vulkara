import { For, Show, createEffect, createSignal } from "solid-js"
import { useI18n } from "@vulkara/ui/context/i18n"
import { prefersReducedMotion } from "@vulkara/ui/motion"
import "./answer-nav.css"

/** One prompt in the answer's right-side outline. */
export type AnswerNavItem = {
  readonly key: string
  readonly messageID: string
  readonly label: string
}

/**
 * The page's prompt outline. The page owns the projection and the scrollport, so it hands the host a small handle:
 * the host floats the outline beside the scrollport and forwards a click only after releasing follow.
 */
export type AnswerNavigator = {
  readonly items: () => readonly AnswerNavItem[]
  readonly active: () => string | undefined
  /** Free gutter between the content column and the scrollport's right edge, in px. */
  readonly room: () => number
  readonly navigate: (key: string) => void
}

const NAV_MAX_WIDTH = 208

/** Right inset (12px) plus the gap to the content column (8px); width is what remains of the gutter. */
const NAV_GUTTER = 20

/** Below this the card has no room to read a prompt, so the outline stays out of the way. */
const NAV_MIN_ROOM = 168

export function AnswerNav(props: {
  navigator: AnswerNavigator
  /** Height the composer covers at the bottom of the timeline, so the card ends above it. */
  bottomInset: number
  onSelect: (key: string) => void
}) {
  const i18n = useI18n()
  const nav = props.navigator
  const [list, setList] = createSignal<HTMLUListElement>()
  const [expanded, setExpanded] = createSignal(false)
  let element: HTMLElement | undefined

  const shown = () => nav.items().length >= 2 && nav.room() >= NAV_MIN_ROOM
  const width = () => Math.min(NAV_MAX_WIDTH, Math.max(0, nav.room() - NAV_GUTTER))

  // A long outline scrolls inside the card and follows the reader: the mark stays centered while the transcript
  // scrolls, so the column of ticks rolls along with it. Revealing on expansion only nudges the mark into view,
  // because the pointer is already resting on a row and the list should not slide out from under it.
  const revealActive = (center: boolean, smooth: boolean) => {
    const active = nav.active()
    const target = list()

    if (!active || !target) return
    const item = target.querySelector<HTMLElement>(`[data-nav-key="${CSS.escape(active)}"]`)

    if (!item) return
    const max = target.scrollHeight - target.clientHeight

    if (max <= 0) return
    const itemRect = item.getBoundingClientRect()
    const listRect = target.getBoundingClientRect()
    const top = itemRect.top - listRect.top + target.scrollTop

    const next = center
      ? Math.round(top + itemRect.height / 2 - target.clientHeight / 2)
      : itemRect.top < listRect.top
        ? Math.round(top - 8)
        : itemRect.bottom > listRect.bottom
          ? Math.round(top + itemRect.height - target.clientHeight + 8)
          : undefined

    if (next === undefined) return
    const clamped = Math.min(max, Math.max(0, next))

    if (Math.abs(clamped - target.scrollTop) < 1) return
    target.scrollTo({ top: clamped, behavior: smooth && !prefersReducedMotion() ? "smooth" : "auto" })
  }

  let lastActive: string | undefined
  let lastExpanded = false
  let lastShown = false

  createEffect(() => {
    const visible = shown()
    const active = nav.active()
    const open = expanded()

    list()
    // The first layout change (showing the outline, expanding the rows) moves every mark, so it reveals without
    // the smooth follow reserved for a reader scrolling the transcript.
    const layoutChanged = visible !== lastShown || open !== lastExpanded

    lastShown = visible
    lastExpanded = open

    if (!visible) {
      lastActive = active

      return
    }

    const activeChanged = active !== lastActive

    lastActive = active

    if (!activeChanged && !layoutChanged) return
    revealActive(activeChanged && !layoutChanged, activeChanged)
  })

  // A hidden outline cannot be hovered or focused, so it must not keep an open state for when it returns.
  createEffect(() => {
    if (!shown()) setExpanded(false)
  })

  return (
    <Show when={shown()}>
      <nav
        ref={(node) => {
          element = node
        }}
        data-component="answer-nav"
        data-expanded={expanded() || undefined}
        aria-label={i18n.t("ui.answer.nav.label")}
        style={{ "--answer-nav-width": `${width()}px`, "--answer-nav-inset": `${props.bottomInset}px` }}
        onPointerEnter={() => setExpanded(true)}
        onPointerLeave={() => setExpanded(false)}
        onFocusIn={() => setExpanded(true)}
        onFocusOut={(event) => {
          const next = event.relatedTarget

          if (next instanceof Node && event.currentTarget.contains(next)) return
          setExpanded(false)
        }}
        onTransitionEnd={(event) => {
          if (event.target === element && event.propertyName === "width") revealActive(false, true)
        }}
      >
        <ul ref={setList} data-slot="answer-nav-list" role="list">
          <For each={nav.items()}>
            {(item) => {
              const active = () => item.key === nav.active()

              return (
                <li>
                  <button
                    type="button"
                    data-slot="answer-nav-item"
                    data-nav-key={item.key}
                    data-active={active() || undefined}
                    aria-current={active() ? "location" : undefined}
                    title={item.label || undefined}
                    onClick={() => props.onSelect(item.key)}
                  >
                    <span data-slot="answer-nav-label">{item.label || i18n.t("ui.messageNav.newMessage")}</span>
                    <span data-slot="answer-nav-tick" aria-hidden="true" />
                  </button>
                </li>
              )
            }}
          </For>
        </ul>
      </nav>
    </Show>
  )
}
