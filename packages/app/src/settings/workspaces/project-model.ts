import { getFilename } from "@vulkara/util/path"
import { createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { useServer } from "@/runtime/server/current"
import { useLanguage } from "@/runtime/i18n/language"
import type { LocalProject } from "@/shell/state/layout"
import type { ServerConnection } from "@/runtime/server/registry"
import { showToast } from "@/shell/notifications/toast"
import { projectSettingsKey, useSettings } from "@/settings/model"
import { useSettingsSurface } from "@/settings/surface"
import {
  projectSaveBusy,
  projectSaveMessage,
  projectSaveStatus,
  projectSaveTransition,
  type ProjectDraft,
  type ProjectSaveEffect,
  type ProjectSaveEvent,
  type ProjectSavePatch,
  type ProjectSaveState,
} from "./project-save-machine"

// The page edits a draft; one project write carries every changed field, so the server sees one update per save
// instead of one per blurred field. The machine owns the phase, and this module only turns its effects into calls.
export function createEditProjectModel(props: { project: LocalProject; server: ServerConnection.Any }) {
  const language = useLanguage()
  const serverCtx = useServer().ctx
  const surface = useSettingsSurface()
  const settings = useSettings()
  const folderName = createMemo(() => getFilename(props.project.worktree))
  const defaultName = createMemo(() => props.project.name || folderName())
  const autoApproveKey = () => projectSettingsKey(serverCtx.sdk.scope, props.project.id)

  const saved: ProjectDraft = {
    name: props.project.name?.trim() ?? "",
    prompt: props.project.prompt?.trim() ?? "",
    startup: props.project.commands?.start?.trim() ?? "",
    path: props.project.worktree,
    autoApprove: settings.permissions.autoApproveOverride(autoApproveKey()),
  }

  const [state, setState] = createSignal<ProjectSaveState>({
    type: "editing",
    draft: { ...saved, name: defaultName() },
    saved,
    attempt: 0,
  })

  let noticeTimer: ReturnType<typeof setTimeout> | undefined

  // A name equal to the folder is stored as no override at all, so the field may show the folder name it
  // follows. Comparing against both the drafted and the saved folder keeps that true across a path change:
  // a name left on the default is not pinned to the old folder when the project moves.
  const normalize = (draft: ProjectDraft, savedPath: string): ProjectDraft => {
    const name = draft.name.trim()

    return {
      name: name === getFilename(draft.path) || name === getFilename(savedPath) ? "" : name,
      prompt: draft.prompt.trim(),
      startup: draft.startup.trim(),
      path: draft.path.trim(),
      autoApprove: draft.autoApprove,
    }
  }

  const changes = (draft: ProjectDraft, previous: ProjectDraft): ProjectSavePatch => {
    const next = normalize(draft, previous.path)
    const patch: ProjectSavePatch = {}

    if (next.name !== previous.name) patch.name = next.name

    if (next.prompt !== previous.prompt) patch.prompt = next.prompt

    if (next.startup !== previous.startup) patch.commands = { start: next.startup }

    if (next.path !== previous.path) patch.canonical = next.path

    if (next.autoApprove !== previous.autoApprove) patch.autoApprove = next.autoApprove

    return patch
  }

  const persist = async (effect: ProjectSaveEffect) => {
    // The write blocks further edits, so the baseline the draft was compared against is still the saved one.
    const previous = state().saved

    try {
      // The auto-accept override is a local setting; the rest is the server's project record. One Save still writes
      // both, so the page never shows a field that a second, hidden save path would commit later.
      const { autoApprove, canonical, ...meta } = effect.patch

      if ("autoApprove" in effect.patch) {
        const key = autoApproveKey()
        if (!key) throw new Error(language.t("common.requestFailed"))
        settings.permissions.setAutoApproveOverride(key, autoApprove)
      }

      let moved: string | undefined

      if (props.project.id && props.project.id !== "global") {
        if (Object.keys(meta).length > 0 || canonical !== undefined) {
          const project = await serverCtx.sdk.api.project.update({
            projectID: props.project.id,
            ...meta,
            ...(canonical === undefined ? {} : { canonical }),
          })

          serverCtx.sync.project.update(project)
          moved = project.canonical
        }
      } else if (Object.keys(meta).length > 0) {
        serverCtx.sync.project.meta(props.project.worktree, meta)
      }

      const savedDraft = normalize(effect.draft, previous.path)
      const settled: ProjectDraft = { ...savedDraft, path: moved ?? savedDraft.path }

      // The page is opened by the folder it shows, so a project that moved would be looked up under a
      // directory it no longer has and the page would come up empty. Follow the project to its new folder.
      const view = surface.view()
      if (moved && moved !== previous.path && view.type === "project") surface.replace({ ...view, project: moved })

      dispatch({
        type: "saved",
        attempt: effect.attempt,
        saved: settled,
        // The field follows the folder until a name is typed, so a settled draft shows the effective name.
        draft: { ...settled, name: settled.name || getFilename(settled.path) },
      })
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : language.t("common.requestFailed")
      showToast({ variant: "error", title: language.t("common.requestFailed"), description: message })
      dispatch({ type: "failed", attempt: effect.attempt, message })
    }
  }

  const dispatch = (event: ProjectSaveEvent) => {
    const next = projectSaveTransition(state(), event)
    setState(next.state)
    next.effects.forEach((effect) => void persist(effect))
  }

  // The check mark is a short receipt, not a state the page lingers in.
  createEffect(() => {
    if (projectSaveStatus(state()) !== "saved") return
    clearTimeout(noticeTimer)
    noticeTimer = setTimeout(() => dispatch({ type: "dismiss" }), 1600)
  })
  onCleanup(() => clearTimeout(noticeTimer))

  return {
    state,
    draft: () => state().draft,
    // The name field's placeholder follows the folder being edited, so a path change previews the name it
    // will fall back to before the save lands.
    pathFolderName: () => getFilename(state().draft.path),
    defaultName,
    dirty: () => Object.keys(changes(state().draft, state().saved)).length > 0,
    saving: () => projectSaveBusy(state()),
    status: () => projectSaveStatus(state()),
    error: () => projectSaveMessage(state()),
    setField: <K extends keyof ProjectDraft>(field: K, value: ProjectDraft[K]) =>
      dispatch({ type: "draft", field, value }),
    save: () => {
      const current = state()
      dispatch({ type: "save", patch: changes(current.draft, current.saved) })
    },
    discard: () => dispatch({ type: "discard" }),
  }
}
