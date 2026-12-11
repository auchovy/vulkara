import type { FleetMachine } from "@vulkara/client/promise"

/** What the panel knows about the other machines at a given moment. */
export type ShareMachines =
  | { readonly type: "loading" }
  | { readonly type: "ready"; readonly machines: ReadonlyArray<FleetMachine>; readonly target: string | undefined }
  | { readonly type: "empty" }
  | { readonly type: "unreachable" }

/**
 * The machine list a sidebar drag opens once its pointer leaves the column. The panel belongs to the drag that
 * opened it: it appears where that drag left the column and closes when the drag ends or the pointer comes back.
 */
export type SessionSharePanel =
  | { readonly type: "off" }
  | {
      readonly type: "open"
      /** Which drag opened the panel; an answer that arrives for an older drag is ignored. */
      readonly attempt: number
      readonly title: string
      /** The point just outside the column, so the panel opens beside the pointer rather than under it. */
      readonly anchor: { readonly x: number; readonly y: number }
      readonly machines: ShareMachines
    }

export type SessionShareEvent =
  | {
      readonly type: "open"
      readonly attempt: number
      readonly title: string
      readonly anchor: { readonly x: number; readonly y: number }
    }
  | {
      readonly type: "listed"
      readonly attempt: number
      readonly reachable: boolean
      readonly machines: ReadonlyArray<FleetMachine>
      readonly self: string
    }
  | { readonly type: "failed"; readonly attempt: number }
  | { readonly type: "hover"; readonly target: string | undefined }
  | { readonly type: "close" }

export const closed: SessionSharePanel = { type: "off" }

export function transition(state: SessionSharePanel, event: SessionShareEvent): SessionSharePanel {
  if (event.type === "close") return state.type === "off" ? state : closed

  if (event.type === "open")
    return {
      type: "open",
      attempt: event.attempt,
      title: event.title,
      anchor: event.anchor,
      machines: { type: "loading" },
    }

  if (state.type !== "open") return state

  if (event.type === "hover") {
    const machines = state.machines

    if (machines.type !== "ready" || machines.target === event.target) return state

    return { ...state, machines: { ...machines, target: event.target } }
  }

  if (state.attempt !== event.attempt) return state

  if (event.type === "failed") return { ...state, machines: { type: "unreachable" } }

  if (!event.reachable) return { ...state, machines: { type: "unreachable" } }

  // This machine already holds the session, and an offline peer would only hold a pending package.
  const machines = event.machines.filter((machine) => machine.online && machine.id !== event.self)

  return {
    ...state,
    machines: machines.length === 0 ? { type: "empty" } : { type: "ready", machines, target: undefined },
  }
}
