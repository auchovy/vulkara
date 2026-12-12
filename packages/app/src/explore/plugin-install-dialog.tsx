import { Button } from "@vulkara/ui/button"
import { PluginGlyph } from "@/runtime/plugin/plugin-icon"
import type { CatalogPlugin, CatalogVersion } from "@/explore/catalog"
import { useDialog } from "@vulkara/ui/context/dialog"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitleGroup } from "@vulkara/ui/dialog"
import { Progress } from "@vulkara/ui/progress"
import { TextInput } from "@vulkara/ui/text-input"
import { For, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { useLanguage } from "@/runtime/i18n/language"
import { useServerSDK } from "@/runtime/server/client"
import { showToast } from "@/shell/notifications/toast"

/**
 * One-step plugin installation. A catalog entry arrives with its package; a manual install asks for one field.
 * Submitting writes the package into the shared config, and the server installs and loads it from there.
 *
 * An `integrated` entry ships inside the app, so its config entry enables code that is already present: the dialog
 * says so instead of naming a package, and the success message reports the plugin as enabled.
 */
export function PluginInstallDialog(props: {
  package?: string
  name?: string
  integrated?: boolean
  /** A `.vix` bundle: the host unpacks the file itself, so there is no package to write into the config. */
  bundle?: { file: string; format: "vix" }
  /** Plugin id a bundle install targets. */
  id?: string
  /** The catalog entry a bundle install renders. */
  entry?: CatalogPlugin
  /** Every version this entry has, newest first. */
  versions?: readonly CatalogVersion[]
  /** The id is already installed and this release replaces it, so every label says update instead of install. */
  updating?: boolean
  onInstalled?: () => void
}) {
  const language = useLanguage()
  const dialog = useDialog()
  const server = useServerSDK()
  const [state, setState] = createStore({ package: "", busy: false, error: "" })

  if (props.bundle && props.entry)
    return (
      <BundleInstallDialog
        entry={props.entry}
        versions={props.versions}
        updating={props.updating}
        onInstalled={props.onInstalled}
      />
    )

  const target = () => (props.package ?? state.package).trim()

  const submit = async () => {
    if (state.busy) return

    if (!target()) return setState("error", language.t("explore.plugins.install.required"))

    setState({ busy: true, error: "" })

    try {
      await server.api.experimental.config.update({ plugins: [target()] })
      dialog.close()
      props.onInstalled?.()
      showToast({
        variant: "success",
        title: language.t(props.integrated ? "explore.plugins.enabled" : "explore.plugins.install.success", {
          name: props.name ?? target(),
        }),
      })
    } catch (error) {
      setState({ busy: false, error: error instanceof Error ? error.message : String(error) })
    }
  }

  return (
    <Dialog fit>
      <DialogHeader hideClose>
        <DialogTitleGroup
          title={language.t(props.integrated ? "explore.plugins.enable.title" : "explore.plugins.install.title")}
          description={language.t(
            props.integrated ? "explore.plugins.enable.description" : "explore.plugins.install.description",
          )}
        />
      </DialogHeader>

      <DialogBody flush class="explore-install-body">
        <Show
          when={props.package}
          fallback={
            <label class="explore-field">
              <span class="explore-field-label">{language.t("explore.plugins.install.package")}</span>
              <TextInput
                autofocus
                appearance="large"
                value={state.package}
                placeholder={language.t("explore.plugins.install.package.placeholder")}
                aria-label={language.t("explore.plugins.install.package")}
                autocomplete="off"
                spellcheck={false}
                onInput={(event) => setState("package", event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void submit()
                }}
              />
            </label>
          }
        >
          {(value) => (
            <div class="explore-install-target">
              <span class="explore-install-target-name">{props.name ?? value()}</span>
              <Show
                when={!props.integrated}
                fallback={
                  <span class="explore-install-target-package">{language.t("explore.plugins.install.integrated")}</span>
                }
              >
                <span class="explore-install-target-package" dir="ltr">
                  {value()}
                </span>
              </Show>
            </div>
          )}
        </Show>

        <p class="explore-install-text">
          {language.t(props.integrated ? "explore.plugins.enable.watching" : "explore.plugins.install.watching")}
        </p>

        <Show when={state.error}>
          {(message) => (
            <p class="explore-form-error" role="alert">
              {message()}
            </p>
          )}
        </Show>
      </DialogBody>

      <DialogFooter>
        <Button variant="neutral" disabled={state.busy} onClick={() => dialog.close()}>
          {language.t("explore.plugins.install.cancel")}
        </Button>
        <Button variant="submit" disabled={state.busy} aria-busy={state.busy} onClick={() => void submit()}>
          {language.t(props.integrated ? "explore.plugins.enable.submit" : "explore.plugins.install.submit")}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}

/**
 * The dialog's words. The flow is the same whether the release is not loaded yet or replaces the one that is; only
 * the labels differ, so they sit together instead of as ternaries at each call site.
 */
const COPY = {
  install: {
    title: "explore.plugins.install.title",
    submit: "explore.plugins.bundle.install",
    busy: "explore.plugins.bundle.installing",
    success: "explore.plugins.bundle.success",
  },
  update: {
    title: "explore.plugins.update.title",
    submit: "explore.plugins.update.submit",
    busy: "explore.plugins.update.installing",
    success: "explore.plugins.update.success",
  },
} as const

/** One button: the server finds the bundle, verifies it and unpacks it. Nothing for the user to configure. */
function BundleInstallDialog(props: {
  entry: CatalogPlugin
  versions?: readonly CatalogVersion[]
  updating?: boolean
  onInstalled?: () => void
}) {
  const language = useLanguage()
  const dialog = useDialog()
  const server = useServerSDK()
  const copy = () => COPY[props.updating ? "update" : "install"]

  const [state, setState] = createStore({
    version: props.entry.version ?? props.versions?.[0]?.version ?? "",
    busy: false,
    error: "",
  })

  const submit = async () => {
    if (state.busy) return
    setState({ busy: true, error: "" })

    try {
      const chosen = props.versions?.find((version) => version.version === state.version) ?? props.versions?.[0]
      await server.api.experimental.plugin.bundle({
        id: props.entry.id,
        version: state.version || undefined,
        ...download(chosen),
      })
      dialog.close()
      props.onInstalled?.()
      showToast({
        variant: "success",
        title: language.t(copy().success, { name: props.entry.name }),
      })

      // The interpreter environment lives in the server, so installing is done before it is ready; say that instead of
      // holding the dialog open for a download.
      if (props.entry.runtime)
        showToast({
          variant: "default",
          title: language.t("explore.plugins.runtime.preparingToast", { name: props.entry.name }),
        })
    } catch (error) {
      // The server's message names the real cause; keep the console line for a bug report.
      console.error("plugin install failed", error)
      const message = error instanceof Error ? error.message : String(error)
      setState({
        busy: false,
        error: unsupported(message)
          ? language.t("explore.plugins.unsupported")
          : message || language.t("explore.plugins.bundle.failed"),
      })
    }
  }

  const skills = () => props.entry.skills?.map((skill) => skill.name).join("、") ?? ""

  return (
    <Dialog fit>
      <DialogHeader hideClose>
        <DialogTitleGroup title={language.t(copy().title)} />
      </DialogHeader>

      <DialogBody flush class="explore-install-body">
        <Show when={state.busy}>
          <Progress indeterminate aria-label={language.t(copy().busy)} />
        </Show>

        <div class="explore-install-head">
          <span class="explore-install-head-icon">
            <PluginGlyph icon={props.entry.icon} size={24} />
          </span>
          <div class="explore-install-head-text">
            <span class="explore-install-target-name">{props.entry.name}</span>
            <span class="explore-install-target-package">
              {props.entry.version ? `v${props.entry.version}` : props.entry.id}
            </span>
          </div>
        </div>

        <p class="explore-install-text">{props.entry.description}</p>

        <dl class="explore-install-facts">
          <Show when={state.version}>
            {(version) => (
              <div>
                <dt>{language.t("explore.plugins.facts.version")}</dt>
                <dd>
                  <Show when={props.versions && props.versions.length > 1} fallback={<span>v{version()}</span>}>
                    <span class="explore-version-options">
                      <For each={props.versions}>
                        {(item) => (
                          <button
                            type="button"
                            class="explore-version-option"
                            data-selected={item.version === state.version ? "" : undefined}
                            onClick={() => setState("version", item.version)}
                          >
                            v{item.version}
                          </button>
                        )}
                      </For>
                    </span>
                  </Show>
                </dd>
              </div>
            )}
          </Show>
          <Show when={props.entry.tools?.length}>
            <div>
              <dt>{language.t("explore.plugins.facts.tools")}</dt>
              <dd dir="ltr">{props.entry.tools?.join("、")}</dd>
            </div>
          </Show>
          <Show when={skills()}>
            {(names) => (
              <div>
                <dt>{language.t("explore.plugins.facts.skills")}</dt>
                <dd>{names()}</dd>
              </div>
            )}
          </Show>
        </dl>

        <Show when={state.error}>
          {(message) => (
            <p class="explore-form-error" role="alert">
              {message()}
            </p>
          )}
        </Show>
      </DialogBody>

      <DialogFooter>
        <Button variant="neutral" disabled={state.busy} onClick={() => dialog.close()}>
          {language.t("explore.plugins.install.cancel")}
        </Button>
        <Button variant="submit" disabled={state.busy} aria-busy={state.busy} onClick={() => void submit()}>
          {language.t(state.busy ? copy().busy : copy().submit)}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}

/** A server built before this feature answers 404 for the route, which the user fixes by updating it. */
function unsupported(message: string) {
  return /\b404\b|not found/i.test(message)
}

/**
 * The published file behind the chosen version, when a registry serves one. A version that exists only on this
 * machine has no download, and the server installs the local bundle as before.
 */
function download(version: CatalogVersion | undefined) {
  if (version?.url === undefined) return {}

  return { bundle: { url: version.url, sha256: version.sha256, size: version.size } }
}
