import type { Component, JSX } from "solid-js"
import { For, Show, createMemo } from "solid-js"
import { createStore } from "solid-js/store"
import { useQuery } from "@tanstack/solid-query"
import { Button } from "@vulkara/ui/button"
import { ConfirmDialog } from "@vulkara/ui/confirm-dialog"
import { useDialog } from "@vulkara/ui/context/dialog"
import { Icon } from "@vulkara/ui/icon"
import { IconButton } from "@vulkara/ui/icon-button"
import { displayName } from "@vulkara/ui/project-avatar"
import { ProjectFolder } from "@vulkara/ui/project-folder"
import { Tooltip } from "@vulkara/ui/tooltip"
import { useProjectListsRefresh } from "@/home/projects/lists"
import { useLanguage } from "@/runtime/i18n/language"
import { ServerConnection } from "@/runtime/server/registry"
import { useGlobal } from "@/runtime/server/runtime"
import { errorMessage } from "@/shell/layout/helpers"
import { showToast } from "@/shell/notifications/toast"
import { SettingsList } from "@/settings/list"
import { SettingsPageHeader } from "@/settings/page-header"
import "@/settings/settings.css"
import "./trash.css"

/** The fields this page reads from a trashed Project; the wire type names the same ones. */
type TrashedProject = { id: string; name?: string; canonical: string }

const DAY = 24 * 60 * 60 * 1000

/** Mirrors the server's retention: a trashed Project is deleted for good once seven days have passed. */
const RETENTION = 7 * DAY

/**
 * The trash page: the Projects deleted from the lists, each with the days it has left. Restoring one brings it and its
 * sessions back; deleting one here is the permanent step the sweep would take anyway.
 */
export const SettingsTrash: Component<{ server: ServerConnection.Any; headerAction?: JSX.Element }> = (props) => {
  const language = useLanguage()

  const global = useGlobal()

  const dialog = useDialog()

  const refreshLists = useProjectListsRefresh()

  const [store, setStore] = createStore<{ busy?: string }>({})

  const context = () => global.serverCtx(ServerConnection.key(props.server))

  const trash = useQuery(() => {
    const ctx = context()

    return {
      queryKey: [ctx?.sdk.scope, "project-trash"],
      enabled: ctx !== undefined,
      retry: false,
      queryFn: async () => {
        if (!ctx) return []

        return ctx.sdk.api.experimental.project.trashed()
      },
    }
  })

  // The rows carry how long each Project still has; the count is read when the list changes, not on a timer, because
  // a single day of drift never misstates the retention window to a reader.
  const rows = createMemo(() => {
    const now = Date.now()

    return (trash.data ?? []).map((project) => {
      const trashed = project.time.trashed

      return {
        project,
        days: trashed === undefined ? undefined : Math.max(0, Math.ceil((trashed + RETENTION - now) / DAY)),
      }
    })
  })

  const name = (project: TrashedProject) => displayName({ name: project.name, worktree: project.canonical })

  // `refreshLists` also invalidates this page's query, so it refreshes the rows together with every list a Project
  // change reaches.
  const refresh = () => refreshLists(props.server)

  const restore = async (project: TrashedProject) => {
    const ctx = context()

    if (!ctx || store.busy) return

    setStore("busy", project.id)

    try {
      await ctx.sdk.api.experimental.project.restore({ projectID: project.id })
      refresh()
      showToast({ title: language.t("settings.trash.restored", { name: name(project) }) })
    } catch (cause) {
      showToast({
        variant: "error",
        title: language.t("settings.trash.restore.failed"),
        description: errorMessage(cause, language.t("settings.trash.restore.failed")),
      })
    } finally {
      setStore("busy", undefined)
    }
  }

  const purge = async (project: TrashedProject) => {
    const ctx = context()

    if (!ctx || store.busy) return

    setStore("busy", project.id)

    try {
      await ctx.sdk.api.project.remove({ projectID: project.id })
      refresh()
      showToast({ title: language.t("settings.trash.deleted", { name: name(project) }) })
    } catch (cause) {
      showToast({
        variant: "error",
        title: language.t("settings.trash.delete.failed"),
        description: errorMessage(cause, language.t("settings.trash.delete.failed")),
      })
    } finally {
      setStore("busy", undefined)
    }
  }

  const confirmPurge = (project: TrashedProject) => {
    void dialog.show(() => (
      <ConfirmDialog
        title={language.t("settings.trash.delete.title")}
        description={language.t("settings.trash.delete.confirm", { name: name(project) })}
        confirmLabel={language.t("settings.trash.delete.action")}
        cancelLabel={language.t("common.cancel")}
        tone="danger"
        onConfirm={() => void purge(project)}
      />
    ))
  }

  const expiry = (days: number | undefined) => {
    if (days === undefined) return undefined

    return days === 0
      ? language.t("settings.trash.expires.soon")
      : language.plural("settings.trash.expires", days, { count: days })
  }

  return (
    <>
      <SettingsPageHeader
        title={language.t("settings.tab.trash")}
        description={language.t("settings.trash.description")}
        actions={props.headerAction}
      />

      <div class="settings-tab-body">
        <Show
          when={!trash.isError}
          fallback={<div class="settings-trash-note">{language.t("settings.trash.loadFailed")}</div>}
        >
          <Show
            when={rows().length > 0}
            fallback={
              <Show when={!trash.isPending}>
                <div class="settings-trash-empty">
                  <span class="settings-trash-empty-mark">
                    <Icon name="trash" />
                  </span>
                  <span class="settings-trash-empty-title">{language.t("settings.trash.empty.title")}</span>
                  <span class="settings-trash-empty-description">
                    {language.t("settings.trash.empty.description")}
                  </span>
                </div>
              </Show>
            }
          >
            <SettingsList>
              <For each={rows()}>
                {(row) => (
                  <div role="listitem" data-component="settings-row">
                    <ProjectFolder />
                    <div data-slot="settings-row-copy">
                      <span data-slot="settings-row-title">{name(row.project)}</span>
                      <span data-slot="settings-row-description">{row.project.canonical}</span>
                    </div>
                    <div data-slot="settings-row-control">
                      <Show when={expiry(row.days)}>
                        {(label) => <span class="settings-trash-expiry">{label()}</span>}
                      </Show>
                      <Button
                        size="small"
                        variant="outline"
                        disabled={store.busy === row.project.id}
                        onClick={() => void restore(row.project)}
                      >
                        {language.t("settings.trash.restore")}
                      </Button>
                      <Tooltip value={language.t("settings.trash.delete.action")} placement="top">
                        <IconButton
                          size="small"
                          variant="ghost"
                          icon={<Icon name="trash" />}
                          aria-label={language.t("settings.trash.delete.action")}
                          disabled={store.busy === row.project.id}
                          onClick={() => confirmPurge(row.project)}
                        />
                      </Tooltip>
                    </div>
                  </div>
                )}
              </For>
            </SettingsList>
          </Show>
        </Show>
      </div>
    </>
  )
}
