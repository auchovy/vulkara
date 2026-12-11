import type { FleetMachine, FleetStatus, SessionInfo } from "@vulkara/client/promise"
import { Loader } from "@vulkara/ui/loader"
import { Icon } from "@vulkara/ui/icon"
import { createSignal, For, onCleanup, Show } from "solid-js"
import { Portal } from "solid-js/web"
import type { useLanguage } from "@/runtime/i18n/language"
import type { ServerConnection } from "@/runtime/server/registry"
import { sessionLabel } from "@/session/title"
import type { HomeSessionRecord } from "./records"

/** The row must travel this far before the press becomes a share drag; shorter presses stay clicks. */
const DRAG_THRESHOLD = 6

const PANEL_WIDTH = 248

const PANEL_GAP = 16

/** Below this much viewport height the panel stops following the pointer and pins to its top. */
const PANEL_RESERVE = 280

export type HomeSessionShareActions = {
  /** The experimental switch; a drag starts nothing while sharing is off. */
  readonly enabled: () => boolean
  readonly status: (server: ServerConnection.Key) => Promise<FleetStatus>
  readonly share: (
    server: ServerConnection.Key,
    session: SessionInfo,
    target: { readonly id: string; readonly name: string },
  ) => Promise<void>
}

type Phase = "idle" | "loading" | "ready" | "empty" | "unreachable"

export type HomeSessionShare = ReturnType<typeof createHomeSessionShare>

/**
 * Drag a session row onto another machine. The machine list is read once per drag from the server that owns the
 * session, so an offline server or an unreachable relay reads as an empty panel instead of a failed share.
 */
export function createHomeSessionShare(actions: HomeSessionShareActions) {
  const [active, setActive] = createSignal(false)
  const [phase, setPhase] = createSignal<Phase>("idle")
  const [machines, setMachines] = createSignal<FleetMachine[]>([])
  const [title, setTitle] = createSignal("")
  const [target, setTarget] = createSignal<string>()
  const [position, setPosition] = createSignal({ x: 0, y: 0 })
  // Every drag gets a generation: a status response that lands after the drop must not resurrect the panel.
  let generation = 0
  let teardown: (() => void) | undefined

  const end = () => {
    teardown?.()
    teardown = undefined
    generation++
    setActive(false)
    setPhase("idle")
    setMachines([])
    setTarget(undefined)
  }

  onCleanup(end)

  const begin = (event: PointerEvent, server: ServerConnection.Key, record: HomeSessionRecord) => {
    if (!actions.enabled() || event.button !== 0 || event.pointerType === "touch" || teardown) return
    const start = { x: event.clientX, y: event.clientY }
    let dragging = false
    let generationAtStart = 0

    const move = (next: PointerEvent) => {
      if (!dragging) {
        if (Math.abs(next.clientX - start.x) < DRAG_THRESHOLD && Math.abs(next.clientY - start.y) < DRAG_THRESHOLD)
          return
        dragging = true
        window.getSelection()?.removeAllRanges()
        generationAtStart = ++generation
        setTitle(sessionLabel(record.session))
        setPosition({ x: next.clientX, y: next.clientY })
        setActive(true)
        setPhase("loading")
        void actions.status(server).then(
          (status) => {
            if (generationAtStart !== generation) return
            const others = status.machines.filter((machine) => machine.online && machine.id !== status.machine.id)
            setMachines(others)
            setPhase(!status.reachable ? "unreachable" : others.length === 0 ? "empty" : "ready")
          },
          () => {
            if (generationAtStart === generation) setPhase("unreachable")
          },
        )

        return
      }

      setPosition({ x: next.clientX, y: next.clientY })
    }

    const up = () => {
      if (dragging) {
        const machine = machines().find((candidate) => candidate.id === target())
        end()

        // The click that follows a drag belongs to the gesture, not to opening the session.
        const swallow = (click: MouseEvent) => {
          click.preventDefault()
          click.stopPropagation()
        }

        window.addEventListener("click", swallow, { capture: true, once: true })
        setTimeout(() => window.removeEventListener("click", swallow, true), 250)

        if (machine) void actions.share(server, record.session, machine)

        return
      }

      end()
    }

    const key = (pressed: KeyboardEvent) => {
      if (pressed.key === "Escape") end()
    }

    const cancel = () => end()

    window.addEventListener("pointermove", move, true)
    window.addEventListener("pointerup", up, true)
    window.addEventListener("pointercancel", cancel, true)
    window.addEventListener("keydown", key, true)
    teardown = () => {
      window.removeEventListener("pointermove", move, true)
      window.removeEventListener("pointerup", up, true)
      window.removeEventListener("pointercancel", cancel, true)
      window.removeEventListener("keydown", key, true)
    }
  }

  return {
    active,
    phase,
    machines,
    title,
    target,
    position,
    setTarget,
    begin,
    cancel: end,
  }
}

export function HomeSessionShareOverlay(props: { share: HomeSessionShare; language: ReturnType<typeof useLanguage> }) {
  const left = () => Math.max(8, Math.min(props.share.position().x + PANEL_GAP, window.innerWidth - PANEL_WIDTH - 8))
  const top = () => Math.max(8, Math.min(props.share.position().y - 12, window.innerHeight - PANEL_RESERVE))

  return (
    <Show when={props.share.active()}>
      <Portal>
        <div
          data-component="home-session-share"
          role="group"
          aria-label={props.language.t("session.share.title")}
          class="fixed w-[248px] p-1.5"
          style={{ left: `${left()}px`, top: `${top()}px`, "z-index": "var(--layer-popover)" }}
        >
          <div data-slot="home-session-share-header" class="flex min-w-0 items-center gap-2 px-2 pt-1 pb-1.5">
            <Icon name="outline-share" class="size-4 shrink-0 text-v2-icon-icon-faint" />
            <div class="min-w-0 flex-1">
              <div class="truncate text-v2-text-text-base">{props.language.t("session.share.title")}</div>
              <div class="truncate text-v2-text-text-faint">{props.share.title()}</div>
            </div>
          </div>
          <Show when={props.share.phase() === "loading"}>
            <div data-slot="home-session-share-message" class="flex items-center gap-2 px-2 py-1.5">
              <Loader class="size-3.5 shrink-0" />
              <span>{props.language.t("session.share.loading")}</span>
            </div>
          </Show>
          <Show when={props.share.phase() === "empty"}>
            <div data-slot="home-session-share-message" class="px-2 py-1.5">
              {props.language.t("session.share.empty")}
            </div>
          </Show>
          <Show when={props.share.phase() === "unreachable"}>
            <div data-slot="home-session-share-message" class="px-2 py-1.5">
              {props.language.t("session.share.unreachable")}
            </div>
          </Show>
          <Show when={props.share.phase() === "ready"}>
            <div class="flex flex-col gap-px" role="list">
              <For each={props.share.machines()}>
                {(machine) => (
                  <div
                    role="listitem"
                    data-component="home-session-share-target"
                    data-targeted={props.share.target() === machine.id}
                    class="flex h-[30px] min-w-0 items-center gap-2 rounded-[var(--radius-md)] px-2"
                    onPointerEnter={() => props.share.setTarget(machine.id)}
                    onPointerLeave={() =>
                      props.share.setTarget((current) => (current === machine.id ? undefined : current))
                    }
                  >
                    <Icon name="monitor" class="size-4 shrink-0" />
                    <span class="truncate">{machine.name}</span>
                  </div>
                )}
              </For>
            </div>
          </Show>
        </div>
      </Portal>
    </Show>
  )
}
