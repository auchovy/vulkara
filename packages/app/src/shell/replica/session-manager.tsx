import { createMemo, For, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { Badge } from "@vulkara/ui/badge"
import { Button } from "@vulkara/ui/button"
import { Checkbox } from "@vulkara/ui/checkbox"
import { ConfirmDialog } from "@vulkara/ui/confirm-dialog"
import { useDialog } from "@vulkara/ui/context/dialog"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitleGroup } from "@vulkara/ui/dialog"
import { Icon } from "@vulkara/ui/icon"
import { IconButton } from "@vulkara/ui/icon-button"
import { displayName } from "@vulkara/ui/project-avatar"
import { Tooltip } from "@vulkara/ui/tooltip"
import { useLanguage } from "@/runtime/i18n/language"
import { useServers } from "@/runtime/server/registry"
import { usePinnedSessions } from "@/session/pins"
import { sessionTreeIDs } from "@/session/requests/session-request-tree"
import { createSessionInbox, inboxArchived, type InboxEntry } from "@/shell/titlebar/inbox-model"
import { sessionTabTitle } from "@/shell/titlebar/tab-title"
import "./session-manager.css"

/** One project's sessions, keyed the way the sidebar groups them. */
function sessionGroup(entry: InboxEntry) {
  const project = entry.ctx.projects.forSession(entry.session)
  const directory = project?.worktree ?? entry.session.location.directory

  return {
    key: `${entry.server}\0${project?.id ?? directory}`,
    name: project ? displayName(project) : directory.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || directory,
  }
}

/**
 * The session manager: every session across the visible servers, grouped into foldable project sections like the
 * sidebar, so a whole folder can be archived, restored or deleted in one pass. Archived sessions stay reachable here
 * after they leave the workspace and the sidebar.
 */
export function SessionManagerDialog() {
  const language = useLanguage()
  const dialog = useDialog()
  const inbox = createSessionInbox({ archived: true })
  const servers = useServers()
  const pins = usePinnedSessions()

  const [state, setState] = createStore<{ picked: Record<string, boolean>; collapsed: Record<string, boolean> }>({
    picked: {},
    collapsed: {},
  })

  const title = (entry: InboxEntry) => sessionTabTitle(entry.session.title, language.t("session.tab.session"))

  const tag = (entry: InboxEntry) => servers.tag(entry.conn)

  // Groups follow the inbox order (most recently updated first), so the project you touched last heads the list.
  const groups = createMemo(() => {
    const groups = new Map<string, { key: string; name: string; entries: InboxEntry[] }>()

    for (const entry of inbox.entries()) {
      const { key, name } = sessionGroup(entry)
      const existing = groups.get(key)

      if (existing) existing.entries.push(entry)
      else groups.set(key, { key, name, entries: [entry] })
    }

    return [...groups.values()]
  })

  const selected = createMemo(() => inbox.entries().filter((entry) => state.picked[entry.key] === true))

  const archived = createMemo(() => selected().filter(inboxArchived))

  const active = createMemo(() => selected().filter((entry) => !inboxArchived(entry)))

  const allSelected = createMemo(
    () => inbox.entries().length > 0 && selected().length === inbox.entries().length,
  )

  const someSelected = createMemo(() => selected().length > 0 && !allSelected())

  const setMany = (entries: Iterable<InboxEntry>, value: boolean) => {
    for (const entry of entries) setState("picked", entry.key, value)
  }

  const tickState = (entries: InboxEntry[]) => {
    const on = entries.filter((entry) => state.picked[entry.key] === true).length

    return { checked: entries.length > 0 && on === entries.length, indeterminate: on > 0 && on < entries.length }
  }

  const archive = () => {
    const chosen = active()

    if (chosen.length === 0) return
    setMany(chosen, false)
    chosen.forEach((entry) => void inbox.archive(entry))
  }

  const unarchive = () => {
    const chosen = archived()

    if (chosen.length === 0) return
    setMany(chosen, false)
    chosen.forEach((entry) => void inbox.unarchive(entry))
  }

  const remove = () => {
    const chosen = selected()

    if (chosen.length === 0) return

    void dialog.show(() => (
      <ConfirmDialog
        title={language.t("replica.bulkDelete.title")}
        description={language.plural("replica.sessionManager.delete.confirm", chosen.length)}
        confirmLabel={language.plural("replica.bulkDelete.confirm", chosen.length)}
        cancelLabel={language.t("common.cancel")}
        tone="danger"
        onConfirm={() => {
          setMany(chosen, false)
          chosen.forEach((entry) => {
            pins.remove(sessionTreeIDs(entry.ctx.data.session.list(), entry.session.id))
            void inbox.trash(entry)
          })
        }}
      />
    ))
  }

  return (
    <Dialog fit containerClass="session-manager-dialog">
      <DialogHeader>
        <DialogTitleGroup
          title={language.t("replica.sessionManager.title")}
          description={language.plural("replica.sessionManager.count", inbox.entries().length)}
        />
      </DialogHeader>
      <DialogBody>
        <Show
          when={groups().length > 0}
          fallback={
            <div data-slot="session-manager-empty">
              <span data-slot="session-manager-empty-icon">
                <Icon name="archive-box" />
              </span>
              <span data-slot="session-manager-empty-title">{language.t("replica.sessionManager.empty")}</span>
              <span data-slot="session-manager-empty-description">
                {language.t("replica.sessionManager.empty.description")}
              </span>
            </div>
          }
        >
          <div data-slot="session-manager-list">
            <For each={groups()}>
              {(group) => {
                const collapsed = () => state.collapsed[group.key] === true

                return (
                  <section data-slot="session-manager-group">
                    <div data-slot="session-manager-group-head">
                      <IconButton
                        data-slot="session-manager-toggle"
                        variant="ghost-muted"
                        size="small"
                        aria-expanded={!collapsed()}
                        aria-label={language.t(
                          collapsed() ? "replica.sessionManager.expand" : "replica.sessionManager.collapse",
                        )}
                        icon={<Icon name="chevron-down" size="small" />}
                        onClick={() => setState("collapsed", group.key, !collapsed())}
                      />
                      <Checkbox
                        appearance="compact"
                        class="min-w-0 flex-1"
                        checked={tickState(group.entries).checked}
                        indeterminate={tickState(group.entries).indeterminate}
                        onChange={(value) => setMany(group.entries, value)}
                      >
                        <span data-slot="session-manager-group-title">
                          <Icon name="folder" class="shrink-0 text-v2-icon-icon-muted" />
                          <span class="min-w-0 truncate">{group.name}</span>
                        </span>
                      </Checkbox>
                      <span data-slot="session-manager-count">{group.entries.length}</span>
                    </div>
                    <Show when={!collapsed()}>
                      <div data-slot="session-manager-children">
                        <For each={group.entries}>
                          {(entry) => (
                            <div
                              data-slot="session-manager-row"
                              data-selected={state.picked[entry.key] === true ? "" : undefined}
                              data-archived={inboxArchived(entry) ? "" : undefined}
                            >
                              <Checkbox
                                appearance="compact"
                                class="min-w-0 flex-1"
                                checked={state.picked[entry.key] === true}
                                onChange={(value) => setState("picked", entry.key, value)}
                              >
                                <span data-slot="session-manager-row-title" dir="auto" class="min-w-0 flex-1 truncate">
                                  {title(entry)}
                                </span>
                              </Checkbox>
                              <Show when={inboxArchived(entry)}>
                                <Badge variant="subtle" class="shrink-0">
                                  {language.t("replica.sessionManager.archived")}
                                </Badge>
                              </Show>
                              <Show when={tag(entry)}>
                                {(value) => <span data-slot="session-manager-server">{value()}</span>}
                              </Show>
                              <Tooltip placement="top" value={language.t("menu.action.open")}>
                                <IconButton
                                  variant="ghost"
                                  size="small"
                                  data-slot="session-manager-open"
                                  icon={<Icon name="arrow-up-right" size="small" />}
                                  aria-label={`${language.t("menu.action.open")} ${title(entry)}`}
                                  onClick={() => {
                                    dialog.close()
                                    inbox.open(entry)
                                  }}
                                />
                              </Tooltip>
                            </div>
                          )}
                        </For>
                      </div>
                    </Show>
                  </section>
                )
              }}
            </For>
          </div>
        </Show>
      </DialogBody>
      <Show when={groups().length > 0}>
        <DialogFooter>
          <div data-slot="session-manager-selection">
            <Checkbox
              appearance="compact"
              checked={allSelected()}
              indeterminate={someSelected()}
              onChange={(value) => setMany(inbox.entries(), value)}
            >
              <span>{language.t("replica.sessionManager.selectAll")}</span>
            </Checkbox>
            <span data-slot="session-manager-selected" data-active={selected().length > 0 ? "" : undefined}>
              {language.plural("replica.sessionManager.selected", selected().length)}
            </span>
          </div>
          <div data-slot="session-manager-actions">
            <Button size="small" variant="neutral" disabled={active().length === 0} onClick={archive}>
              {language.t("common.archive")}
            </Button>
            <Button size="small" variant="neutral" disabled={archived().length === 0} onClick={unarchive}>
              {language.t("sidebar.inbox.unarchive")}
            </Button>
            <Button size="small" variant="neutral" disabled={selected().length === 0} onClick={remove}>
              {language.t("common.delete")}
            </Button>
          </div>
        </DialogFooter>
      </Show>
    </Dialog>
  )
}
