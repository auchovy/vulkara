import { Button } from "@vulkara/ui/button"
import { ConfirmDialog } from "@vulkara/ui/confirm-dialog"
import { useDialog } from "@vulkara/ui/context/dialog"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitleGroup } from "@vulkara/ui/dialog"
import { Icon } from "@vulkara/ui/icon"
import { IconButton } from "@vulkara/ui/icon-button"
import { Loader } from "@vulkara/ui/loader"
import { TextInput } from "@vulkara/ui/text-input"
import { Predicate } from "effect"
import { createEffect, createSignal, Show, untrack } from "solid-js"
import { createStore } from "solid-js/store"
import { useLanguage } from "@/runtime/i18n/language"
import { useServerSDK } from "@/runtime/server/client"
import { formatServerError } from "@/runtime/server/errors"
import { showToast } from "@/shell/notifications/toast"
import type { ExperimentalConfigUpdateInput } from "@vulkara/client/promise"
import { ProviderAccountList } from "../account-list"
import { useProviderAccountActions } from "../account-actions"
import type { ProviderAccount } from "../accounts"
import {
  availableProviderID,
  baseURLError,
  idError,
  modelsError,
  providerConfig,
  suggestProviderID,
  suggestProviderName,
  type CustomProviderDraft,
} from "./draft"
import {
  busy,
  canSubmit,
  closed,
  dirty,
  transition,
  type CustomProviderEffect,
  type CustomProviderEvent,
  type CustomProviderState,
} from "./machine"
import { ProviderModelPicker } from "./models"
import type { CustomProvider } from "./record"
import "./dialog.css"

type ProviderPatch = NonNullable<NonNullable<ExperimentalConfigUpdateInput["providers"]>[string]>

/** The stack id this sheet opens under, so a nested delete confirmation can close it by name while it exits. */
export const CUSTOM_PROVIDER_DIALOG_ID = "custom-provider"

/**
 * Creating or editing one custom OpenAI-compatible provider. One sheet holds the whole form: the left column reads as
 * a connection record (endpoint, key, identity, accounts), the right column is the model list the endpoint offers. The
 * endpoint is written to the global configuration and the key to the credential store, so the two never mix.
 */
export function DialogCustomProvider(props: {
  directory?: string
  /** Omitted for a new provider. */
  provider?: CustomProvider
  /**
   * The key an edited provider already stores. Reading the endpoint borrows it while the key field stays empty, the
   * same way an unchanged field keeps the stored key on save. It is never written into the draft or shown in the field.
   */
  existingApiKey?: string
  /**
   * True while the credential list that supplies the stored key is still loading. A read would otherwise go out without
   * it and come back as an invalid key, which is the wrong thing to tell the user.
   */
  existingKeyLoading?: boolean
  /** Every provider ID the configuration already declares. */
  taken: readonly string[]
  /** The accounts this provider already stores; the sheet lists and changes them in place. */
  accounts?: { integrationID: string; activeID?: string; items: readonly ProviderAccount[] }
  /** The stored secret per account, so each row can mask it and reveal it on request. */
  accountSecret?: (account: ProviderAccount) => string | undefined
  /** Adds an account with a name and a key without leaving the sheet. */
  onCreateAccount?: (input: { label: string; key: string }) => Promise<boolean>
  /** A credential change makes the list that supplies the stored key stale, so the caller reloads it. */
  onAccountChanged?: () => void
  /** Opens the delete confirmation above this sheet. */
}) {
  const language = useLanguage()
  const dialog = useDialog()
  const server = useServerSDK()

  const context = { taken: props.taken }
  const mode = props.provider ? "edit" : "create"

  // A signal, not a store: the machine returns a whole new state for each event, and a store write would merge the
  // previous variant's keys into the next one.
  const [state, setState] = createSignal<CustomProviderState>(
    transition(
      closed,
      props.provider
        ? {
            type: "open.edit",
            attempt: 1,
            provider: {
              id: props.provider.id,
              name: props.provider.name ?? props.provider.id,
              baseURL: props.provider.baseURL ?? "",
              models: props.provider.models,
            },
          }
        : { type: "open.create", attempt: 1 },
      context,
    ).state,
  )

  const run = (effect: CustomProviderEffect) => {
    if (effect.type === "discover.run") {
      const attempt = effect.attempt

      void server.api.experimental.provider
        .models({ baseURL: effect.baseURL, apiKey: effect.apiKey ?? props.existingApiKey })
        .then((models) => dispatch({ type: "discover.succeeded", attempt, models }))
        .catch((cause: unknown) =>
          dispatch({ type: "discover.failed", attempt, message: discoveryFailure(cause, language) }),
        )

      return
    }

    if (effect.type === "save.run") {
      const attempt = effect.attempt
      const saved = effect.draft

      void server.api.experimental.config
        .update({
          providers: {
            // SAFETY: providerConfig builds the entry from the validated draft plus the untouched config maps, in
            // the shape the config update endpoint declares for a custom provider.
            [saved.id]: providerConfig(saved, props.provider?.info) as ProviderPatch,
          },
        })
        .then(() => {
          if (!saved.apiKey) return

          return connectKey(server, props.directory, saved.id, saved.apiKey)
        })
        .then(
          () => dispatch({ type: "submit.succeeded", attempt }),
          (cause: unknown) =>
            dispatch({ type: "submit.failed", attempt, message: formatServerError(cause, language.t) }),
        )

      return
    }

    // This sheet cannot produce a delete effect; the delete confirmation owns that lifecycle.
    if (effect.type === "delete.run") return

    const name = effect.providerName

    if (effect.type === "toast.created")
      showToast({
        variant: "success",
        icon: "circle-check",
        title: language.t("settings.providers.custom.toast.created.title", { provider: name }),
        description: language.t("settings.providers.custom.toast.created.description"),
      })

    if (effect.type === "toast.saved")
      showToast({
        variant: "success",
        icon: "circle-check",
        title: language.t("settings.providers.custom.toast.saved", { provider: name }),
      })

    if (effect.type === "toast.deleted")
      showToast({
        variant: "success",
        icon: "circle-check",
        title: language.t("settings.providers.custom.toast.deleted", { provider: name }),
      })

    dialog.close(CUSTOM_PROVIDER_DIALOG_ID)
  }

  const dispatch = (event: CustomProviderEvent) => {
    const result = transition(untrack(state), event, context)
    setState(result.state)
    result.effects.forEach(run)
  }

  const draft = () => {
    const current = state()

    return current.type === "editing" || current.type === "saving" ? current.draft : undefined
  }

  const error = () => {
    const current = state()

    return current.type === "editing" ? current.error : undefined
  }

  // A save keeps what the read already fetched: the model list stays on screen while the request runs instead of
  // collapsing to the empty state and jumping the sheet's height.
  const discovery = () => {
    const current = state()

    return current.type === "editing" || current.type === "saving" ? current.discovery : ({ type: "idle" } as const)
  }

  // An edit borrows the stored key for the read, so a request started before that key loads would go out anonymous and
  // be reported as a bad key. A key the user already typed needs no wait.
  const keyPending = () => mode === "edit" && props.existingKeyLoading === true && !draft()?.apiKey
  const keyAvailable = () => !!draft()?.apiKey.trim() || !!props.existingApiKey

  // A field only complains after the user leaves it: an empty form on open is not an error yet.
  const [touched, setTouched] = createStore({ id: false, baseURL: false })

  // The identity follows the endpoint until the user writes it: an id and a name are the two fields a pasted base URL
  // can fill by itself, and leaving both automatic keeps the form to one decision per step.
  const [auto, setAuto] = createStore({ id: mode === "create", name: mode === "create" })

  const startDiscovery = () => dispatch({ type: "discover.start" })

  // Leaving the address field reads whatever the endpoint offers, so the model column answers "does this work?"
  // without a second action. An address that cannot parse yet, a read already running, or no key at all all skip it.
  const probeOnLeave = () => {
    setTouched("baseURL", true)

    const current = state()

    if (current.type !== "editing" || current.discovery.type !== "idle") return

    if (baseURLError(current.draft)) return

    if (keyPending() || !keyAvailable()) return
    startDiscovery()
  }

  const changeBaseURL = (value: string) => {
    const patch: Partial<CustomProviderDraft> = { baseURL: value }

    if (mode === "create" && auto.id) {
      const id = availableProviderID(suggestProviderID(value), props.taken)
      patch.id = id

      if (auto.name) patch.name = suggestProviderName(id)
    }

    dispatch({ type: "draft.changed", patch })
  }

  const changeID = (value: string) => {
    setAuto("id", false)
    const patch: Partial<CustomProviderDraft> = { id: value }

    if (auto.name) patch.name = suggestProviderName(value)

    dispatch({ type: "draft.changed", patch })
  }

  const changeName = (value: string) => {
    setAuto("name", false)
    dispatch({ type: "draft.changed", patch: { name: value } })
  }

  const toggleModel = (id: string, checked: boolean) => {
    const value = draft()

    if (!value) return
    dispatch({
      type: "draft.changed",
      patch: { models: checked ? [...value.models, id] : value.models.filter((item) => item !== id) },
    })
  }

  const addManual = (id: string) => {
    const value = draft()

    if (!value || value.models.includes(id)) return
    dispatch({ type: "draft.changed", patch: { models: [...value.models, id] } })
  }

  const submit = () => dispatch({ type: "submit.requested" })

  // Every exit from the sheet asks the same question: the footer's Cancel, the header's close, Escape, and — through
  // `preventBackdropDismiss` — a click on the dim. A sheet that cannot be left with unsaved work is the one guard a
  // dialog needs, since it owns no history to go back to.
  const closeSheet = () => dialog.close(CUSTOM_PROVIDER_DIALOG_ID)

  const requestClose = () => {
    if (busy(state())) return

    if (!dirty(state())) return closeSheet()

    void dialog.push(() => (
      <ConfirmDialog
        title={language.t("settings.providers.custom.discard.title")}
        description={language.t("settings.providers.custom.discard.description")}
        confirmLabel={language.t("settings.providers.custom.discard.confirm")}
        cancelLabel={language.t("settings.providers.custom.discard.cancel")}
        onConfirm={closeSheet}
      />
    ))
  }

  // Accounts save as they are changed: they are not part of the form, whose Cancel leaves them untouched.
  const accountActions = useProviderAccountActions(() => props.directory)
  const [accountBusy, setAccountBusy] = createSignal<string>()
  const [closeWhenEmpty, setCloseWhenEmpty] = createSignal(false)
  const providerName = () => props.provider?.name ?? props.provider?.id ?? ""

  createEffect(() => {
    if (!closeWhenEmpty()) return

    // Removing the last account deletes the provider, so the accounts prop can disappear instead of becoming empty.
    if (!props.accounts || props.accounts.items.length === 0) closeSheet()
  })

  // 勾选等服务器回话才更新的话，会先弹回旧账户再跳过去；点下就先记下目标，服务器确认后再放开。
  const [pendingActive, setPendingActive] = createSignal<string>()
  createEffect(() => {
    const active = props.accounts?.activeID

    if (active && active === pendingActive()) setPendingActive(undefined)
  })

  const switchAccount = async (account: ProviderAccount) => {
    const accounts = props.accounts

    if (!accounts || accounts.activeID === account.id || accountBusy()) return
    setAccountBusy(account.id)
    setPendingActive(account.id)

    const switched = await accountActions.activate({
      integrationID: accounts.integrationID,
      provider: providerName(),
      account,
    })

    // 失败时收回乐观值，勾选回到服务器上的真实账户；activate 自己已经弹过提示。
    if (!switched) setPendingActive(undefined)

    props.onAccountChanged?.()
    setAccountBusy(undefined)
  }

  const removeAccount = async (account: ProviderAccount) => {
    const accounts = props.accounts

    if (!accounts) return
    const final = accounts.items.length === 1
    setAccountBusy(account.id)

    if (final) setCloseWhenEmpty(true)
    await accountActions.remove({ integrationID: accounts.integrationID, provider: providerName(), account, final })
    props.onAccountChanged?.()
    setAccountBusy(undefined)
  }

  // The validators return key names, so a field shows the message the specific failure asks for.
  const fieldError = (key: Parameters<typeof language.t>[0] | undefined) => (key ? language.t(key) : undefined)

  const title = () =>
    mode === "edit"
      ? language.t("settings.providers.custom.title.edit")
      : language.t("settings.providers.custom.title.create")

  const submitLabel = () =>
    mode === "edit"
      ? language.t("settings.providers.custom.save.config")
      : language.t("settings.providers.custom.create")

  return (
    <Dialog
      class="settings-provider-dialog"
      containerClass="settings-provider-dialog-container"
      variant="settings"
      size="x-large"
      preventBackdropDismiss={busy(state()) || dirty(state())}
    >
      <DialogHeader hideClose>
        <DialogTitleGroup title={title()} description={language.t("settings.providers.custom.description")} />
        <IconButton
          variant="ghost-muted"
          size="small"
          class="settings-provider-dialog-close"
          icon={<Icon name="outline-xmark" size="small" />}
          aria-label={language.t("common.close")}
          disabled={busy(state())}
          onClick={requestClose}
        />
      </DialogHeader>

      <DialogBody flush class="settings-provider-dialog-body" data-scrollable>
        <div
          class="settings-provider-dialog-wrap"
          data-owns-escape
          onKeyDown={(event: KeyboardEvent) => {
            // The dialog layer leaves Escape to any element that claims it, so the sheet owns the key while focus is
            // inside it. A nested confirmation is its own layer and never reaches here.
            if (event.key === "Escape") {
              if (dialog.active?.id !== CUSTOM_PROVIDER_DIALOG_ID) return
              event.preventDefault()
              requestClose()

              return
            }

            if (event.key !== "Enter" || event.isComposing) return

            // Enter belongs to the sheet's own fields only: a checkbox toggles itself, a button activates itself, and
            // the model search and the add-model form own their own Enter.
            const target = event.target

            if (!(target instanceof HTMLInputElement)) return

            if (!target.closest(".settings-provider-dialog-field")) return

            if (!canSubmit(state(), context)) return

            event.preventDefault()
            submit()
          }}
        >
          <Show when={draft()}>
            {(value) => (
              <>
                <Show when={error()}>
                  {(message) => (
                    <div class="settings-provider-dialog-alert" role="alert">
                      <Icon name="circle-exclamation" size="small" />
                      <span>{message()}</span>
                    </div>
                  )}
                </Show>

                <div class="settings-provider-dialog-grid">
                  <section class="settings-provider-dialog-pane settings-provider-dialog-pane--record">
                    <div class="settings-provider-dialog-group">
                      <div class="settings-provider-dialog-fields">
                        <DialogField
                          id="settings-provider-dialog-base-url"
                          label={language.t("settings.providers.custom.baseURL")}
                          required
                          mono
                          hint={language.t("settings.providers.custom.baseURL.hint")}
                          error={touched.baseURL ? fieldError(baseURLError(value())) : undefined}
                          value={value().baseURL}
                          placeholder={language.t("settings.providers.custom.baseURL.placeholder")}
                          disabled={busy(state())}
                          onInput={changeBaseURL}
                          onBlur={probeOnLeave}
                        />
                        {/* A saved provider's key belongs to its accounts, which the group below edits directly. Keeping
                            the field here as well would leave two places to change one credential. */}
                        <Show when={mode === "create"}>
                          <DialogField
                            id="settings-provider-dialog-api-key"
                            label={language.t("settings.providers.custom.apiKey")}
                            password
                            hint={language.t("settings.providers.custom.apiKey.hint")}
                            value={value().apiKey}
                            placeholder={language.t("settings.providers.custom.apiKey.placeholder")}
                            disabled={busy(state())}
                            onInput={(apiKey) => dispatch({ type: "draft.changed", patch: { apiKey } })}
                          />
                        </Show>
                        <div class="settings-provider-dialog-fields--pair">
                          <DialogField
                            id="settings-provider-dialog-name"
                            label={language.t("settings.providers.custom.name")}
                            value={value().name}
                            placeholder={language.t("settings.providers.custom.name.placeholder")}
                            disabled={busy(state())}
                            onInput={changeName}
                          />
                          <DialogField
                            id="settings-provider-dialog-id"
                            label={language.t("settings.providers.custom.id")}
                            required
                            mono
                            hint={
                              mode === "edit"
                                ? language.t("settings.providers.custom.id.locked")
                                : language.t("settings.providers.custom.id.hint")
                            }
                            error={touched.id ? fieldError(idError(value(), props.taken, mode)) : undefined}
                            value={value().id}
                            placeholder={language.t("settings.providers.custom.id.placeholder")}
                            readOnly={mode === "edit"}
                            disabled={busy(state())}
                            onInput={changeID}
                            onBlur={() => setTouched("id", true)}
                          />
                        </div>
                      </div>
                    </div>

                    {/* The accounts carry the key a saved provider stores, so this group is the only route to it and has
                        to render even before the list arrives. A sheet without it left the key with nowhere to show. */}
                    <Show when={props.accounts}>
                      {(accounts) => (
                        <div class="settings-provider-dialog-group">
                          <div class="settings-provider-dialog-group-head">
                            <h3 class="settings-provider-dialog-group-title">
                              {language.t("settings.providers.account.group")}
                            </h3>
                            <span class="settings-provider-dialog-group-aside">
                              {language.t("settings.providers.account.instant")}
                            </span>
                          </div>
                          <Show when={accounts().items.length === 0}>
                            <p class="settings-provider-dialog-hint">
                              {language.t("settings.providers.account.empty")}
                            </p>
                          </Show>
                          <ProviderAccountList
                            accounts={accounts().items}
                            activeID={pendingActive() ?? accounts().activeID}
                            size="compact"
                            disabled={accountBusy() !== undefined}
                            removeConfirm={(account, final) =>
                              language.t(
                                final
                                  ? "settings.providers.account.removeLast.confirm"
                                  : "settings.providers.account.remove.confirm",
                                { account: account.label },
                              )
                            }
                            onActivate={(account) => void switchAccount(account)}
                            onRename={async (account, label) => {
                              const renamed = await accountActions.rename(account, label)

                              if (renamed) props.onAccountChanged?.()

                              return renamed
                            }}
                            onRemove={(account) => void removeAccount(account)}
                            secret={props.accountSecret}
                            create={props.onCreateAccount}
                          />
                        </div>
                      )}
                    </Show>
                  </section>

                  <section class="settings-provider-dialog-pane settings-provider-dialog-pane--models">
                      <div class="settings-provider-dialog-group">
                        <div class="settings-provider-dialog-group-head">
                          <h3 class="settings-provider-dialog-group-title">
                            {language.t("settings.providers.custom.models")}
                          </h3>
                          <Show when={value().models.length > 0}>
                            <span class="settings-provider-dialog-group-aside settings-provider-dialog-count">
                              {language.plural("settings.providers.custom.models.selected", value().models.length)}
                            </span>
                          </Show>
                        </div>
                        <ProviderModelPicker
                          models={value().models}
                          discovery={discovery()}
                          keyPending={keyPending()}
                          disabled={busy(state())}
                          onToggle={toggleModel}
                          onDiscover={startDiscovery}
                          onAddManual={addManual}
                        />
                        <p class="settings-provider-dialog-hint">
                          {language.t(
                            modelsError(value()) ?? "settings.providers.custom.models.hint",
                          )}
                        </p>
                      </div>
                  </section>
                </div>

              </>
            )}
          </Show>
        </div>
      </DialogBody>

      <DialogFooter>
        {/* Cancel never waits on the request: a save that lands afterwards refreshes the list through the server's
            config.updated event. */}
        <Button variant="neutral" size="normal" disabled={busy(state())} onClick={requestClose}>
          {language.t("common.cancel")}
        </Button>
        <Button
          variant="submit"
          size="normal"
          disabled={busy(state()) || !canSubmit(state(), context)}
          onClick={submit}
        >
          <Show when={busy(state())}>
            <Loader class="size-4" />
          </Show>
          {submitLabel()}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}

/**
 * One labelled control: the label above, the field under it, then the hint or the error that replaces it. A label is
 * never a placeholder, and an error always carries an icon so the field does not rely on colour alone.
 */
function DialogField(props: {
  id: string
  label: string
  value: string
  placeholder?: string
  hint?: string
  error?: string
  required?: boolean
  mono?: boolean
  password?: boolean
  readOnly?: boolean
  disabled?: boolean
  onInput: (value: string) => void
  onBlur?: () => void
}) {
  const language = useLanguage()
  const [revealed, setRevealed] = createSignal(false)
  const description = () => props.id + "-description"
  const type = () => (props.password && !revealed() ? "password" : "text")

  return (
    <div class="settings-provider-dialog-field">
      <label for={props.id} class="settings-provider-dialog-label">
        <span>{props.label}</span>
        <Show when={props.required}>
          <span class="settings-provider-dialog-required" aria-hidden="true">
            *
          </span>
        </Show>
      </label>
      <TextInput
        id={props.id}
        type={type()}
        appearance="large"
        classList={{ "settings-provider-dialog-mono": !!props.mono }}
        value={props.value}
        placeholder={props.placeholder}
        invalid={!!props.error}
        readOnly={props.readOnly}
        disabled={props.disabled}
        spellcheck={false}
        autocapitalize="off"
        autocomplete="off"
        aria-describedby={props.error || props.hint ? description() : undefined}
        aria-required={props.required ? true : undefined}
        onInput={(event) => props.onInput(event.currentTarget.value)}
        onBlur={() => props.onBlur?.()}
        trailing={
          <Show when={props.password}>
            <IconButton
              variant="ghost-muted"
              size="small"
              icon={<Icon name={revealed() ? "outline-eye-slash" : "outline-eye"} />}
              aria-label={language.t(
                revealed() ? "settings.providers.custom.apiKey.hide" : "settings.providers.custom.apiKey.reveal",
              )}
              aria-pressed={revealed()}
              disabled={props.disabled}
              onClick={() => setRevealed((value) => !value)}
            />
          </Show>
        }
      />
      <Show when={props.error}>
        {(message) => (
          <p class="settings-provider-dialog-error" id={description()} role="alert">
            <Icon name="circle-exclamation" size="small" />
            <span>{message()}</span>
          </p>
        )}
      </Show>
      <Show when={!props.error && props.hint}>
        {(hint) => (
          <p class="settings-provider-dialog-hint" id={description()}>
            {hint()}
          </p>
        )}
      </Show>
    </div>
  )
}

/**
 * The server names which kind of read failure it hit, so the sheet can say the same thing in the user's language
 * instead of showing the English message the route carries for other clients. A cause without a known kind keeps that
 * message.
 */
function discoveryFailure(cause: unknown, language: ReturnType<typeof useLanguage>) {
  if (Predicate.hasProperty(cause, "kind") && Predicate.isString(cause.kind)) {
    if (cause.kind === "provider.models.auth") return language.t("settings.providers.custom.models.failed.auth")

    if (cause.kind === "provider.models.address") return language.t("settings.providers.custom.models.failed.address")

    if (cause.kind === "provider.models.timeout") return language.t("settings.providers.custom.models.failed.timeout")

    if (cause.kind === "provider.models.connection")
      return language.t("settings.providers.custom.models.failed.connection")
  }

  return formatServerError(cause, language.t, language.t("settings.providers.custom.models.fetchFailed"))
}

/**
 * Stores the key once the server has registered the provider's integration. Connecting a key dies when the integration
 * is unknown, and the integration only appears after the configuration reload lands, so this waits for it briefly.
 */
async function connectKey(
  server: ReturnType<typeof useServerSDK>,
  directory: string | undefined,
  providerID: string,
  key: string,
) {
  const location = directory ? { directory } : undefined

  // 20 attempts with a short pause is long enough for a reload and still bounded, so the sheet cannot hang.
  for (let attempt = 0; attempt < 20; attempt++) {
    const integration = await server.api.integration.get({ integrationID: providerID, location }).catch(() => undefined)

    if (integration?.data) {
      await server.api.integration.connect.key({ integrationID: providerID, location, key })

      return
    }

    await new Promise((resolve) => setTimeout(resolve, 150))
  }

  throw new Error("The provider integration did not register: " + providerID)
}
