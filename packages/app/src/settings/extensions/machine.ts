import type { ExtensionDraft } from "./draft"

/**
 * The add-extension dialog's lifecycle: editing the form, one save in flight, the saved form while it closes, and
 * closed. Only `editing` accepts input or starts another save, so a second Enter cannot submit twice.
 */
export type AddExtensionState =
  | {
      readonly type: "editing"
      readonly attempt: number
      readonly draft: ExtensionDraft
      readonly error?: string
    }
  | { readonly type: "saving"; readonly attempt: number; readonly draft: ExtensionDraft }
  | { readonly type: "saved"; readonly attempt: number; readonly draft: ExtensionDraft }
  | { readonly type: "closed" }

export type AddExtensionEvent =
  | { readonly type: "draft.changed"; readonly patch: Partial<ExtensionDraft> }
  | { readonly type: "submit.requested" }
  | { readonly type: "submit.succeeded"; readonly attempt: number }
  | { readonly type: "submit.failed"; readonly attempt: number; readonly message: string }
  | { readonly type: "close" }

const closed: AddExtensionState = { type: "closed" }

export function open(draft: ExtensionDraft): AddExtensionState {
  return { type: "editing", attempt: 0, draft }
}

export function transition(state: AddExtensionState, event: AddExtensionEvent): AddExtensionState {
  switch (event.type) {
    case "draft.changed":
      if (state.type !== "editing") return state

      return { ...state, draft: { ...state.draft, ...event.patch }, error: undefined }
    case "submit.requested":
      if (state.type !== "editing") return state

      return { type: "saving", attempt: state.attempt + 1, draft: state.draft }
    case "submit.succeeded":
      if (state.type !== "saving" || state.attempt !== event.attempt) return state

      return { type: "saved", attempt: state.attempt, draft: state.draft }
    case "submit.failed":
      if (state.type !== "saving" || state.attempt !== event.attempt) return state

      return { type: "editing", attempt: state.attempt, draft: state.draft, error: event.message }
    case "close":
      return closed
  }
}

export function busy(state: AddExtensionState) {
  return state.type === "saving"
}

export function draftOf(state: AddExtensionState) {
  return state.type === "closed" ? undefined : state.draft
}

export function errorOf(state: AddExtensionState) {
  return state.type === "editing" ? state.error : undefined
}
