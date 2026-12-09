import { Button } from "@vulkara/ui/button"
import { useFilteredList } from "@vulkara/ui/hooks"
import { Loader } from "@vulkara/ui/loader"
import { Switch } from "@vulkara/ui/switch"
import { type Component, createEffect, createMemo, For, type JSX, Show } from "solid-js"

import { Schema } from "effect"
import { Persistence } from "@/runtime/persistence/schema"
import { useLanguage } from "@/runtime/i18n/language"
import { useModels } from "@/providers/models/models"
import { useServerSDK } from "@/runtime/server/client"
import { popularProviders, useProviders } from "@/providers/catalog/providers"
import { Persist, persisted } from "@/runtime/persistence/storage"
import { SettingsList } from "@/settings/list"
import { SettingsRow } from "@/settings/row"
import { CONSOLE_GROUP_KEY, consoleModelGroup, ProviderModelSections } from "@/providers/models/provider-group"
import { SettingsSearchEmpty } from "@/settings/search-empty"
import { SettingsSearchField } from "@/settings/search-field"
import { settingsScroller } from "@/settings/scroller"

import { SettingsPageHeader } from "@/settings/page-header"
import "@/settings/settings.css"

type ModelItem = ReturnType<ReturnType<typeof useModels>["list"]>[number]

export const ModelProvidersSchema = Schema.Struct({
  collapsed: Persistence.record(Persistence.fallback(Schema.Boolean, () => false)),
})

export const SettingsModels: Component<{
  active?: boolean
  provider?: string
  onReveal?: () => void
  headerAction?: JSX.Element
}> = (props) => {
  const language = useLanguage()
  const models = useModels()
  const serverSdk = useServerSDK()
  // Settings pages read the server-wide catalog, as the Providers page does with an undefined directory.
  const providers = useProviders(() => undefined)

  const [store, setStore] = persisted(
    Persist.serverGlobal(serverSdk.scope, "settings-v2.models.providers"),
    ModelProvidersSchema,
    { collapsed: {} },
  )

  const sections = new Map<string, HTMLElement>()

  const list = useFilteredList<ModelItem>({
    items: (_filter) => models.list(),
    key: (x) => `${x.provider.id}:${x.id}`,
    filterKeys: ["provider.name", "name", "id"],
    sortBy: (a, b) => a.name.localeCompare(b.name),
    groupBy: (x) => x.provider.id,
    sortGroupsBy: (a, b) => {
      const aIndex = popularProviders.indexOf(a.category)
      const bIndex = popularProviders.indexOf(b.category)
      const aPopular = aIndex >= 0
      const bPopular = bIndex >= 0

      if (aPopular && !bPopular) return -1

      if (!aPopular && bPopular) return 1

      if (aPopular && bPopular) return aIndex - bIndex

      const aName = a.items[0].provider.name
      const bName = b.items[0].provider.name

      return aName.localeCompare(bName)
    },
  })

  const managed = createMemo(() => consoleModelGroup(models.list()))
  const searching = () => list.filter().length > 0
  const expanded = (key: string) => searching() || !store.collapsed[key]

  const setProviderVisibility = (providerID: string, visible: boolean) =>
    models
      .list()
      .filter((item) => item.provider.id === providerID)
      .forEach((item) => models.setVisibility({ providerID, modelID: item.id }, visible))

  function ModelRows(props: { items: ModelItem[] }) {
    return (
      <SettingsList variant="catalog">
        <For each={props.items}>
          {(item) => {
            const key = { providerID: item.provider.id, modelID: item.id }

            return (
              <SettingsRow
                title={
                  <span
                    ref={(element) => {
                      // Only a truncated name needs the native tooltip; a short one would pop a redundant title, and
                      // the row's accessible name already comes from `aria-labelledby`.
                      // The ellipsis lives on the title slot, not on this inline box: an inline element has no layout
                      // box, so both clientWidth and scrollWidth read zero and no name would ever get a tooltip.
                      requestAnimationFrame(() => {
                        const target = element.parentElement ?? element
                        target.title = target.scrollWidth > target.clientWidth ? item.name : ""
                      })
                    }}
                  >
                    {item.name}
                  </span>
                }
                description=""
              >
                <div>
                  <Switch
                    checked={models.visible(key)}
                    onChange={(checked) => models.setVisibility(key, checked)}
                    hideLabel
                  >
                    {item.name}
                  </Switch>
                </div>
              </SettingsRow>
            )
          }}
        </For>
      </SettingsList>
    )
  }

  createEffect(() => {
    if (!props.active || !props.provider) return
    const provider = props.provider

    if (list.filter()) {
      list.clear()

      return
    }

    if (!list.grouped.latest.some((group) => group.category === provider)) return
    const section = sections.get(provider)

    if (!section?.isConnected) return

    // Expand only the path to the target so the saved layout of other providers is kept.
    if (managed()?.providers.some((item) => item.id === provider)) setStore("collapsed", CONSOLE_GROUP_KEY, false)
    setStore("collapsed", provider, false)
    requestAnimationFrame(() => {
      const panel = section.closest<HTMLElement>(".settings-panel")
      const header = panel?.querySelector<HTMLElement>(".settings-tab-header")

      if (panel && header) {
        settingsScroller(panel).scrollBy({
          top: section.getBoundingClientRect().top - header.getBoundingClientRect().bottom - 24,
        })
      } else {
        section.scrollIntoView({ block: "start" })
      }

      section
        .querySelector<HTMLElement>(".provider-model-group-trigger, .settings-models-group-trigger")
        ?.focus({ preventScroll: true })
      props.onReveal?.()
    })
  })

  return (
    <>
      <SettingsPageHeader
        stacked
        title={language.t("settings.models.title")}
        description={language.t("settings.models.description")}
        actions={props.headerAction}
      >
        <SettingsSearchField
          value={list.filter()}
          active={props.active ?? true}
          onInput={list.onInput}
          placeholder={language.t("dialog.model.search.placeholder")}
        />
      </SettingsPageHeader>

      <div class="settings-tab-body settings-models">
        {/* `list` reads a synchronous array, so its own loading flag never shows. Wait for both provider catalogs
            instead, or the first paint reports "No model results" while they are still syncing. A failed sync leaves
            both lists undefined for good, so the failure owns this branch and keeps the retry reachable. */}
        <Show
          when={providers.error() === undefined}
          fallback={
            <div class="settings-models-status">
              <span>{language.t("settings.providers.catalog.failed")}</span>
              <Button size="small" variant="neutral" onClick={() => providers.retry()}>
                {language.t("common.retry")}
              </Button>
            </div>
          }
        >
          <Show
            when={providers.ready()}
            fallback={
              <div class="settings-models-status">
                <Loader class="size-4" />
                <span>
                  {language.t("common.loading")}
                  {language.t("common.loading.ellipsis")}
                </span>
              </div>
            }
          >
            <Show
              when={list.flat().length > 0}
              fallback={
                <Show
                  when={list.filter()}
                  fallback={<div class="settings-models-status">{language.t("dialog.model.empty")}</div>}
                >
                  <div class="settings-tab-search-empty">
                    <SettingsSearchEmpty query={list.filter()} />
                  </div>
                </Show>
              }
            >
              <ProviderModelSections
                groups={list.grouped.latest}
                managed={managed()}
                expanded={expanded}
                disabled={searching()}
                onExpandedChange={(key, value) => setStore("collapsed", key, !value)}
                onSetVisibility={setProviderVisibility}
                ref={(providerID, element) => sections.set(providerID, element)}
                rows={(items) => <ModelRows items={items} />}
              />
            </Show>
          </Show>
        </Show>
      </div>
    </>
  )
}
