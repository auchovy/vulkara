import { Select } from "@vulkara/ui/select"
import { Textarea } from "@vulkara/ui/textarea"
import { TextInput } from "@vulkara/ui/text-input"
import { Button } from "@vulkara/ui/button"
import { Icon } from "@vulkara/ui/icon"
import { IconButton } from "@vulkara/ui/icon-button"
import { Loader } from "@vulkara/ui/loader"
import { Show, createEffect, createMemo, onCleanup, type Component } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import type { LocalProject } from "@/shell/state/layout"
import { type ServerConnection, useServers } from "@/runtime/server/registry"
import { useSettingsServers } from "@/settings/servers/inventory"
import { useSettings } from "@/settings/model"
import { useSettingsSurface } from "@/settings/surface"
import { ProjectFolder } from "@vulkara/ui/project-folder"
import { ProjectFolderMissing } from "./project-folder-missing"
import { ProjectOptions } from "./project-options"
import { ProjectKnowledge } from "./project-knowledge"
import { SettingsList } from "@/settings/list"
import { SettingsRow } from "@/settings/row"
import { createEditProjectModel } from "./project-model"
import { useDirectoryPicker } from "@/workspaces/selection/picker"
import "./project.css"

export const SettingsProjectGeneral: Component<{
  project: LocalProject
  server: ServerConnection.Any
  onOpenServer: () => void
  /** Lets the shell ask before a way out throws away an unsaved draft. */
  onDirtyChange: (dirty: boolean) => void
  requestLeave: (next: () => void) => void
}> = (props) => {
  const language = useLanguage()
  const model = createEditProjectModel(props)
  const servers = useSettingsServers()
  const registry = useServers()
  const pickDirectory = useDirectoryPicker()
  const surface = useSettingsSurface()

  createEffect(() => props.onDirtyChange(model.dirty()))
  // The draft dies with the page, so nothing is left to guard once it unmounts.
  onCleanup(() => props.onDirtyChange(false))

  return (
    <>
      <div class="settings-tab-header">
        <div class="settings-tab-header-row">
          <div class="settings-project-heading">
            <span class="settings-project-heading-badge" aria-hidden="true">
              <ProjectFolder class="settings-project-heading-icon" />
            </span>
            <div class="settings-tab-header-copy">
              <h2 class="settings-tab-title truncate">
                <bdi dir="auto">{model.defaultName()}</bdi>
              </h2>
              <div class="settings-project-subtitle">
                <bdi dir="ltr" class="settings-project-path">
                  {props.project.worktree}
                </bdi>
                <Show when={servers().length > 1}>
                  <button type="button" class="project-settings-server-link" onClick={() => props.onOpenServer()}>
                    <bdi dir="auto">{registry.label(props.server)}</bdi>
                  </button>
                </Show>
              </div>
            </div>
          </div>
          <div class="settings-tab-header-actions">
            <ProjectSaveActions
              model={model}
              onCancel={() =>
                props.requestLeave(() => {
                  model.discard()
                  surface.back()
                })
              }
            />
            <ProjectOptions server={props.server} project={props.project} />
          </div>
        </div>
      </div>

      <div class="settings-tab-body settings-project-page" aria-busy={model.saving()}>
        <ProjectFolderMissing />
        <Show when={model.error()}>
          {(message) => (
            <div class="settings-project-save-error" role="alert">
              <Icon name="outline-hexagonal-warning" aria-hidden="true" />
              <span>{message()}</span>
            </div>
          )}
        </Show>
        <SettingsList>
          <SettingsRow
            title={language.t("project.settings.name.title")}
            description={language.t("project.settings.name.description")}
            class="settings-project-field"
          >
            <div class="settings-project-name">
              <TextInput
                data-action="settings-project-name"
                class="!w-full"
                type="text"
                appearance="large"
                value={model.draft().name}
                placeholder={model.pathFolderName()}
                aria-label={language.t("project.settings.name.title")}
                disabled={model.saving()}
                onInput={(event) => model.setField("name", event.currentTarget.value)}
              />
            </div>
          </SettingsRow>

          <Show when={props.project.id !== undefined && props.project.id !== "global"}>
            <SettingsRow
              title={language.t("project.settings.path.title")}
              description={language.t("project.settings.path.description")}
              class="settings-project-field"
            >
              <TextInput
                data-action="settings-project-path"
                class="!w-full [&_[data-slot=text-input-v2-input]]:font-mono"
                type="text"
                appearance="large"
                dir="ltr"
                spellcheck={false}
                value={model.draft().path}
                placeholder={model.pathFolderName()}
                aria-label={language.t("project.settings.path.title")}
                disabled={model.saving()}
                onInput={(event) => model.setField("path", event.currentTarget.value)}
                trailing={
                  <IconButton
                    variant="ghost-muted"
                    size="small"
                    icon={<Icon name="folder" />}
                    aria-label={language.t("project.settings.path.choose")}
                    disabled={model.saving()}
                    onClick={() => {
                      if (model.saving()) return
                      pickDirectory({
                        server: props.server,
                        title: language.t("project.settings.path.choose"),
                        onSelect: (result) => {
                          const selected = Array.isArray(result) ? result[0] : result

                          if (selected) model.setField("path", selected)
                        },
                      })
                    }}
                  />
                }
              />
            </SettingsRow>
          </Show>

          <Show when={props.project.id !== "global"}>
            <SettingsRow
              title={language.t("project.settings.prompt.title")}
              description={language.t("project.settings.prompt.description")}
              class="settings-project-field"
            >
              <Textarea
                data-action="settings-project-prompt"
                class="!w-full"
                rows={6}
                autoResize
                autoResizeMax={360}
                value={model.draft().prompt}
                placeholder={language.t("project.settings.prompt.placeholder")}
                aria-label={language.t("project.settings.prompt.title")}
                spellcheck={false}
                disabled={model.saving()}
                onInput={(event) => model.setField("prompt", event.currentTarget.value)}
              />
            </SettingsRow>
          </Show>

          <SettingsRow
            title={language.t("dialog.project.edit.worktree.startup")}
            description={language.t("project.settings.worktree.startup.description")}
            class="settings-project-field"
          >
            <div class="settings-project-field-body">
              <Textarea
                class="!w-full [&_[data-slot=textarea-v2-textarea]]:font-mono"
                rows={5}
                value={model.draft().startup}
                placeholder={language.t("dialog.project.edit.worktree.startup.placeholder")}
                aria-label={language.t("dialog.project.edit.worktree.startup")}
                spellcheck={false}
                disabled={model.saving()}
                onInput={(event) => model.setField("startup", event.currentTarget.value)}
              />
              <div class="settings-project-field-hint flex flex-col">
                <span>{inlineVariables(language.t("project.settings.worktree.startup.hint.base"))}</span>
                <span>{inlineVariables(language.t("project.settings.worktree.startup.hint.new"))}</span>
              </div>
            </div>
          </SettingsRow>

          <AutoAcceptPermissionsSetting model={model} />
        </SettingsList>

        <Show when={props.project.id !== "global" ? props.project.id : undefined}>
          {(projectID) => (
            <section class="settings-section">
              <h3 class="settings-section-title">{language.t("project.settings.knowledge.title")}</h3>
              <p class="settings-section-description">{language.t("project.settings.knowledge.description")}</p>
              <SettingsList>
                <ProjectKnowledge projectID={projectID()} />
              </SettingsList>
            </section>
          )}
        </Show>
      </div>
    </>
  )
}

// The page writes only on request, so the header carries the two controls that decide a draft: discard and save.
// The check is a short receipt, not a fourth phase, so it replaces the label for a moment instead of adding chrome.
const ProjectSaveActions: Component<{
  model: ReturnType<typeof createEditProjectModel>
  onCancel: () => void
}> = (props) => {
  const language = useLanguage()

  return (
    <>
      <Show when={props.model.dirty() && !props.model.saving()}>
        <Button size="small" variant="ghost" onClick={() => props.onCancel()}>
          {language.t("common.cancel")}
        </Button>
      </Show>
      <Button
        size="small"
        variant="contrast"
        class="settings-project-save"
        data-action="settings-project-save"
        disabled={!props.model.dirty() || props.model.saving()}
        onClick={() => props.model.save()}
      >
        <Show
          when={!props.model.saving()}
          fallback={<Loader class="size-4" aria-hidden="true" />}
        >
          <Show when={props.model.status() === "saved"} fallback={language.t("common.save")}>
            <Icon name="check" aria-hidden="true" />
          </Show>
        </Show>
      </Button>
    </>
  )
}

// A project uses the app-wide default unless it is explicitly turned on or off here. The choice is part of the
// draft, so it commits with the same Save button as the text fields instead of writing the moment it is picked.
const AutoAcceptPermissionsSetting: Component<{ model: ReturnType<typeof createEditProjectModel> }> = (props) => {
  const language = useLanguage()
  const settings = useSettings()

  const options = createMemo(() => [
    {
      value: undefined,
      label: settings.permissions.autoApproveDefault()
        ? language.t("project.settings.autoAccept.default.on")
        : language.t("project.settings.autoAccept.default.off"),
    },
    { value: true, label: language.t("project.settings.autoAccept.on") },
    { value: false, label: language.t("project.settings.autoAccept.off") },
  ])

  return (
    <SettingsRow
      title={language.t("command.permissions.autoaccept.enable")}
      description={language.t("project.settings.autoAccept.description")}
    >
      <Select
        data-action="settings-project-auto-accept-permissions"
        options={options()}
        current={options().find((option) => option.value === props.model.draft().autoApprove)}
        value={(option) => String(option.value)}
        label={(option) => option.label}
        placement="bottom-end"
        gutter={6}
        disabled={props.model.saving()}
        onSelect={(option) => option && props.model.setField("autoApprove", option.value)}
      />
    </SettingsRow>
  )
}

function inlineVariables(text: string) {
  return text
    .split(/(\$[A-Z][A-Z0-9_]*)/g)
    .map((part, index) => (index % 2 === 0 ? part : <code dir="ltr">{part}</code>))
}
