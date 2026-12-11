import { Icon } from "@vulkara/ui/icon"
import { Loader } from "@vulkara/ui/loader"
import type { FleetMachine } from "@vulkara/client/promise"
import { createSignal, For, Show } from "solid-js"
import { Portal } from "solid-js/web"
import type { useLanguage } from "@/runtime/i18n/language"
import { sessionLabel } from "@/session/title"
import type { InboxEntry } from "@/shell/titlebar/inbox-model"
import { closed, transition, type SessionSharePanel } from "./session-share-machine"

/** The panel opens this far beside the pointer, so a drag that leaves the column never releases over a machine. */
const PANEL_GAP = 20

const PANEL_WIDTH = 248

/** Below this much viewport height the panel stops following the pointer and pins to the top. */
const PANEL_RESERVE = 300

/**
 * The machine list a sidebar drag offers. It is driven by the pointer the sortable drag already reports, so a row
 * dropped back inside the column still reorders exactly as before.
 */
export function createSessionShare(input: { readonly enabled: () => boolean }) {
  const [panel, setPanel] = createSignal<SessionSharePanel>(closed)
  let attempt = 0

  const open = (entry: InboxEntry, anchor: { readonly x: number; readonly y: number }) => {
    if (!input.enabled()) return

    const current = ++attempt

    setPanel((state) =>
      transition(state, { type: "open", attempt: current, title: sessionLabel(entry.session), anchor }),
    )

    void entry.ctx.sdk.api.experimental.fleet.status().then(
      (status) =>
        setPanel((state) =>
          transition(state, {
            type: "listed",
            attempt: current,
            reachable: status.reachable,
            machines: status.machines,
            self: status.machine.id,
          }),
        ),
      () => setPanel((state) => transition(state, { type: "failed", attempt: current })),
    )
  }

  const close = () => {
    if (panel().type === "off") return

    attempt += 1
    setPanel(closed)
  }

  const hover = (target: string | undefined) => setPanel((state) => transition(state, { type: "hover", target }))

  /**
   * The machine row under the pointer. The carried row is a picture and the panel sits above it, so a hit test is
   * what the pointer actually points at; the row's own id is the only target the panel accepts.
   */
  const hoverAt = (point: { readonly x: number; readonly y: number }) => {
    const row = document.elementFromPoint(point.x, point.y)?.closest("[data-machine-id]")
    hover(row?.getAttribute("data-machine-id") ?? undefined)
  }

  const target = (): FleetMachine | undefined => {
    const state = panel()

    if (state.type !== "open" || state.machines.type !== "ready") return undefined

    const id = state.machines.target

    return id === undefined ? undefined : state.machines.machines.find((machine) => machine.id === id)
  }

  return { panel, open, close, hoverAt, target }
}

export type SessionShare = ReturnType<typeof createSessionShare>

export function SessionShareOverlay(props: {
  panel: SessionSharePanel
  language: ReturnType<typeof useLanguage>
}) {
  const open = () => (props.panel.type === "open" ? props.panel : undefined)

  const list = () => {
    const state = props.panel

    return state.type === "open" && state.machines.type === "ready" ? state.machines : undefined
  }

  return (
    <Show when={open()}>
      {(panel) => {
        const left = () => Math.min(panel().anchor.x + PANEL_GAP, window.innerWidth - PANEL_WIDTH - 8)
        const top = () => Math.max(8, Math.min(panel().anchor.y - 24, window.innerHeight - PANEL_RESERVE))

        return (
          <Portal>
            <div
              data-slot="replica-session-share"
              role="group"
              aria-label={props.language.t("session.share.title")}
              class="fixed w-[248px] p-1.5"
              style={{ left: `${left()}px`, top: `${top()}px` }}
            >
              <div data-slot="replica-session-share-header" class="flex min-w-0 items-center gap-2 px-2 pt-1 pb-1.5">
                <Icon name="outline-share" class="size-4 shrink-0 text-v2-icon-icon-faint" />
                <div class="min-w-0 flex-1">
                  <div class="truncate font-medium text-v2-text-text-base">
                    {props.language.t("session.share.title")}
                  </div>
                  <div class="truncate text-v2-text-text-faint">{panel().title}</div>
                </div>
              </div>
              <Show when={panel().machines.type === "loading"}>
                <div data-slot="replica-session-share-message" class="flex items-center gap-2 px-2 py-1.5">
                  <Loader class="size-3.5 shrink-0" />
                  <span>{props.language.t("session.share.loading")}</span>
                </div>
              </Show>
              <Show when={panel().machines.type === "empty"}>
                <div data-slot="replica-session-share-message" class="px-2 py-1.5">
                  {props.language.t("session.share.empty")}
                </div>
              </Show>
              <Show when={panel().machines.type === "unreachable"}>
                <div data-slot="replica-session-share-message" class="px-2 py-1.5">
                  {props.language.t("session.share.unreachable")}
                </div>
              </Show>
              <Show when={list()}>
                {(machines) => (
                  <>
                    <div data-slot="replica-session-share-hint" class="px-2 pb-1">
                      {props.language.t("session.share.drop")}
                    </div>
                    <div class="flex flex-col gap-px" role="list">
                      <For each={machines().machines}>
                        {(machine) => (
                          <div
                            role="listitem"
                            data-slot="replica-session-share-target"
                            data-machine-id={machine.id}
                            data-targeted={machines().target === machine.id ? "true" : undefined}
                            class="flex h-[30px] min-w-0 items-center gap-2 rounded-[var(--radius-md)] px-2"
                          >
                            <Icon name="monitor" class="size-4 shrink-0" />
                            <span class="truncate">{machine.name}</span>
                          </div>
                        )}
                      </For>
                    </div>
                  </>
                )}
              </Show>
            </div>
          </Portal>
        )
      }}
    </Show>
  )
}
