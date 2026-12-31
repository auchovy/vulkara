import { Component, For, Show } from "solid-js"
import { Icon } from "@vulkara/ui/icon"
import { Select } from "@vulkara/ui/select"
import { FontPicker } from "./font-picker"
import { useLanguage } from "@/runtime/i18n/language"
import { SettingsList } from "@/settings/list"
import { SettingsRow } from "@/settings/row"
import { createAppearanceSettingsController, type AppearanceSettingsController } from "@/settings/general/controllers"
import { SettingsPageHeader } from "@/settings/page-header"
import "@/settings/settings.css"
import "./appearance.css"

// The scheme is one choice, so each option shows the light it stands for instead of naming it in a menu.
const schemeOptions = [
  { value: "light", label: "theme.scheme.light", icon: "sun" },
  { value: "dark", label: "theme.scheme.dark", icon: "moon" },
  { value: "system", label: "theme.scheme.system", icon: "monitor" },
] as const

// PMT [261231]: 主题可切换的选项，名称走 i18n。
const themeOptions = [
  { value: "vulkara" as const, label: "theme.name.vulkara" as const },
  { value: "vulkara-v2" as const, label: "theme.name.vulkara-v2" as const },
]

const reduceMotionOptions = [
  { value: "system" as const, label: "settings.appearance.row.reduceMotion.system" as const },
  { value: "always" as const, label: "settings.appearance.row.reduceMotion.always" as const },
  { value: "never" as const, label: "settings.appearance.row.reduceMotion.never" as const },
]

const fontSizeOptions = [12, 13, 14, 16]

const fontSettings = {
  ui: {
    action: "settings-ui-font",
    title: "settings.general.row.uiFont.title",
    description: "settings.general.row.uiFont.description",
  },
  code: {
    action: "settings-code-font",
    title: "settings.general.row.font.title",
    description: "settings.general.row.font.description",
  },
  terminal: {
    action: "settings-terminal-font",
    title: "settings.general.row.terminalFont.title",
    description: "settings.general.row.terminalFont.description",
  },
} as const

const FontSetting: Component<{
  kind: keyof typeof fontSettings
  fonts: AppearanceSettingsController["fonts"]
}> = (props) => {
  const language = useLanguage()
  const config = () => fontSettings[props.kind]
  const field = () => props.fonts[props.kind]

  return (
    <SettingsRow title={language.t(config().title)} description={language.t(config().description)}>
      <div class="settings-font-field">
        <FontPicker
          action={config().action}
          label={language.t(config().title)}
          value={field().value()}
          family={field().family()}
          monospaceFirst={props.kind !== "ui"}
          onSelect={(family) => field().set(family)}
        />
      </div>
    </SettingsRow>
  )
}

export const SettingsAppearance: Component = () => {
  const language = useLanguage()
  const appearance = createAppearanceSettingsController()

  return (
    <>
      <SettingsPageHeader
        title={language.t("settings.general.section.appearance")}
        description={language.t("settings.appearance.description")}
      />

      <div class="settings-tab-body">
        <div class="settings-section">
          <h3 class="settings-section-title">{language.t("settings.general.section.appearance")}</h3>
          <div
            class="settings-scheme-cards"
            role="radiogroup"
            aria-label={language.t("settings.general.section.appearance")}
            data-action="settings-color-scheme"
          >
            <For each={schemeOptions}>
              {(option) => (
                <button
                  type="button"
                  role="radio"
                  aria-checked={appearance.scheme.current() === option.value ? "true" : "false"}
                  class="settings-scheme-card"
                  onClick={() => appearance.scheme.select(option.value)}
                >
                  <Icon name={option.icon} />
                  <span>{language.t(option.label)}</span>
                </button>
              )}
            </For>
          </div>
          {/* PMT [261231]: 主题切换配置项，可在 vulkara 与 vulkara-v2 间切换。 */}
          <SettingsList>
            <SettingsRow
              title={language.t("settings.appearance.row.theme.title")}
              description={language.t("settings.appearance.row.theme.description")}
            >
              <Select
                data-action="settings-theme"
                options={themeOptions}
                current={themeOptions.find((option) => option.value === appearance.theme.current())}
                placement="bottom-end"
                gutter={6}
                value={(option) => option.value}
                label={(option) => language.t(option.label)}
                onSelect={(option) => option && appearance.theme.select(option.value)}
              />
            </SettingsRow>
          </SettingsList>
        </div>

        <div class="settings-section">
          <h3 class="settings-section-title">{language.t("settings.appearance.section.fonts")}</h3>
          <SettingsList>
            <FontSetting kind="ui" fonts={appearance.fonts} />
            <FontSetting kind="code" fonts={appearance.fonts} />
            <FontSetting kind="terminal" fonts={appearance.fonts} />
          </SettingsList>
        </div>

        <div class="settings-section">
          <h3 class="settings-section-title">{language.t("settings.appearance.section.display")}</h3>
          <SettingsList>
            <SettingsRow
              title={language.t("settings.appearance.row.fontSize.title")}
              description={language.t("settings.appearance.row.fontSize.description")}
            >
              <Select
                data-action="settings-font-size"
                options={fontSizeOptions}
                current={appearance.fontSize.current()}
                placement="bottom-end"
                gutter={6}
                value={(size) => String(size)}
                label={(size) => String(size)}
                onSelect={(size) => size && appearance.fontSize.select(size)}
              />
            </SettingsRow>

            <Show when={appearance.zoom.available()}>
              <SettingsRow
                title={language.t("settings.appearance.row.zoom.title")}
                description={language.t("settings.appearance.row.zoom.description")}
              >
                <Select
                  data-action="settings-zoom"
                  options={appearance.zoom.options}
                  current={appearance.zoom.current()}
                  placement="bottom-end"
                  gutter={6}
                  value={(level) => String(level)}
                  label={appearance.zoom.label}
                  onSelect={(level) => level && appearance.zoom.select(level)}
                />
              </SettingsRow>
            </Show>

            <SettingsRow
              title={language.t("settings.appearance.row.reduceMotion.title")}
              description={language.t("settings.appearance.row.reduceMotion.description")}
            >
              <Select
                data-action="settings-reduce-motion"
                options={reduceMotionOptions}
                current={reduceMotionOptions.find((option) => option.value === appearance.reduceMotion.current())}
                placement="bottom-end"
                gutter={6}
                value={(option) => option.value}
                label={(option) => language.t(option.label)}
                onSelect={(option) => option && appearance.reduceMotion.select(option.value)}
              />
            </SettingsRow>
          </SettingsList>
        </div>
      </div>
    </>
  )
}
