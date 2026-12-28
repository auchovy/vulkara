import type { SessionInfo } from "@vulkara/client/promise"
import { useDialog } from "@vulkara/ui/context/dialog"
import { Button } from "@vulkara/ui/button"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitleGroup } from "@vulkara/ui/dialog"
import { Switch } from "@vulkara/ui/switch"
import { Textarea } from "@vulkara/ui/textarea"
import { getFilename } from "@vulkara/util/path"
// PMT ISSUE [261228]: narrow the guard revision read from session metadata via Predicate.
import { Predicate } from "effect"
import { useQueryClient } from "@tanstack/solid-query"
import { Show } from "solid-js"
import { createStore } from "solid-js/store"
import { useLanguage } from "@/runtime/i18n/language"
import { useGlobal } from "@/runtime/server/runtime"
import { ServerConnection, useServers } from "@/runtime/server/registry"
import { sessionTitle } from "@/session/title"
import { errorMessage } from "@/shell/layout/helpers"
import { showToast } from "@/shell/notifications/toast"
import "./settings-dialog.css"

export function SessionSettingsDialog(props: { server: ServerConnection.Key; session: SessionInfo }) {
  const dialog = useDialog()
  const language = useLanguage()
  const global = useGlobal()
  const servers = useServers()
  const queryClient = useQueryClient()

  // PMT ISSUE [261228]: the exploration guard switch rides the draft and commits with the dialog's save button.
  const [store, setStore] = createStore({
    prompt: props.session.prompt ?? "",
    explorationGuard: props.session.metadata?.explorationGuard !== false,
    saving: false,
  })

  const identity = () => sessionTitle(props.session.title) || language.t("session.settings.identity.untitled")
  const project = () => getFilename(props.session.location.directory)

  const model = () => {
    const value = props.session.model

    return value ? `${value.providerID}/${value.id}` : undefined
  }

  const save = () => {
    if (store.saving) return
    const conn = servers.visible.find((item) => ServerConnection.key(item) === props.server)
    const ctx = conn ? global.serverCtx(ServerConnection.key(conn)) : undefined

    if (!conn || !ctx) return
    const value = store.prompt.trim()
    const current = ctx.data.session.get(props.session.id) ?? props.session
    const previousGuard = current.metadata?.explorationGuard
    const guardChanged = store.explorationGuard !== (previousGuard !== false)
    const revision = current.metadata?.explorationGuardRev
    const nextRevision = (Predicate.isNumber(revision) ? revision : 0) + 1

    // PMT ISSUE [261228]: only touch the guard metadata when the switch changed, bumping its revision so a running turn resets counters.
    const metadata = guardChanged
      ? {
          ...current.metadata,
          explorationGuard: store.explorationGuard,
          explorationGuardRev: nextRevision,
        }
      : current.metadata

    // PMT ISSUE [261228]: build the update payload so metadata is only sent when the guard switch changed.
    const update = guardChanged
      ? { sessionID: props.session.id, prompt: value, metadata }
      : { sessionID: props.session.id, prompt: value }

    setStore("saving", true)
    void ctx.sdk.api.session
      .update(update)
      .then(() => {
        ctx.data.session.remember({ ...current, prompt: value || undefined, metadata })
        ctx.data.session.invalidate(props.session.id)
        void ctx.data.session.sync(props.session.id).catch(() => {})
        queryClient.setQueryData<SessionInfo[]>(["home-sessions", conn], (current) =>
          current?.map((item) =>
            item.id === props.session.id ? { ...item, prompt: value || undefined, metadata } : item,
          ),
        )
        dialog.close()
      })
      .catch((cause: unknown) =>
        showToast({
          title: language.t("common.requestFailed"),
          description: errorMessage(cause, language.t("common.requestFailed")),
        }),
      )
      .finally(() => setStore("saving", false))
  }

  return (
    <Dialog fit containerClass="session-settings-dialog">
      <DialogHeader>
        <DialogTitleGroup title={language.t("session.settings.title")} />
      </DialogHeader>
      <DialogBody class="session-settings-body">
        <div data-slot="session-settings-identity">
          <bdi data-slot="session-settings-identity-title" dir="auto">
            {identity()}
          </bdi>
          <div data-slot="session-settings-identity-meta">
            <Show when={project()}>
              {(value) => (
                <bdi data-slot="session-settings-identity-project" dir="auto" title={props.session.location.directory}>
                  {value()}
                </bdi>
              )}
            </Show>
            <Show when={project() && model()}>
              <span data-slot="session-settings-identity-separator" aria-hidden="true" />
            </Show>
            <Show when={model()}>
              {(value) => (
                <bdi data-slot="session-settings-identity-model" dir="ltr">
                  {value()}
                </bdi>
              )}
            </Show>
          </div>
        </div>
        <div data-slot="session-settings-field">
          <div data-slot="session-settings-field-meta">
            <label data-slot="session-settings-label" for="session-settings-prompt">
              {language.t("session.settings.prompt.title")}
            </label>
          </div>
          <Textarea
            id="session-settings-prompt"
            data-action="session-settings-prompt"
            aria-describedby="session-settings-prompt-note"
            rows={7}
            autofocus
            spellcheck={false}
            value={store.prompt}
            placeholder={language.t("session.settings.prompt.placeholder")}
            onInput={(event) => setStore("prompt", event.currentTarget.value)}
          />
          <p data-slot="session-settings-note" id="session-settings-prompt-note">
            {language.t("session.settings.prompt.description")}
          </p>
        </div>
        {/* PMT ISSUE [261228]: per-session exploration guard row sits below the prompt field, saved with the dialog. */}
        <div data-slot="session-settings-setting">
          <div data-slot="session-settings-setting-copy">
            <label data-slot="session-settings-setting-title" for="session-settings-exploration-guard">
              {language.t("session.settings.explorationGuard.title")}
            </label>
            <p data-slot="session-settings-setting-description" id="session-settings-exploration-guard-note">
              {language.t("session.settings.explorationGuard.description")}
            </p>
          </div>
          <div data-slot="session-settings-setting-control" data-action="session-settings-exploration-guard">
            <Switch
              id="session-settings-exploration-guard"
              aria-describedby="session-settings-exploration-guard-note"
              checked={store.explorationGuard}
              onChange={(checked) => setStore("explorationGuard", checked)}
            />
          </div>
        </div>
      </DialogBody>
      <DialogFooter>
        <Button variant="neutral" onClick={() => dialog.close()}>
          {language.t("common.cancel")}
        </Button>
        <Button variant="submit" disabled={store.saving} onClick={save}>
          {language.t("common.save")}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}
