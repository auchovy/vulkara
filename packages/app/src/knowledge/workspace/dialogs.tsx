import { Button } from "@vulkara/ui/button"
import { useDialog } from "@vulkara/ui/context/dialog"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitleGroup } from "@vulkara/ui/dialog"
import { Switch } from "@vulkara/ui/switch"
import { TextField } from "@vulkara/ui/text-field"
import { getFilename } from "@vulkara/util/path"
import { createEffect, createSignal, For, onMount, Show, type JSX } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { useWorkspace } from "./context"
import type { DialogState } from "./state"

/**
 * Every workspace dialog is the app's own dialog: same surface, header, footer, backdrop dismissal and focus trap.
 * The workspace only supplies the body and the two footer actions.
 */
function DialogShell(props: { title: string; children: JSX.Element; footer: JSX.Element }) {
  return (
    <Dialog>
      <DialogHeader>
        <DialogTitleGroup title={props.title} />
      </DialogHeader>
      <DialogBody class="kb-dialog-body">{props.children}</DialogBody>
      <DialogFooter>{props.footer}</DialogFooter>
    </Dialog>
  )
}

function Footer(props: { confirm: string; onConfirm: () => void; danger?: boolean; disabled?: boolean }) {
  const ws = useWorkspace()
  const language = useLanguage()

  return (
    <>
      <Button variant="neutral" type="button" autofocus={props.danger} onClick={() => ws.ui.closeDialog()}>
        {language.t("knowledge.workspace.dialog.cancel")}
      </Button>
      <Button
        variant={props.danger ? "danger" : "contrast"}
        type="button"
        disabled={props.disabled}
        onClick={props.onConfirm}
      >
        {props.confirm}
      </Button>
    </>
  )
}

function libraryIDOf(dialog: DialogState) {
  return "libraryID" in dialog ? dialog.libraryID : ""
}

export function WorkspaceDialog() {
  const ws = useWorkspace()
  const layer = useDialog()
  let shown: DialogState | undefined

  // The app's dialog stack owns the surface, the focus trap, Escape and the backdrop; the workspace only supplies the
  // body, and closing the dialog through either side clears the same state.
  createEffect(() => {
    const state = ws.ui.dialog()

    if (state === shown) return
    shown = state

    if (!state) return void layer.close()

    layer.show(
      () => <WorkspaceDialogBody state={state} />,
      () => {
        if (ws.ui.dialog() !== state) return
        ws.ui.closeDialog()
      },
    )
  })

  return null
}

function WorkspaceDialogBody(props: { state: DialogState }) {
  const state = () => props.state

  return (
    <>
      <Show when={state().type === "new-library"}>
        <NewLibrary />
      </Show>
      <Show when={state().type === "rename-library"}>
        <RenameLibrary libraryID={libraryIDOf(state())} />
      </Show>
      <Show when={state().type === "delete-library"}>
        <DeleteLibrary libraryID={libraryIDOf(state())} />
      </Show>
      <Show when={state().type === "settings"}>
        <LibrarySettings libraryID={libraryIDOf(state())} />
      </Show>
      <Show when={state().type === "access"}>
        <LibraryAccess libraryID={libraryIDOf(state())} />
      </Show>
    </>
  )
}

function NewLibrary() {
  const ws = useWorkspace()
  const language = useLanguage()
  const [name, setName] = createSignal("")
  const [about, setAbout] = createSignal("")

  const create = () => {
    const trimmed = name().trim()

    if (!trimmed) return
    void ws.knowledge.libraries
      .create(trimmed, about().trim())
      .then((id) => {
        // No connection means the server never received the request, so say so instead of closing silently.
        if (!id) {
          ws.ui.notify(language.t("knowledge.create.unavailable"))
          return
        }
        ws.ui.closeDialog()
        ws.openLibrary(id)
        ws.ui.notify(language.t("knowledge.workspace.toast.libraryCreated", { name: trimmed }))
        // A library nobody may search is a dead end: the agent reports no passages and the user never
        // learns why. Granting it is the next step after the name, so it opens right here.
        ws.ui.openDialog({ type: "access", libraryID: id })
      })
      .catch((error) => {
        // The dialog stays open on failure: the name is still there to retry with.
        ws.ui.notify(
          language.t("knowledge.create.failed", {
            message: error instanceof Error ? error.message : String(error),
          }),
        )
      })
  }

  return (
    <DialogShell
      title={language.t("knowledge.new")}
      footer={<Footer confirm={language.t("knowledge.create")} disabled={!name().trim()} onConfirm={create} />}
    >
      <TextField
        label={language.t("knowledge.name.label")}
        placeholder={language.t("knowledge.name.placeholder")}
        value={name()}
        onInput={(event) => setName(event.currentTarget.value)}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.key === "Enter") create()
        }}
      />
      <TextField
        multiline
        label={language.t("knowledge.new.about.label")}
        placeholder={language.t("knowledge.new.about.placeholder")}
        description={language.t("knowledge.new.about.hint")}
        value={about()}
        onInput={(event) => setAbout(event.currentTarget.value)}
      />
    </DialogShell>
  )
}

function RenameLibrary(props: { libraryID: string }) {
  const ws = useWorkspace()
  const language = useLanguage()
  const library = () => ws.knowledge.libraries.get(props.libraryID)
  const [name, setName] = createSignal(library()?.name ?? "")

  const save = () => {
    const trimmed = name().trim()

    if (!trimmed || !library()) return
    ws.knowledge.libraries.rename(props.libraryID, trimmed)
    ws.ui.closeDialog()
    ws.ui.notify(language.t("knowledge.workspace.toast.libraryRenamed", { name: trimmed }))
  }

  return (
    <DialogShell
      title={language.t("knowledge.workspace.dialog.renameLibrary")}
      footer={<Footer confirm={language.t("knowledge.workspace.dialog.save")} disabled={!name().trim()} onConfirm={save} />}
    >
      <TextField
        label={language.t("knowledge.name.label")}
        value={name()}
        onInput={(event) => setName(event.currentTarget.value)}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.key === "Enter") save()
        }}
      />
    </DialogShell>
  )
}

function LibrarySettings(props: { libraryID: string }) {
  const ws = useWorkspace()
  const language = useLanguage()
  const library = () => ws.knowledge.libraries.get(props.libraryID)
  const [name, setName] = createSignal(library()?.name ?? "")

  const save = () => {
    const trimmed = name().trim()

    if (!trimmed || !library()) return
    ws.knowledge.libraries.rename(props.libraryID, trimmed)
    ws.ui.closeDialog()
    ws.ui.notify(language.t("knowledge.workspace.toast.libraryRenamed", { name: trimmed }))
  }

  return (
    <DialogShell
      title={language.t("knowledge.workspace.dialog.settings")}
      footer={<Footer confirm={language.t("knowledge.workspace.dialog.save")} disabled={!name().trim()} onConfirm={save} />}
    >
      <Show when={library()}>
        {(current) => (
          <>
            <TextField
              label={language.t("knowledge.name.label")}
              value={name()}
              onInput={(event) => setName(event.currentTarget.value)}
            />
            <div class="kb-dialog-row">
              <span>{language.t("knowledge.workspace.dialog.documents")}</span>
              <span>{current().files.filter((file) => !file.deletedAt).length}</span>
            </div>
            <div class="kb-dialog-row">
              <span>{language.t("knowledge.workspace.dialog.sources")}</span>
              <span class="kb-dialog-paths">
                <For each={current().sources}>{(source) => <span>{source}</span>}</For>
              </span>
            </div>
          </>
        )}
      </Show>
    </DialogShell>
  )
}

/**
 * Which projects may retrieve this library. The server stores grants per project, so granting hands
 * the library to one project at a time and the switches read the server's answer, not a local copy.
 */
function LibraryAccess(props: { libraryID: string }) {
  const ws = useWorkspace()
  const language = useLanguage()
  const library = () => ws.knowledge.libraries.get(props.libraryID)
  const [granted, setGranted] = createSignal<ReadonlySet<string>>(new Set())
  const [loaded, setLoaded] = createSignal(false)
  const [busy, setBusy] = createSignal<string>()

  onMount(() => {
    void ws.data
      .grants(props.libraryID)
      .then((ids) => setGranted(ids))
      .catch(() => undefined)
      .finally(() => setLoaded(true))
  })

  const toggle = async (projectID: string, projectName: string, enabled: boolean) => {
    const current = library()

    if (!current || busy()) return
    setBusy(projectID)

    try {
      if (enabled) await ws.data.grant(current, projectID)
      else await ws.data.revoke(current.id, projectID)

      setGranted((ids) => {
        const next = new Set(ids)

        if (enabled) next.add(projectID)
        else next.delete(projectID)

        return next
      })
      ws.ui.notify(
        language.t(
          enabled ? "knowledge.workspace.access.grantedToast" : "knowledge.workspace.access.revokedToast",
          { name: current.name, project: projectName },
        ),
      )
    } catch (error) {
      ws.ui.notify(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy()
    }
  }

  return (
    <DialogShell
      title={language.t("knowledge.workspace.access.title")}
      footer={
        <Button variant="neutral" type="button" autofocus onClick={() => ws.ui.closeDialog()}>
          {language.t("knowledge.workspace.dialog.close")}
        </Button>
      }
    >
      <Show
        when={ws.data.projects().length > 0}
        fallback={
          <div class="kb-access-empty">
            <span>{language.t("knowledge.workspace.access.emptyProjects.title")}</span>
            <span class="kb-dialog-note">{language.t("knowledge.workspace.access.emptyProjects.hint")}</span>
          </div>
        }
      >
        <div class="kb-access-list">
          <For each={ws.data.projects()}>
            {(project) => {
              const name = project.name || getFilename(project.worktree)

              return (
                <div class="kb-access-row">
                  <span class="kb-access-copy">
                    <span class="kb-access-name">{name}</span>
                    <span class="kb-access-path">{project.worktree}</span>
                  </span>
                  <Switch
                    hideLabel
                    checked={loaded() && granted().has(project.id)}
                    disabled={!loaded() || !ws.data.connected() || busy() === project.id}
                    onChange={(enabled) => void toggle(project.id, name, enabled)}
                  >
                    {name}
                  </Switch>
                </div>
              )
            }}
          </For>
        </div>
      </Show>
      <Show when={!ws.data.connected()}>
        <p class="kb-dialog-note">{language.t("knowledge.workspace.access.offline")}</p>
      </Show>
    </DialogShell>
  )
}

function DeleteLibrary(props: { libraryID: string }) {
  const ws = useWorkspace()
  const language = useLanguage()
  const library = () => ws.knowledge.libraries.get(props.libraryID)

  const remove = async () => {
    const current = library()

    if (!current) return
    ws.ui.closeDialog()

    await ws.data.removeLibrary(current.id).catch(() => undefined)
    ws.knowledge.libraries.remove(current.id)
    ws.ui.closeLibrary()
    ws.ui.notify(language.t("knowledge.workspace.toast.libraryDeleted", { name: current.name }))
  }

  return (
    <DialogShell
      title={language.t("knowledge.delete")}
      footer={<Footer confirm={language.t("knowledge.delete")} danger onConfirm={() => void remove()} />}
    >
      <p class="kb-dialog-copy">{language.t("knowledge.delete.confirm", { name: library()?.name ?? "" })}</p>
    </DialogShell>
  )
}
