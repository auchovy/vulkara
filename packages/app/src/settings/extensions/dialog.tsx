import { Button } from "@vulkara/ui/button"
import { useDialog } from "@vulkara/ui/context/dialog"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitleGroup } from "@vulkara/ui/dialog"
import { Loader } from "@vulkara/ui/loader"
import { SegmentedControl, SegmentedControlItem } from "@vulkara/ui/segmented-control"
import { TextInput } from "@vulkara/ui/text-input"
import type { ExperimentalConfigUpdateInput } from "@vulkara/client/promise"
import { Show, createMemo, createSignal, type Component } from "solid-js"
import { createStore } from "solid-js/store"
import { useLanguage } from "@/runtime/i18n/language"
import { useServerSDK } from "@/runtime/server/client"
import { formatServerError } from "@/runtime/server/errors"
import { showToast } from "@/shell/notifications/toast"
import {
  commandError,
  emptyDraft,
  lspConfig,
  mcpCommandError,
  mcpConfig,
  nameError,
  urlError,
  type ExtensionDraft,
  type LspServerConfig,
  type McpServerConfig,
} from "./draft"
import { busy, draftOf, errorOf, open, transition, type AddExtensionEvent, type AddExtensionState } from "./machine"
import "@/settings/settings.css"

const ExtensionField: Component<{
  id: string
  label: string
  hint?: string
  placeholder?: string
  value: string
  error?: string
  mono?: boolean
  onInput: (value: string) => void
  onBlur?: () => void
}> = (props) => {
  const description = () => `${props.id}-description`

  return (
    <div class="flex w-full min-w-0 flex-col gap-1.5">
      <label for={props.id} class="settings-server-dialog-label">
        {props.label}
      </label>
      <TextInput
        id={props.id}
        type="text"
        appearance="large"
        class="!w-full self-stretch"
        classList={{ "font-mono": !!props.mono }}
        dir="ltr"
        spellcheck={false}
        autocapitalize="off"
        value={props.value}
        placeholder={props.placeholder}
        invalid={!!props.error}
        aria-describedby={props.error || props.hint ? description() : undefined}
        onInput={(event) => props.onInput(event.currentTarget.value)}
        onBlur={() => props.onBlur?.()}
      />
      <Show
        when={props.error}
        fallback={
          <Show when={props.hint}>
            {(hint) => (
              <span id={description()} class="settings-server-dialog-hint">
                {hint()}
              </span>
            )}
          </Show>
        }
      >
        {(message) => (
          <span id={description()} class="settings-server-dialog-error" role="alert">
            {message()}
          </span>
        )}
      </Show>
    </div>
  )
}

type DialogAddExtensionProps =
  | {
      kind: "mcp"
      taken: readonly string[]
      editing?: { name: string; draft: ExtensionDraft; config?: McpServerConfig }
    }
  | {
      kind: "lsp"
      taken: readonly string[]
      editing?: { name: string; draft: ExtensionDraft; config?: LspServerConfig }
    }

/** Adding or editing one MCP or language server in the global configuration. */
export function DialogAddExtension(props: DialogAddExtensionProps) {
  const language = useLanguage()
  const dialog = useDialog()
  const server = useServerSDK()

  const originalName = () => props.editing?.name
  const [state, setState] = createSignal<AddExtensionState>(open(props.editing?.draft ?? emptyDraft()))
  const [touched, setTouched] = createStore({ name: false, target: false })

  const dispatch = (event: AddExtensionEvent) => setState(transition(state(), event))

  const draft = (): ExtensionDraft => draftOf(state()) ?? emptyDraft()
  const saving = () => busy(state())
  // The edited server keeps its own name, so only other servers' names collide.
  const taken = createMemo(() => props.taken.filter((name) => name !== originalName()))
  const name = createMemo(() => nameError(draft(), taken()))

  const target = createMemo(() => {
    const value = draft()

    if (props.kind === "lsp") return commandError(value)

    return value.type === "remote" ? urlError(value) : mcpCommandError(value)
  })

  const nameMessage = createMemo(() => {
    const error = name()

    return error ? language.t(error) : undefined
  })

  const targetMessage = createMemo(() => {
    const error = target()

    return error ? language.t(error) : undefined
  })

  const change = (patch: Partial<ExtensionDraft>) => dispatch({ type: "draft.changed", patch })
  // An invalid value becomes visible while it is typed, so a disabled submit button does not stay unexplained.
  const showNameError = () => touched.name || draft().name.length > 0

  const showTargetError = () =>
    touched.target || (props.kind === "mcp" && draft().type === "remote" ? draft().url.length > 0 : draft().command.length > 0)

  const submit = () => {
    const current = state()

    if (current.type !== "editing") return

    const invalidName = nameError(current.draft, taken())

    const invalidTarget =
      props.kind === "lsp"
        ? commandError(current.draft)
        : current.draft.type === "remote"
          ? urlError(current.draft)
          : mcpCommandError(current.draft)

    if (invalidName) setTouched("name", true)

    if (invalidTarget) setTouched("target", true)

    if (invalidName || invalidTarget) return

    const started = transition(current, { type: "submit.requested" })

    if (started.type !== "saving") return

    setState(started)

    const serverName = current.draft.name.trim()
    const original = originalName()
    // Renaming writes the new key and removes the old one in the same patch.
    const rename = original !== undefined && original !== serverName ? { [original]: null } : {}
    const existing = props.editing?.config
    const patch: ExperimentalConfigUpdateInput =
      props.kind === "mcp"
        ? { mcp: { ...rename, [serverName]: mcpConfig(current.draft, existing as McpServerConfig | undefined) } }
        : { lsp: { ...rename, [serverName]: lspConfig(current.draft, existing as LspServerConfig | undefined) } }

    void server.api.experimental.config.update(patch).then(
      () => {
        setState(transition(state(), { type: "submit.succeeded", attempt: started.attempt }))
        showToast({
          variant: "success",
          title: language.t(
            original !== undefined ? "settings.extensions.updated" : "settings.extensions.added",
            { name: serverName },
          ),
        })
        dialog.close()
      },
      (cause: unknown) =>
        setState(
          transition(state(), {
            type: "submit.failed",
            attempt: started.attempt,
            message: formatServerError(cause, language.t),
          }),
        ),
    )
  }

  const close = () => {
    dispatch({ type: "close" })
    dialog.close()
  }

  const keyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.isComposing) return
    event.preventDefault()
    submit()
  }

  const editing = () => props.editing !== undefined
  const title = () =>
    language.t(
      props.kind === "mcp"
        ? editing()
          ? "settings.extensions.mcp.edit.title"
          : "settings.extensions.mcp.add.title"
        : editing()
          ? "settings.extensions.lsp.edit.title"
          : "settings.extensions.lsp.add.title",
    )

  return (
    <Dialog fit class="settings-server-dialog" preventBackdropDismiss={saving()}>
      <DialogHeader closeLabel={language.t("common.close")}>
        <DialogTitleGroup
          title={title()}
          description={language.t(
            props.kind === "mcp" ? "settings.extensions.mcp.add.description" : "settings.extensions.lsp.add.description",
          )}
        />
      </DialogHeader>
      <DialogBody class="flex w-full min-w-0 flex-1 flex-col">
        <form
          class="flex w-full min-w-0 flex-col gap-4"
          onSubmit={(event) => event.preventDefault()}
          onKeyDown={keyDown}
        >
          <ExtensionField
            id="add-extension-name"
            label={language.t("settings.extensions.form.name")}
            placeholder={language.t(
              props.kind === "mcp"
                ? "settings.extensions.mcp.name.placeholder"
                : "settings.extensions.lsp.name.placeholder",
            )}
            value={draft().name}
            error={showNameError() ? nameMessage() : undefined}
            onInput={(value) => change({ name: value })}
            onBlur={() => setTouched("name", true)}
          />
          <Show when={props.kind === "mcp"}>
            <div class="flex w-full min-w-0 flex-col gap-1.5">
              <span class="settings-server-dialog-label">{language.t("settings.extensions.mcp.type")}</span>
              <SegmentedControl
                class="self-start"
                aria-label={language.t("settings.extensions.mcp.type")}
                value={draft().type}
                onChange={(value) => {
                  if (value === "local" || value === "remote") change({ type: value })
                }}
              >
                <SegmentedControlItem value="local">
                  {language.t("settings.extensions.mcp.type.local")}
                </SegmentedControlItem>
                <SegmentedControlItem value="remote">
                  {language.t("settings.extensions.mcp.type.remote")}
                </SegmentedControlItem>
              </SegmentedControl>
              <span class="settings-server-dialog-hint">{language.t("settings.extensions.mcp.type.hint")}</span>
            </div>
          </Show>
          <Show
            when={props.kind === "mcp" && draft().type === "remote"}
            fallback={
              <ExtensionField
                id="add-extension-command"
                label={language.t("settings.extensions.form.command")}
                placeholder={language.t(
                  props.kind === "mcp"
                    ? "settings.extensions.mcp.command.placeholder"
                    : "settings.extensions.lsp.command.placeholder",
                )}
                hint={language.t("settings.extensions.form.command.hint")}
                value={draft().command}
                error={showTargetError() ? targetMessage() : undefined}
                mono
                onInput={(value) => change({ command: value })}
                onBlur={() => setTouched("target", true)}
              />
            }
          >
            <ExtensionField
              id="add-extension-url"
              label={language.t("settings.extensions.form.url")}
              placeholder={language.t("settings.extensions.mcp.url.placeholder")}
              hint={language.t("settings.extensions.form.url.hint")}
              value={draft().url}
              error={showTargetError() ? targetMessage() : undefined}
              mono
              onInput={(value) => change({ url: value })}
              onBlur={() => setTouched("target", true)}
            />
          </Show>
          <Show when={props.kind === "lsp"}>
            <ExtensionField
              id="add-extension-extensions"
              label={language.t("settings.extensions.lsp.extensions")}
              placeholder={language.t("settings.extensions.lsp.extensions.placeholder")}
              hint={language.t("settings.extensions.lsp.extensions.hint")}
              value={draft().extensions}
              mono
              onInput={(value) => change({ extensions: value })}
            />
          </Show>
          <Show when={errorOf(state())}>
            {(message) => (
              <span class="settings-server-dialog-error" role="alert">
                {message()}
              </span>
            )}
          </Show>
        </form>
      </DialogBody>
      <DialogFooter>
        <Button variant="neutral" disabled={saving()} onClick={close}>
          {language.t("common.cancel")}
        </Button>
        <Button variant="submit" disabled={saving() || !!name() || !!target()} onClick={submit}>
          <Show when={saving()}>
            <Loader class="size-3.5 shrink-0" />
          </Show>
          {language.t(editing() ? "common.save" : "settings.extensions.add")}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}
