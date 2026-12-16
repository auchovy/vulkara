import { animate, motion, useMotionValue, type Transition } from "@kitlangton/solid-motion"
import {
  createContext,
  createEffect,
  createMemo,
  createSignal,
  mergeProps,
  onCleanup,
  onMount,
  Show,
  splitProps,
  useContext,
  type Accessor,
  type ComponentProps,
  type JSX,
  type ParentProps,
} from "solid-js"
import "./segmented-control.css"
import { prefersReducedMotion } from "../../motion"

type OnChange = (value: string | null) => void

export const SEGMENTED_CONTROL_SPRING: Transition = {
  type: "spring",
  visualDuration: 0.15,
  bounce: 0,
}

type SegmentedControlContextValue = {
  selected: Accessor<string | null>
  groupDisabled: Accessor<boolean>
  select: (value: string) => void
  clearIfAllowed: (value: string) => void
  consumeClick: () => boolean
  focusNext: (from: HTMLButtonElement, direction: 1 | -1) => void
  registerItem: (value: string, el: HTMLButtonElement) => () => void
}

const SegmentedControlContext = createContext<SegmentedControlContextValue>()

function useSegmentedControlContext() {
  const ctx = useContext(SegmentedControlContext)

  if (!ctx) throw new Error("SegmentedControlItem must be used inside SegmentedControl")

  return ctx
}

export type OffsetElement = {
  offsetLeft: number
  offsetWidth: number
  offsetParent: Element | OffsetElement | null
  getBoundingClientRect: () => { left: number }
}

function isOffsetElement(node: Element | OffsetElement | null): node is OffsetElement {
  return node !== null && "offsetLeft" in node && "offsetParent" in node
}

export function measureOffset(root: OffsetElement, button: OffsetElement) {
  let offset = 0
  let node: OffsetElement | null = button

  while (node && node !== root) {
    offset += node.offsetLeft
    node = isOffsetElement(node.offsetParent) ? node.offsetParent : null
  }

  if (node !== root) {
    offset = button.getBoundingClientRect().left - root.getBoundingClientRect().left
  }

  return { x: offset, width: button.offsetWidth }
}

export type SegmentedControlProps = Omit<ComponentProps<"div">, "onChange"> &
  ParentProps<{
    /** Selected value when controlled (including `null` when empty). Omit key for uncontrolled. */
    value?: string | null
    /** Initial value when uncontrolled. */
    defaultValue?: string
    onChange?: OnChange
    /** When true, clicking the active segment clears selection (`onChange(null)`). Default false. */
    allowDeselect?: boolean
    disabled?: boolean
    /** Motion transition for the active indicator pill. */
    transition?: Transition
    /** Control height: `normal` is 28px (default), `compact` is 24px for toolbars and settings rows. */
    size?: "normal" | "compact"
  }>

export function SegmentedControl(props: SegmentedControlProps) {
  const isControlled = createMemo(() => Object.hasOwn(props, "value"))
  const merged = mergeProps({ allowDeselect: false, disabled: false }, props)

  const [local, rest] = splitProps(merged, [
    "class",
    "classList",
    "children",
    "value",
    "defaultValue",
    "onChange",
    "allowDeselect",
    "disabled",
    "transition",
    "size",
    "onPointerDown",
    "ref",
  ])

  const [internal, setInternal] = createSignal<string | null>(local.defaultValue ?? null)
  const [layoutVersion, setLayoutVersion] = createSignal(0)
  const [ready, setReady] = createSignal(false)

  const selected = createMemo(() => (isControlled() ? (local.value ?? null) : internal()))

  const x = useMotionValue(0)
  const width = useMotionValue(0)
  const scaleX = useMotionValue(1)
  const scaleY = useMotionValue(1)

  let rootEl: HTMLDivElement | undefined
  let observer: ResizeObserver | undefined
  const items = new Map<string, HTMLButtonElement>()
  let target = { x: 0, width: 0 }
  let lastSelected: string | null = null
  let dragActive = false

  const syncIndicator = (shouldAnimate: boolean) => {
    const current = selected()
    const button = current !== null ? items.get(current) : undefined

    if (!rootEl || !button) {
      setReady(false)

      return
    }

    const next = measureOffset(rootEl, button)

    if (next.width === 0) return

    target = next

    if (dragActive) {
      if (prefersReducedMotion()) width.jump(next.width)
      else animate(width, next.width, local.transition ?? SEGMENTED_CONTROL_SPRING)

      return
    }

    if (!ready() || !shouldAnimate || prefersReducedMotion()) {
      x.jump(next.x)
      width.jump(next.width)
      scaleX.jump(1)
      scaleY.jump(1)
      setReady(true)

      return
    }

    const transition = local.transition ?? SEGMENTED_CONTROL_SPRING
    // Squash the pill for the slide, then let it rebound past resting size once it lands.
    scaleX.jump(0.84)
    scaleY.jump(0.94)
    const rebound: Transition = { type: "spring", visualDuration: 0.3, bounce: 0.45, delay: 0.1 }
    animate(x, next.x, transition)
    animate(width, next.width, transition)
    animate(scaleX, 1, rebound)
    animate(scaleY, 1, rebound)
  }

  onMount(() => {
    if (!("ResizeObserver" in globalThis)) return

    observer = new ResizeObserver(() => {
      const current = selected()
      const button = current !== null ? items.get(current) : undefined

      if (!rootEl || !button) return

      const next = measureOffset(rootEl, button)

      if (next.width === 0) return

      if (ready() && next.x === target.x && next.width === target.width) return

      syncIndicator(false)
    })

    if (rootEl) observer.observe(rootEl)

    items.forEach((button) => observer?.observe(button))
    onCleanup(() => observer?.disconnect())
  })

  createEffect(() => {
    const current = selected()
    layoutVersion()
    const shouldAnimate = ready() && lastSelected !== null && current !== null && current !== lastSelected
    lastSelected = current
    syncIndicator(shouldAnimate)
  })

  const setSelected = (next: string | null) => {
    if (!isControlled()) setInternal(next)
    local.onChange?.(next)
  }

  const select = (value: string) => {
    setSelected(value)
  }

  const clearIfAllowed = (value: string) => {
    if (!local.allowDeselect || selected() !== value) return
    setSelected(null)
  }

  let suppressClick = false
  let stopDrag: (() => void) | undefined

  onCleanup(() => stopDrag?.())

  const onPointerDown: JSX.EventHandler<HTMLDivElement, PointerEvent> = (e) => {
    const handler = local.onPointerDown

    if (handler instanceof Function) handler(e)
    else if (Array.isArray(handler)) handler[0](handler[1], e)

    if (e.defaultPrevented || local.disabled || e.button !== 0) return

    suppressClick = false
    const pointerId = e.pointerId
    const startX = e.clientX
    let dragging = false
    let pointerX = startX
    let position = x.get()
    let velocity = 0
    let raf = 0
    let frameTime = performance.now()

    const selectNearest = (clientX: number) => {
      let nearest: [string, HTMLButtonElement] | undefined
      let nearestDistance = Infinity

      for (const entry of items) {
        const [value, el] = entry
        if (el.disabled) continue

        const rect = el.getBoundingClientRect()
        const distance = Math.abs(clientX - (rect.left + rect.right) / 2)

        if (distance < nearestDistance) {
          nearestDistance = distance
          nearest = [value, el]
        }
      }

      if (nearest && selected() !== nearest[0]) select(nearest[0])
    }

    // While dragging the pill follows the pointer on a damped spring; its lag
    // and velocity squash it into a jelly that settles once the pointer rests.
    const tick = (now: number) => {
      if (!rootEl) return

      const dt = Math.min(32, Math.max(1, now - frameTime)) / 1000
      frameTime = now
      const rootRect = rootEl.getBoundingClientRect()
      const widthValue = width.get()
      const maxX = Math.max(0, rootRect.width - widthValue)
      const desired = Math.min(maxX, Math.max(0, pointerX - rootRect.left - widthValue / 2))

      if (prefersReducedMotion()) {
        position = desired
        velocity = 0
        x.jump(position)
        scaleX.jump(1)
        scaleY.jump(1)
      } else {
        velocity += ((desired - position) * 520 - velocity * 24) * dt
        position += velocity * dt

        if (position < 0) {
          position = 0
          velocity = 0
        } else if (position > maxX) {
          position = maxX
          velocity = 0
        }

        x.set(position)
        const lag = Math.abs(desired - position)
        const size = Math.max(widthValue, 1)
        const stretch = Math.min(0.22, (lag / size) * 0.65 + Math.min(0.08, (Math.abs(velocity) / size) * 0.045))
        scaleX.set(1 + stretch)
        scaleY.set(1 - stretch * 0.42)
      }

      raf = requestAnimationFrame(tick)
    }

    const settle = () => {
      dragActive = false
      const current = selected()
      const button = current !== null ? items.get(current) : undefined

      if (!rootEl || !button) return

      const next = measureOffset(rootEl, button)

      if (next.width === 0) return

      target = next

      if (prefersReducedMotion()) {
        x.jump(next.x)
        width.jump(next.width)
        scaleX.jump(1)
        scaleY.jump(1)

        return
      }

      const transition: Transition = { type: "spring", visualDuration: 0.28, bounce: 0.35 }
      const rebound: Transition = { type: "spring", visualDuration: 0.3, bounce: 0.45 }
      animate(x, next.x, transition)
      animate(width, next.width, transition)
      animate(scaleX, 1, rebound)
      animate(scaleY, 1, rebound)
    }

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return

      if (!dragging) {
        if (Math.abs(ev.clientX - startX) < 5) return
        dragging = true
        dragActive = true
        position = x.get()
        velocity = 0
        frameTime = performance.now()
        rootEl?.setPointerCapture(pointerId)
        raf = requestAnimationFrame(tick)
      }

      pointerX = ev.clientX
      selectNearest(ev.clientX)
    }

    const onEnd = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return
      stop()

      if (!dragging) return

      settle()
      suppressClick = true
      setTimeout(() => {
        suppressClick = false
      }, 0)
    }

    const stop = () => {
      cancelAnimationFrame(raf)
      dragActive = false
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onEnd)
      window.removeEventListener("pointercancel", onEnd)
      if (rootEl?.hasPointerCapture(pointerId)) rootEl.releasePointerCapture(pointerId)
      stopDrag = undefined
    }

    stopDrag?.()
    stopDrag = stop
    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", onEnd)
    window.addEventListener("pointercancel", onEnd)
  }

  const consumeClick = () => {
    if (!suppressClick) return false
    suppressClick = false

    return true
  }

  const focusNext = (from: HTMLButtonElement, direction: 1 | -1) => {
    const root = from.closest(`[data-slot="segmented-control-v2"]`)

    if (!root) return

    const buttons = Array.from(
      root.querySelectorAll<HTMLButtonElement>(`button[data-slot="segmented-control-v2-item"]`),
    ).filter((b) => !b.disabled)

    const i = buttons.indexOf(from)
    const next = buttons[i + direction]
    next?.focus()
  }

  const registerItem = (value: string, el: HTMLButtonElement) => {
    items.set(value, el)
    observer?.observe(el)
    setLayoutVersion((v) => v + 1)

    return () => {
      if (items.get(value) === el) items.delete(value)
      observer?.unobserve(el)
      setLayoutVersion((v) => v + 1)
    }
  }

  const ctx: SegmentedControlContextValue = {
    selected,
    groupDisabled: () => !!local.disabled,
    select,
    clearIfAllowed,
    consumeClick,
    focusNext,
    registerItem,
  }

  const assignRef = (el: HTMLDivElement) => {
    rootEl = el
    const r = local.ref

    if (r instanceof Function) r(el)
  }

  return (
    <SegmentedControlContext.Provider value={ctx}>
      <div
        {...rest}
        ref={assignRef}
        role="group"
        data-component="segmented-control-v2"
        data-slot="segmented-control-v2"
        data-ready={ready() ? "" : undefined}
        data-size={local.size === "compact" ? "compact" : undefined}
        onPointerDown={onPointerDown}
        classList={{
          ...local.classList,
          [local.class ?? ""]: !!local.class,
        }}
      >
        <Show when={ready() && selected() !== null}>
          <motion.span
            data-slot="segmented-control-v2-indicator"
            aria-hidden="true"
            style={{ x, width, scaleX, scaleY }}
          />
        </Show>
        {local.children}
      </div>
    </SegmentedControlContext.Provider>
  )
}

export type SegmentedControlItemProps = Omit<ComponentProps<"button">, "type" | "children"> &
  ParentProps<{
    value: string
    children: JSX.Element
  }>

function invokeButtonHandler<E extends Event>(
  handler: JSX.EventHandlerUnion<HTMLButtonElement, E> | undefined,
  e: Parameters<JSX.EventHandler<HTMLButtonElement, E>>[0],
) {
  if (handler instanceof Function) {
    handler(e)

    return
  }

  if (Array.isArray(handler)) {
    handler[0](handler[1], e)
  }
}

export function SegmentedControlItem(props: SegmentedControlItemProps) {
  const merged = mergeProps({ disabled: false }, props)

  const [local, rest] = splitProps(merged, [
    "class",
    "classList",
    "children",
    "value",
    "disabled",
    "onClick",
    "onKeyDown",
    "ref",
  ])

  const ctx = useSegmentedControlContext()

  let buttonEl: HTMLButtonElement | undefined
  createEffect(() => {
    if (!buttonEl) return
    const cleanup = ctx.registerItem(local.value, buttonEl)
    onCleanup(cleanup)
  })

  const pressed = createMemo(() => ctx.selected() === local.value)
  const disabled = createMemo(() => ctx.groupDisabled() || !!local.disabled)

  const onClick: JSX.EventHandlerUnion<HTMLButtonElement, MouseEvent> = (e) => {
    if (ctx.consumeClick()) return

    invokeButtonHandler(local.onClick, e)

    if (e.defaultPrevented || disabled()) return

    if (pressed()) {
      ctx.clearIfAllowed(local.value)

      return
    }

    ctx.select(local.value)
  }

  const onKeyDown: JSX.EventHandlerUnion<HTMLButtonElement, KeyboardEvent> = (e) => {
    invokeButtonHandler(local.onKeyDown, e)

    if (e.defaultPrevented || disabled()) return

    const t = e.currentTarget
    const horizontal = t.closest(`[data-slot="segmented-control-v2"]`)?.matches(":dir(rtl)") ? -1 : 1

    if (e.key === "ArrowRight") {
      e.preventDefault()
      ctx.focusNext(t, horizontal)

      return
    }

    if (e.key === "ArrowLeft") {
      e.preventDefault()
      ctx.focusNext(t, horizontal === 1 ? -1 : 1)

      return
    }

    if (e.key === "Home") {
      e.preventDefault()
      const root = t.closest(`[data-slot="segmented-control-v2"]`)

      const first = root?.querySelector<HTMLButtonElement>(
        `button[data-slot="segmented-control-v2-item"]:not(:disabled)`,
      )

      first?.focus()

      return
    }

    if (e.key === "End") {
      e.preventDefault()
      const root = t.closest(`[data-slot="segmented-control-v2"]`)

      const buttons = root?.querySelectorAll<HTMLButtonElement>(
        `button[data-slot="segmented-control-v2-item"]:not(:disabled)`,
      )

      const last = buttons?.[buttons.length - 1]
      last?.focus()
    }
  }

  const assignRef = (el: HTMLButtonElement) => {
    buttonEl = el
    const r = local.ref

    if (r instanceof Function) r(el)
  }

  return (
    <button
      {...rest}
      ref={assignRef}
      type="button"
      data-slot="segmented-control-v2-item"
      data-pressed={pressed() ? "" : undefined}
      aria-pressed={pressed()}
      disabled={disabled()}
      classList={{
        ...local.classList,
        [local.class ?? ""]: !!local.class,
      }}
      onClick={onClick}
      onKeyDown={onKeyDown}
    >
      <span data-slot="segmented-control-v2-item-label">{local.children}</span>
    </button>
  )
}
