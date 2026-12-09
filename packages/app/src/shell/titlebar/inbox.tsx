import {
  createContext,
  createEffect,
  createMemo,
  createUniqueId,
  For,
  on,
  Show,
  useContext,
  type Accessor,
  type JSX,
} from "solid-js"
import { createStore } from "solid-js/store"
import { ActivityRing } from "@vulkara/ui/activity-ring"
import { Button } from "@vulkara/ui/button"
import { useDialog } from "@vulkara/ui/context/dialog"
import { ConfirmDialog } from "@vulkara/ui/confirm-dialog"
import { Dialog, DialogBody, DialogHeader, DialogTitleGroup } from "@vulkara/ui/dialog"
import { Icon } from "@vulkara/ui/icon"
import { Menu } from "@vulkara/ui/menu"
import { TextShimmer } from "@vulkara/ui/text-shimmer"
import { Tooltip } from "@vulkara/ui/tooltip"
import { Loader } from "@vulkara/ui/loader"
import { displayName } from "@vulkara/ui/project-avatar"
import { ServerConnection, useServers } from "@/runtime/server/registry"
import { SessionSettingsDialog } from "@/session/settings-dialog"
import { useLanguage } from "@/runtime/i18n/language"
import { usePlatform } from "@/runtime/platform/platform"
import { usePinnedSessions } from "@/session/pins"
import { SessionMenuCopyID, useCopySessionID } from "@/session/menu-items"
import { useSettingsSurface } from "@/settings/surface"
import type { LocalProject } from "@/shell/state/layout"
import { SessionTabAvatarView } from "@/shell/layout/session-tab-avatar"
import { sessionTabTitle } from "./tab-title"
import { sessionTitle } from "@/session/title"
import { sessionTreeIDs } from "@/session/requests/session-request-tree"
import { createSessionInbox, inboxArchived, type InboxEntry, type InboxStatus } from "./inbox-model"

const InboxNavigation = createContext<Accessor<string | undefined>>()

function SectionHeader(props: {
  id?: string
  label: string
  count?: number
  expanded?: boolean
  shimmer?: boolean
  onToggle?: () => void
}) {
  const content = (): JSX.Element => (
    <>
      <span class="min-w-0 truncate">
        <Show when={props.shimmer} fallback={props.label}>
          <TextShimmer text={props.label} active />
        </Show>
      </span>
      <Show when={props.count}>
        <span class="shrink-0 tabular-nums text-v2-text-text-faint">{props.count}</span>
      </Show>
      <Show when={props.onToggle}>
        <Icon
          name="chevron-down"
          size="small"
          class="ms-auto shrink-0 transition-transform"
          classList={{ "-rotate-90 rtl:rotate-90": !props.expanded }}
        />
      </Show>
    </>
  )

  return (
    <Show
      when={props.onToggle}
      fallback={
        <div
          id={props.id}
          data-slot="sidebar-section-label"
          class="flex shrink-0 items-center gap-1.5 text-v2-text-text-faint"
        >
          {content()}
        </div>
      }
    >
      {(toggle) => (
        <button
          type="button"
          id={props.id}
          data-slot="sidebar-section-label"
          aria-expanded={props.expanded}
          class="flex w-full shrink-0 items-center gap-1.5 rounded-md text-start text-v2-text-text-faint hover:text-v2-text-text-base focus-visible:outline-none focus-visible:bg-v2-overlay-simple-overlay-hover"
          onClick={toggle()}
        >
          {content()}
        </button>
      )}
    </Show>
  )
}

type InboxRowProps = {
  entry: InboxEntry
  selected: boolean
  now: number
  branch?: string
  worktree?: boolean
  archived: boolean
  pinned: boolean
  onOpen: () => void
  onTogglePin: () => void
  onArchive: () => void
  onUnarchive: () => void
  onDelete: () => void
}

function InboxRow(props: InboxRowProps) {
  const language = useLanguage()
  const platform = usePlatform()
  const dialog = useDialog()
  const settings = useSettingsSurface()
  const nativeMenu = () => !!platform.showContextMenu
  const project = createMemo(() => props.entry.ctx.projects.forSession(props.entry.session))
  const servers = useServers()
  const title = () => sessionTabTitle(props.entry.session.title, language.t("session.tab.session"))

  // One line keeps the list scannable, so the untruncated title, project, server and path live in the row's tooltip.
  const detail = () =>
    [
      title(),
      [displayName(project() ?? { worktree: props.entry.session.location.directory }), servers.tag(props.entry.conn)]
        .filter(Boolean)
        .join(" · "),
      props.branch,
      props.entry.session.location.directory,
    ]
      .filter(Boolean)
      .join("\n")

  const status = () => props.entry.status
  const unread = () => status() !== "ready" && status() !== "working"
  // SAFETY: this label renders only inside `<Show when={status() !== "ready"}>`, so "ready" never reaches it.
  const statusLabel = () => language.t(`sidebar.inbox.status.${status() as Exclude<InboxStatus, "ready">}`)

  const compact = (seconds: number) => {
    if (seconds < 3600) return language.plural("sidebar.inbox.elapsed.minutes", Math.floor(seconds / 60))

    if (seconds < 86_400) return language.plural("sidebar.inbox.elapsed.hours", Math.floor(seconds / 3600))

    return language.plural("sidebar.inbox.elapsed.days", Math.floor(seconds / 86_400))
  }

  const elapsed = () => {
    // `time.updated` moves when a prompt is enqueued, so it marks when the current run was requested.
    const seconds = Math.max(0, Math.floor((props.now - props.entry.session.time.updated) / 1000))

    return seconds < 60 ? language.plural("sidebar.inbox.elapsed.seconds", seconds) : compact(seconds)
  }

  const openProjectSettings = () =>
    settings.openProject({
      server: props.entry.server,
      project: project()?.worktree ?? props.entry.session.location.directory,
    })

  const age = () => {
    const seconds = Math.max(
      0,
      Math.floor((props.now - (props.entry.session.time.idle ?? props.entry.session.time.updated)) / 1000),
    )

    return seconds < 60 ? language.t("sidebar.inbox.time.now") : compact(seconds)
  }

  const copySessionID = useCopySessionID()

  const showNativeMenu = async (position: { x: number; y: number }) => {
    const show = platform.showContextMenu

    if (!show) return

    const chosen = await show(
      [
        { id: "open", label: language.t("menu.action.open") },
        { type: "separator" },
        { id: "pin", label: props.pinned ? language.t("common.unpin") : language.t("common.pin") },
        {
          id: props.archived ? "unarchive" : "archive",
          label: props.archived ? language.t("sidebar.inbox.unarchive") : language.t("common.archive"),
        },
        { type: "separator" },
        { id: "copyID", label: language.t("command.session.copyID") },
        { type: "separator" },
        { id: "settings", label: `${language.t("session.settings.menu")}…` },
        { id: "projectSettings", label: `${language.t("project.settings.menu")}…` },
        { type: "separator" },
        { id: "delete", label: `${language.t("common.delete")}…` },
      ],
      position,
    )

    if (chosen === "open") props.onOpen()
    else if (chosen === "pin") props.onTogglePin()
    else if (chosen === "archive") props.onArchive()
    else if (chosen === "unarchive") props.onUnarchive()
    else if (chosen === "copyID") void copySessionID(props.entry.session.id)
    else if (chosen === "settings")
      dialog.show(() => (
        <SessionSettingsDialog server={ServerConnection.key(props.entry.conn)} session={props.entry.session} />
      ))
    else if (chosen === "projectSettings") openProjectSettings()
    else if (chosen === "delete") props.onDelete()
  }

  return (
    <Menu.Context modal={false}>
      <Menu.Context.Trigger
        as="button"
        type="button"
        data-slot="sidebar-inbox-item"
        data-status={status()}
        data-state={props.selected ? "active" : undefined}
        class="group grid h-[30px] w-full shrink-0 grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-x-2 rounded-md ps-2 pe-2 text-start focus-visible:outline-none focus-visible:[box-shadow:inset_0_0_0_1px_var(--v2-border-border-focus)]"
        classList={{
          "transition-opacity hover:opacity-100 focus-visible:opacity-100": !props.selected,
          "opacity-70": status() === "working" && !props.selected,
        }}
        title={detail()}
        onContextMenu={(event) => {
          if (!nativeMenu()) return
          event.preventDefault()
          void showNativeMenu({ x: event.clientX, y: event.clientY })
        }}
        onClick={props.onOpen}
      >
        <span data-slot="inbox-row-avatar" class="flex size-4 shrink-0 items-center justify-center">
          <SessionTabAvatarView project={project()} directory={props.entry.session.location.directory} unread={false} />
        </span>
        <span
          dir="auto"
          data-slot="inbox-row-title"
          class="min-w-0 truncate text-[13px] leading-4"
          // Rows recede once read so unread results stand out.
          classList={{
            "font-medium text-v2-text-text-base": unread(),
            "text-v2-text-text-muted": !unread(),
          }}
        >
          {title()}
        </span>
        <span
          data-slot="inbox-row-status"
          class="shrink-0 text-[11px] leading-[14px] tabular-nums text-v2-text-text-faint"
          role={status() === "ready" ? undefined : "status"}
        >
          <Show when={status() !== "ready"} fallback={age()}>
            <span
              classList={{
                "text-v2-state-fg-warning": status() === "approval" || status() === "input",
                "text-v2-state-fg-info": status() === "working",
                "text-v2-state-fg-danger": status() === "failed",
                "text-v2-state-fg-success": status() === "done",
              }}
            >
              <Show when={status() === "working"} fallback={statusLabel()}>
                {/* Announce only the status: the ticking duration would be re-read every second. */}
                <span class="sr-only">{language.t("sidebar.inbox.status.working")}</span>
                {/* The label is short, so the shared sweep covers all of it at once. A narrower, faster
                    sweep in the status colour makes the row's activity read at a glance. */}
                <span aria-hidden="true" data-slot="sidebar-inbox-working-status">
                  <TextShimmer text={language.t("sidebar.inbox.status.workingFor", { duration: elapsed() })} active />
                </span>
              </Show>
            </span>
          </Show>
        </span>
      </Menu.Context.Trigger>
      <Menu.Context.Portal>
        <Menu.Context.Content>
          <Menu.Group>
            <Menu.GroupLabel>{language.t("menu.group.open")}</Menu.GroupLabel>
            <Menu.Item onSelect={props.onOpen}>{language.t("menu.action.open")}</Menu.Item>
          </Menu.Group>
          <Menu.Separator />
          <Menu.Group>
            <Menu.GroupLabel>{language.t("menu.group.organize")}</Menu.GroupLabel>
            <Menu.Item onSelect={props.onTogglePin}>
              {props.pinned ? language.t("common.unpin") : language.t("common.pin")}
            </Menu.Item>
            <Show
              when={props.archived}
              fallback={<Menu.Item onSelect={props.onArchive}>{language.t("common.archive")}</Menu.Item>}
            >
              <Menu.Item onSelect={props.onUnarchive}>{language.t("sidebar.inbox.unarchive")}</Menu.Item>
            </Show>
          </Menu.Group>
          <Menu.Separator />
          <Menu.Group>
            <Menu.GroupLabel>{language.t("menu.group.copyExport")}</Menu.GroupLabel>
            <SessionMenuCopyID sessionID={props.entry.session.id} />
          </Menu.Group>
          <Menu.Separator />
          <Menu.Group>
            <Menu.GroupLabel>{language.t("menu.group.settings")}</Menu.GroupLabel>
            <Menu.Item
              onSelect={() =>
                dialog.show(() => (
                  <SessionSettingsDialog server={ServerConnection.key(props.entry.conn)} session={props.entry.session} />
                ))
              }
            >
              {language.t("session.settings.menu")}…
            </Menu.Item>
            <Menu.Item onSelect={openProjectSettings}>{language.t("project.settings.menu")}…</Menu.Item>
          </Menu.Group>
          <Menu.Separator />
          <Menu.Group>
            <Menu.GroupLabel>{language.t("menu.group.danger")}</Menu.GroupLabel>
            <Menu.Item onSelect={props.onDelete}>{language.t("common.delete")}…</Menu.Item>
          </Menu.Group>
        </Menu.Context.Content>
      </Menu.Context.Portal>
    </Menu.Context>
  )
}

/** The archive lives behind the foot's entry, so the sidebar list stays focused on current work. */
export function ArchivedSessionsDialog() {
  const language = useLanguage()
  const dialog = useDialog()
  const inbox = createSessionInbox({ archived: true })
  const pins = usePinnedSessions()
  // Newest archive first; older sessions only have a settled timestamp.
  const archivedAt = (entry: InboxEntry) => entry.session.time.archived ?? entry.session.time.idle ?? 0

  const archived = createMemo(() =>
    inbox
      .entries()
      .filter(inboxArchived)
      .toSorted((a, b) => archivedAt(b) - archivedAt(a)),
  )

  return (
    <Dialog fit size="large" containerClass="archived-sessions-dialog">
      <DialogHeader>
        <DialogTitleGroup
          title={language.t("sidebar.inbox.section.archived")}
          description={language.plural("sidebar.inbox.archived.count", archived().length)}
        />
      </DialogHeader>
      <DialogBody>
        <Show
          when={archived().length > 0}
          fallback={
            <p class="px-4 py-8 text-[13px] leading-5 text-v2-text-text-faint">
              {language.t("sidebar.inbox.archived.empty")}
            </p>
          }
        >
          <div data-scrollable class="flex max-h-[min(60dvh,520px)] min-h-0 flex-col gap-[2px] overflow-y-auto p-2">
            <For each={archived()}>
              {(entry) => (
                <InboxRow
                  entry={entry}
                  selected={false}
                  now={inbox.now(entry.status)}
                  branch={inbox.branch(entry)}
                  worktree={inbox.inWorktree(entry)}
                  archived
                  pinned={pins.isPinned(entry.session.id)}
                  onTogglePin={() => pins.toggle(entry.session.id)}
                  onOpen={() => {
                    dialog.close()
                    inbox.open(entry)
                  }}
                  onArchive={() => void inbox.archive(entry)}
                  onUnarchive={() => void inbox.unarchive(entry)}
                  onDelete={() => {
                    const children = sessionTreeIDs(entry.ctx.data.session.list(), entry.session.id).length - 1

                    void dialog.show(() => (
                      <ConfirmDialog
                        title={language.t("session.delete.title")}
                        description={language.t("session.delete.confirm", {
                          name: sessionTitle(entry.session.title) ?? language.t("command.session.new"),
                        })}
                        details={
                          children > 0 ? [language.plural("session.delete.details.sessions", children)] : undefined
                        }
                        confirmLabel={language.t("session.delete.button")}
                        cancelLabel={language.t("common.cancel")}
                        tone="danger"
                        onConfirm={async () => {
                          await inbox.remove(entry)
                          pins.remove([entry.session.id])
                        }}
                      />
                    ))
                  }}
                />
              )}
            </For>
          </div>
        </Show>
      </DialogBody>
    </Dialog>
  )
}

export function InboxSessionList(props: {
  loading?: boolean
  announcement?: string
  current: { count: number; rows: () => JSX.Element }
  sections: { id: string; label: string; count: number; rows: () => JSX.Element; more?: () => JSX.Element }[]
  working: { count: number; rows: () => JSX.Element; expanded: boolean; onToggle: () => void }
  archived: boolean
  onArchived: () => void
  onStartSession?: () => void
}) {
  const language = useLanguage()
  const id = createUniqueId()

  // First load blanks the list; a later refresh keeps the rows on screen and shows the loader above them.
  const populated = () =>
    props.current.count > 0 || props.working.count > 0 || props.sections.some((section) => section.count > 0)

  const [navigation, setNavigation] = createStore<{ focused?: string }>({})

  let container: HTMLDivElement | undefined

  createEffect(
    on(
      () => [
        props.loading,
        props.current.count,
        ...props.sections.map((section) => section.count),
        props.working.count,
        props.working.expanded,
      ],
      () => {
        if (props.loading) return

        const rows = Array.from(
          container?.querySelectorAll<HTMLButtonElement>('[data-slot="sidebar-inbox-item"]') ?? [],
        )

        const target =
          rows.find((row) => row.id === navigation.focused) ??
          rows.find((row) => row.dataset.state === "active") ??
          rows[0]

        setNavigation("focused", target?.id)
      },
    ),
  )

  return (
    <InboxNavigation.Provider value={() => navigation.focused}>
      <div
        ref={container}
        data-slot="sidebar-inbox"
        aria-busy={props.loading}
        class="flex min-h-0 flex-1 flex-col"
        onFocusIn={(event) => {
          const row = event.target.closest<HTMLButtonElement>('[data-slot="sidebar-inbox-item"]')

          if (row) setNavigation("focused", row.id)
        }}
        onKeyDown={(event) => {
          if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return

          const rows = Array.from(
            event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-slot="sidebar-inbox-item"]'),
          )

          const index = rows.findIndex((row) => row === event.target)

          if (index === -1) return

          let next = index

          switch (event.key) {
            case "Home":
              next = 0
              break
            case "End":
              next = rows.length - 1
              break
            case "ArrowUp":
              next = Math.max(0, index - 1)
              break
            case "ArrowDown":
              next = Math.min(rows.length - 1, index + 1)
              break
            default:
              return
          }

          event.preventDefault()

          rows[next].focus({ preventScroll: true })
          rows[next].scrollIntoView({ block: "nearest" })
        }}
      >
        <span class="sr-only" role="status" aria-atomic="true">
          {props.announcement}
        </span>
        <Show when={props.loading && !populated()}>
          <div class="flex justify-center p-2">
            <Loader role="img" aria-hidden="false" aria-label={language.t("common.loading")} />
          </div>
        </Show>
        <Show when={populated() || !props.loading}>
          <div
            data-slot="sidebar-inbox-scroll"
            data-scrollable
            class="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto pb-1"
          >
            <Show when={props.loading}>
              <div class="flex justify-center pb-1">
                <Loader
                  class="size-3.5"
                  role="img"
                  aria-hidden="false"
                  aria-label={language.t("common.loading")}
                />
              </div>
            </Show>
            <Show when={props.current.count > 0}>
              <div class="flex shrink-0 flex-col gap-0.5 pb-2.5">{props.current.rows()}</div>
            </Show>
            <For each={props.sections}>
              {(section) => (
                <Show when={section.count > 0}>
                  <div role="group" aria-labelledby={`${id}-${section.id}`} class="flex shrink-0 flex-col gap-2 pb-2.5">
                    <SectionHeader id={`${id}-${section.id}`} label={section.label} />
                    <div class="flex flex-col gap-0.5">{section.rows()}</div>
                    {section.more?.()}
                  </div>
                </Show>
              )}
            </For>
            <Show when={!props.loading && !populated()}>
              <div class="flex flex-col gap-2 px-1.5 py-2">
                <p class="text-[13px] leading-4 text-v2-text-text-faint">{language.t("sidebar.inbox.empty")}</p>
                <Show when={props.onStartSession}>
                  {(onStartSession) => (
                    <Button
                      variant="ghost-muted"
                      size="small"
                      class="w-fit justify-start px-1"
                      onClick={onStartSession()}
                    >
                      {language.t("sidebar.inbox.empty.action")}
                    </Button>
                  )}
                </Show>
              </div>
            </Show>
            <Show when={props.archived}>
              <div class="shrink-0 pt-3">
                <Button
                  variant="ghost-muted"
                  size="normal"
                  class="w-full justify-start px-2"
                  onClick={props.onArchived}
                >
                  {language.t("sidebar.inbox.section.archived")}
                </Button>
              </div>
            </Show>
          </div>
          {/* Working sessions sit in a shelf pinned below the scrolling list. */}
          <Show when={props.working.count > 0}>
            <div
              data-slot="sidebar-inbox-working"
              role="group"
              aria-labelledby={`${id}-working`}
              class="relative flex max-h-[40%] shrink-0 flex-col gap-2 pt-[7px]"
            >
              <span
                aria-hidden="true"
                class="pointer-events-none absolute top-0 h-px bg-v2-border-border-muted"
                style={{
                  "inset-inline-start": "calc(1px - var(--sidebar-inset-start, 11px))",
                  "inset-inline-end": "calc(1px - (var(--sidebar-inset-end, 3px) + var(--sidebar-divider-bleed, 0px)))",
                }}
              />
              <SectionHeader
                id={`${id}-working`}
                label={language.t("sidebar.inbox.section.working")}
                expanded={props.working.expanded}
                shimmer={!props.working.expanded}
                onToggle={props.working.onToggle}
              />
              <Show when={props.working.expanded}>
                <div data-scrollable class="flex min-h-0 flex-col gap-0.5 overflow-y-auto">
                  {props.working.rows()}
                </div>
              </Show>
            </div>
          </Show>
        </Show>
      </div>
    </InboxNavigation.Provider>
  )
}

export function InboxSessionCard(props: {
  project?: LocalProject
  directory: string
  title?: string
  status: InboxStatus
  server?: string
  since: number | undefined
  selected: boolean
  now: number
  branch: string | undefined
  worktree: boolean
  archived: boolean
  onOpen: () => void
  onArchive: () => void
  onUnarchive: () => void
  onDelete: () => void
}) {
  const language = useLanguage()
  const navigation = useContext(InboxNavigation)
  const id = createUniqueId()

  const status = () => props.status

  const compact = (seconds: number) => {
    if (seconds < 3600) return language.plural("sidebar.inbox.elapsed.minutes", Math.floor(seconds / 60))

    if (seconds < 86_400) return language.plural("sidebar.inbox.elapsed.hours", Math.floor(seconds / 3600))

    return language.plural("sidebar.inbox.elapsed.days", Math.floor(seconds / 86_400))
  }

  const statusLabel = (value: InboxStatus) =>
    value === "ready" ? undefined : language.t(`sidebar.inbox.status.${value}`)

  const age = () => {
    if (props.since === undefined) return

    const seconds = Math.max(0, Math.floor((props.now - props.since) / 1000))

    if (status() === "working" && seconds < 60) return language.plural("sidebar.inbox.elapsed.seconds", seconds)

    return seconds < 60 ? language.t("sidebar.inbox.time.now") : compact(seconds)
  }

  return (
    <Menu.Context modal={false}>
      <Menu.Context.Trigger
        as="button"
        type="button"
        id={id}
        tabIndex={navigation ? (navigation() === id ? 0 : -1) : 0}
        aria-current={props.selected ? "page" : undefined}
        data-slot="sidebar-inbox-item"
        data-status={status()}
        data-state={props.selected ? "active" : undefined}
        class="group flex h-[54px] w-full shrink-0 flex-col gap-1.5 rounded-[6px] p-2 text-start hover:bg-v2-overlay-simple-overlay-hover focus-visible:outline-none focus-visible:bg-v2-overlay-simple-overlay-hover data-[state=active]:bg-v2-overlay-simple-overlay-pressed"
        classList={{
          "transition-opacity hover:opacity-100 focus-visible:opacity-100": !props.selected,
          "opacity-50": props.archived && !props.selected,
        }}
        onClick={props.onOpen}
      >
        <span class="flex h-4 w-full min-w-0 shrink-0 items-center gap-2">
          <span class="flex size-4 shrink-0 items-center justify-center">
            <SessionTabAvatarView project={props.project} directory={props.directory} unread={false} />
          </span>
          <span
            dir="auto"
            class="min-w-0 flex-1 truncate text-[13px] leading-4 font-medium tracking-[-0.04px] text-v2-text-text-base"
          >
            {sessionTabTitle(props.title, language.t("session.tab.session"))}
          </span>
        </span>
        <span class="relative flex h-4 w-full min-w-0 shrink-0 items-center gap-2 ps-6 text-[13px] leading-4 tracking-[-0.04px] text-v2-text-text-muted">
          <Show when={props.server}>
            {(name) => (
              <Tooltip placement="right" value={name()} class="absolute start-0 top-0 flex size-4 shrink-0">
                <Icon name="server" aria-label={name()} class="text-v2-icon-icon-muted" />
              </Tooltip>
            )}
          </Show>
          <span class="flex min-w-0 flex-1 items-center gap-2 overflow-hidden text-v2-icon-icon-muted">
            <span dir="auto" class="min-w-0 truncate text-v2-text-text-muted">
              {displayName(props.project ?? { worktree: props.directory })}
            </span>
            <Show when={props.worktree}>
              <Tooltip placement="right" value={props.directory} class="flex shrink-0">
                <Icon name="outline-worktree" />
              </Tooltip>
            </Show>
            <Show when={props.branch}>
              {(name) => (
                <Tooltip placement="right" value={name()} class="flex shrink-0">
                  <Icon name="branch" />
                </Tooltip>
              )}
            </Show>
          </span>
          <span class="ms-auto flex shrink-0 items-center gap-1.5 text-[12px] tabular-nums">
            <Show when={status() !== "ready"}>
              <span class="sr-only">{statusLabel(status())}</span>
              <Show
                when={status() === "working"}
                fallback={
                  <span
                    aria-hidden="true"
                    class="size-[7px] shrink-0 rounded-full"
                    classList={{
                      "bg-v2-state-fg-warning": status() === "approval" || status() === "input",
                      "bg-v2-state-fg-danger": status() === "failed",
                      "bg-v2-background-bg-accent": status() === "done",
                    }}
                  />
                }
              >
                <ActivityRing class="shrink-0 text-v2-icon-icon-muted" />
              </Show>
            </Show>
            {/* Announce only the state, not each age update. */}
            <Show when={age()}>
              {(label) => (
                <span aria-hidden={status() === "ready" ? undefined : "true"} class="text-v2-text-text-faint">
                  {label()}
                </span>
              )}
            </Show>
          </span>
        </span>
      </Menu.Context.Trigger>
      <Menu.Context.Portal>
        <Menu.Context.Content>
          <Show
            when={props.archived}
            fallback={<Menu.Item onSelect={props.onArchive}>{language.t("common.archive")}</Menu.Item>}
          >
            <Menu.Item onSelect={props.onUnarchive}>{language.t("sidebar.inbox.unarchive")}</Menu.Item>
          </Show>
          <Menu.Separator />
          <Menu.Item onSelect={props.onDelete}>{language.t("common.delete")}…</Menu.Item>
        </Menu.Context.Content>
      </Menu.Context.Portal>
    </Menu.Context>
  )
}
