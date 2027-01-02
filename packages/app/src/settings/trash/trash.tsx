import type { Component, JSX } from "solid-js"
import { For, Show, createMemo } from "solid-js"
import { createStore } from "solid-js/store"
import { useQuery } from "@tanstack/solid-query"
import type { SessionInfo } from "@vulkara/client/promise"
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
import { sessionLabel } from "@/session/title"
import { errorMessage } from "@/shell/layout/helpers"
import { showToast } from "@/shell/notifications/toast"
import { SettingsList } from "@/settings/list"
import { SettingsPageHeader } from "@/settings/page-header"
import "@/settings/settings.css"
import "./trash.css"

/** The fields this page reads from a trashed Project; the wire type names the same ones. */
type TrashedProject = { id: string; name?: string; canonical: string }

const DAY = 24 * 60 * 60 * 1000

/** Mirrors the server's retention: a trashed Project or session is deleted for good once seven days have passed. */
const RETENTION = 7 * DAY

/**
 * The trash page: the sessions and Projects deleted from the lists, each with the days it has left. Restoring one
 * brings it back; deleting one here is the permanent step the sweep would take anyway.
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

  const sessionTrash = useQuery(() => {
    const ctx = context()

    return {
      queryKey: [ctx?.sdk.scope, "session-trash"],
      enabled: ctx !== undefined,
      retry: false,
      queryFn: async () => {
        if (!ctx) return []

        // The newest hundred, the same cap the sidebar's archived list uses: past that, the trash would page more
        // than it is worth for the one action a row offers.
        // PMT [270102]: 回收站在服务端排除 btw 隔离会话，不占用百条上限。
        const response = await ctx.sdk.api.session.list({
          trashed: true,
          order: "desc",
          subagent: false,
          btw: false,
          limit: 100,
        })

        return response.data
      },
    }
  })

  // The rows carry how long each entry still has; the count is read when the list changes, not on a timer, because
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

  // A trashed child is listed by the row that took it down: restoring the parent brings it back, so showing it as its
  // own entry would let it be restored into a list its parent is still missing from.
  const sessionRows = createMemo(() => {
    const now = Date.now()
    const all = sessionTrash.data ?? []
    const trashed = new Set(all.map((session) => session.id))

    return all
      .filter((session) => session.parentID === undefined || !trashed.has(session.parentID))
      .map((session) => ({
        session,
        days:
          session.time.trashed === undefined
            ? undefined
            : Math.max(0, Math.ceil((session.time.trashed + RETENTION - now) / DAY)),
      }))
  })

  const name = (project: TrashedProject) => displayName({ name: project.name, worktree: project.canonical })

  // `refreshLists` also invalidates this page's queries, so restoring a row drops it here and puts it back in the
  // lists it came from in one pass.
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

  const restoreSession = async (session: SessionInfo) => {
    const ctx = context()

    if (!ctx || store.busy) return

    setStore("busy", session.id)

    try {
      await ctx.sdk.api.session.restore({ sessionID: session.id })
      refresh()
      showToast({ title: language.t("settings.trash.restored", { name: sessionLabel(session) }) })
    } catch (cause) {
      showToast({
        variant: "error",
        title: language.t("settings.trash.session.restore.failed"),
        description: errorMessage(cause, language.t("settings.trash.session.restore.failed")),
      })
    } finally {
      setStore("busy", undefined)
    }
  }

  const purgeSession = async (session: SessionInfo) => {
    const ctx = context()

    if (!ctx || store.busy) return

    setStore("busy", session.id)

    try {
      await ctx.sdk.api.session.remove({ sessionID: session.id })
      refresh()
      showToast({ title: language.t("settings.trash.session.deleted", { name: sessionLabel(session) }) })
    } catch (cause) {
      showToast({
        variant: "error",
        title: language.t("settings.trash.session.delete.failed"),
        description: errorMessage(cause, language.t("settings.trash.session.delete.failed")),
      })
    } finally {
      setStore("busy", undefined)
    }
  }

  const confirmPurgeSession = (session: SessionInfo) => {
    void dialog.show(() => (
      <ConfirmDialog
        title={language.t("settings.trash.session.delete.title")}
        description={language.t("settings.trash.session.delete.confirm", { name: sessionLabel(session) })}
        confirmLabel={language.t("settings.trash.delete.action")}
        cancelLabel={language.t("common.cancel")}
        tone="danger"
        onConfirm={() => void purgeSession(session)}
      />
    ))
  }

  const expiry = (days: number | undefined) => {
    if (days === undefined) return undefined

    return days === 0
      ? language.t("settings.trash.expires.soon")
      : language.plural("settings.trash.expires", days, { count: days })
  }

  const empty = () =>
    !trash.isPending && !sessionTrash.isPending && rows().length === 0 && sessionRows().length === 0

  return (
    <>
      <SettingsPageHeader
        title={language.t("settings.tab.trash")}
        description={language.t("settings.trash.description")}
        actions={props.headerAction}
      />

      <div class="settings-tab-body">
        <Show
          when={!trash.isError && !sessionTrash.isError}
          fallback={<div class="settings-trash-note">{language.t("settings.trash.loadFailed")}</div>}
        >
          <Show
            when={!empty()}
            fallback={
              <div class="settings-trash-empty">
                <span class="settings-trash-empty-mark">
                  <Icon name="trash" />
                </span>
                <span class="settings-trash-empty-title">{language.t("settings.trash.empty.title")}</span>
                <span class="settings-trash-empty-description">
                  {language.t("settings.trash.empty.description")}
                </span>
              </div>
            }
          >
            <Show when={rows().length > 0}>
              <div class="settings-section">
                <h3 class="settings-section-title">{language.t("settings.trash.projects")}</h3>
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
              </div>
            </Show>

            <Show when={sessionRows().length > 0}>
              <div class="settings-section">
                <h3 class="settings-section-title">{language.t("settings.trash.sessions")}</h3>
                <SettingsList>
                  <For each={sessionRows()}>
                    {(row) => (
                      <div role="listitem" data-component="settings-row">
                        <Icon name="speech-bubble" class="text-v2-icon-icon-muted" />
                        <div data-slot="settings-row-copy">
                          <span data-slot="settings-row-title">{sessionLabel(row.session)}</span>
                          <span data-slot="settings-row-description">{row.session.location.directory}</span>
                        </div>
                        <div data-slot="settings-row-control">
                          <Show when={expiry(row.days)}>
                            {(label) => <span class="settings-trash-expiry">{label()}</span>}
                          </Show>
                          <Button
                            size="small"
                            variant="outline"
                            disabled={store.busy === row.session.id}
                            onClick={() => void restoreSession(row.session)}
                          >
                            {language.t("settings.trash.restore")}
                          </Button>
                          <Tooltip value={language.t("settings.trash.delete.action")} placement="top">
                            <IconButton
                              size="small"
                              variant="ghost"
                              icon={<Icon name="trash" />}
                              aria-label={language.t("settings.trash.delete.action")}
                              disabled={store.busy === row.session.id}
                              onClick={() => confirmPurgeSession(row.session)}
                            />
                          </Tooltip>
                        </div>
                      </div>
                    )}
                  </For>
                </SettingsList>
              </div>
            </Show>
          </Show>
        </Show>
      </div>
    </>
  )
}
