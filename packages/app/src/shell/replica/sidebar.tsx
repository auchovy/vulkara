import type { FleetMachine } from "@vulkara/client/promise"
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, type Accessor } from "solid-js"
import { Schema } from "effect"
import { makeEventListener } from "@solid-primitives/event-listener"
import { Key } from "@solid-primitives/keyed"
import { useNavigate } from "@solidjs/router"
import { DragDropProvider, PointerSensor } from "@dnd-kit/solid"
import { isSortable, useSortable } from "@dnd-kit/solid/sortable"
import { Accessibility, Cursor, Feedback, KeyboardSensor, PointerActivationConstraints, PreventSelection } from "@dnd-kit/dom"
import { OptimisticSortingPlugin } from "@dnd-kit/dom/sortable"
import { RestrictToVerticalAxis } from "@dnd-kit/abstract/modifiers"
import { RestrictToElement } from "@dnd-kit/dom/modifiers"
import { Button } from "@vulkara/ui/button"
import { useDialog } from "@vulkara/ui/context/dialog"
import { Dialog, DialogFooter, DialogHeader, DialogTitleGroup } from "@vulkara/ui/dialog"
import { Icon } from "@vulkara/ui/icon"
import { InlineInput } from "@vulkara/ui/inline-input"
import { Menu } from "@vulkara/ui/menu"
import { Tooltip } from "@vulkara/ui/tooltip"
import { BrandWordmark } from "@vulkara/ui/brand-wordmark"
import { displayName } from "@vulkara/ui/project-avatar"
import { Project } from "@vulkara/schema/project"
import { useLanguage } from "@/runtime/i18n/language"
import { ServerConnection, useServers } from "@/runtime/server/registry"
import { useGlobal } from "@/runtime/server/runtime"
import { usePlatform, type ContextMenuItem } from "@/runtime/platform/platform"
import { Persistence } from "@/runtime/persistence/schema"
import { Persist, persisted } from "@/runtime/persistence/storage"
import { arrayMove } from "@/runtime/array-move"
import { useSettings } from "@/settings/model"
import { useSettingsSurface } from "@/settings/surface"
import { usePinnedSessions } from "@/session/pins"
import { sessionLabel } from "@/session/title"
import { SessionMenuCopyID, useCopySessionID, useCopyText } from "@/session/menu-items"
import { SessionSettingsDialog } from "@/session/settings-dialog"
import { sessionTreeIDs } from "@/session/requests/session-request-tree"
import { useTabs } from "@/shell/tabs/tabs"
import { useLayout, type LocalProject } from "@/shell/state/layout"
import { createProjectActions } from "@/home/projects/actions"
import { fileManagerApp } from "@/home/projects/file-manager"
import { useRenameProject } from "@/home/projects/rename"
import { showToast } from "@/shell/notifications/toast"
import { sessionHref } from "@/shell/routes/session"
import { createWorktree } from "@/workspaces/create"
import { pathKey } from "@/workspaces/path-key"
import { createSessionInbox, inboxArchived, type InboxEntry } from "@/shell/titlebar/inbox-model"
import { BulkSessionDialog } from "./bulk-session-dialog"
import { SessionManagerDialog } from "./session-manager"
import { StatusMark } from "./session-status-mark"
import { deliveryFrom, playDeliveryFlight, playUndoDrop } from "./envelope-flight"
import { LIST, ROW, SECTION } from "./sidebar-tokens"
import { ReplicaPrimaryFooter, ReplicaPrimaryNav, useNewSessionDraft } from "./primary-nav"
import { createdFrom, creatorName, playBranchGrowth } from "./session-branch"
import { createSessionShare, SessionShareOverlay } from "./session-share"
import { replicaRow } from "./overlay"

const RECENT_GROUP = "replica-sidebar-recent"

/** Pinned sessions and project rows are their own sortable containers, so each group numbers its own indexes. */
const PINNED_GROUP = "replica-sidebar-pinned"

const PROJECT_GROUP = "replica-sidebar-projects"

/** Sessions whose directory was never added as a project group under this key, one group per server. */
const UNREGISTERED_GROUP = "unregistered:"

/** How far past the column a carried row must travel before the machine list opens instead of sorting. */
const SHARE_CLEARANCE = 24

/**
 * One project folder in the workspace tree: the sessions that sit under it, plus the server and directory its
 * actions run against. A session row reads both from its own entry; a folder spans entries, so they are settled
 * when the folder is built.
 */
type ReplicaProjectGroup = {
  key: string
  name: string
  entries: InboxEntry[]
  /** Whether any session in the folder is pinned; the lift does not remove the folder itself. */
  pinned: boolean
  server: ServerConnection.Key
  conn: ServerConnection.Any
  directory: string
  /** The project record a rename writes to. A session whose project has not synced yet has none. */
  project: LocalProject | undefined
}

/** One container per project: a session's index counts inside its own project, which is what its DOM order shows. */
const projectSessionGroup = (key: string) => `${RECENT_GROUP}:${key}`

/** A project another project's session can move into, from the folders this column lists. */
type SessionMoveTarget = { name: string; directory: string; projectID: string | undefined }

/** The workspace actions: 24px targets, so the three sit quietly in the toolbar above the session list. */
const HEAD_BUTTON =
  "flex size-6 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-[var(--color-icon-secondary)] transition-colors hover:bg-[var(--color-hover)] hover:text-[var(--color-icon-primary)] data-[state=pressed]:bg-[var(--color-selected)] data-[state=pressed]:text-[var(--color-icon-primary)]"

/**
 * Sessions opened in this window. `time.viewed` cannot answer "has this been opened": the server records a view only
 * once the session has a completed execution newer than the last viewed one, so a freshly created session stays
 * unviewed after it is opened. Clearing on reload is harmless because the creation chip only plays on the event.
 */
const openedSessions = new Set<string>()

/** The order a drag leaves the recent list and the project list in; pinned order lives in the pin list itself. */
// PMT ISSUE [261229]: recent 改为按项目分桶，避免置顶一个会话时牵连别的项目和工作区文件夹的排序。
const SidebarSessionOrder = Persistence.struct({
  recent: Persistence.record(Persistence.array(Schema.String)),
  projects: Persistence.array(Schema.String),
})

/** One row a carried row can land between: its key, its sortable group, and where it sits on screen. */
type DropRow = { key: string; group: string; top: number; bottom: number; left: number; width: number }

/**
 * The rows a carried row can be inserted between, read once when the drag starts and again when the column scrolls.
 * Nothing moves the list while a row is carried, so these boxes stay valid for as long as the pointer holds still.
 * The carried row stays among them: it still holds its place on screen, and the pointer usually sits right on it.
 */
function dropRows() {
  const rows = document.querySelectorAll<HTMLElement>('[data-slot="replica-sidebar"] [data-sortable-key]')

  return [...rows].flatMap<DropRow>((row) => {
    const key = row.getAttribute("data-sortable-key")
    const group = row.getAttribute("data-sortable-group")
    const rect = row.getBoundingClientRect()

    if (!key || !group || rect.height === 0) return []

    return [{ key, group, top: rect.top, bottom: rect.bottom, left: rect.left, width: rect.width }]
  })
}

/**
 * Where the pointer would insert the carried row: the group under it, the index within that group, and the edge the
 * insertion line marks. Rows sit 2px apart, so the row above answers for a pointer that lands in the gap.
 *
 * The index is counted as if the carried row were already lifted out. It still occupies its place in `rows`, so a
 * boundary below it names one slot further than the list has after the row leaves.
 */
function dropSlotAt(rows: DropRow[], y: number, carriedKey: string) {
  const row =
    rows.find((item) => y >= item.top && y <= item.bottom) ??
    rows.find((item) => y >= item.top - 2 && y <= item.bottom + 2)

  const group = row?.group

  if (!group) return

  const stack = rows.filter((item) => item.group === group)
  const at = stack.findIndex((item) => y < item.top + (item.bottom - item.top) / 2)
  const boundary = at === -1 ? stack.length : at
  const edge = stack[boundary] ?? stack.at(-1)

  if (!edge) return

  const carried = stack.findIndex((item) => item.key === carriedKey)
  const index = carried !== -1 && boundary > carried ? boundary - 1 : boundary

  return {
    group,
    index,
    top: stack[boundary] ? edge.top : edge.bottom,
    left: edge.left,
    width: edge.width,
  }
}

/**
 * The navigation column of the workbench: the window bar's left segment sits directly above it and carries the
 * traffic lights and the collapse control, so the column starts with the product mark.
 */
export function ReplicaSidebar() {
  return (
    <aside data-slot="replica-sidebar" data-ui="navigation-sidebar" class="flex min-h-0 flex-col">
      <ReplicaSidebarBrand />

      <ReplicaNewSessionButton />

      <ReplicaPrimaryNav />

      <ConversationNav />

      <ReplicaPrimaryFooter />
    </aside>
  )
}

/** The product mark, sitting under the window controls where the brand belongs. */
function ReplicaSidebarBrand() {
  const language = useLanguage()

  return (
    <div data-slot="replica-sidebar-brand" class="mb-3 flex h-8 shrink-0 items-center gap-2 px-4">
      <BrandWordmark class="h-5 w-auto" />
      <span class="shrink-0 rounded-full px-1.5 text-[12px] leading-[18px] text-[var(--color-text-tertiary)] shadow-[inset_0_0_0_0.5px_var(--color-border)]">
        {language.t("replica.rail.preview")} v3.6.3
      </span>
    </div>
  )
}

/**
 * The primary action: a filled, inverted button so starting a conversation is the one obvious move on the column.
 * Its overlay carries the contrast hover and press washes, which lighten a dark fill and dim a light one.
 */
function ReplicaNewSessionButton() {
  const language = useLanguage()
  const newSession = useNewSessionDraft()

  return (
    <button
      type="button"
      data-replica-control
      data-slot="replica-new-session"
      aria-label={language.t("replica.rail.newSession")}
      class="group relative mx-2 mb-3 flex h-9 shrink-0 items-center justify-center gap-1.5 overflow-hidden rounded-[var(--radius-card)] bg-[var(--v2-background-bg-inverse)] px-2 text-[13px] leading-5 font-medium text-[var(--v2-text-text-inverse)] focus-visible:outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--v2-border-border-base)]"
      onClick={() => newSession()}
    >
      <span
        aria-hidden="true"
        class="absolute inset-0 bg-[var(--v2-overlay-simple-overlay-contrast-hover)] opacity-0 transition-opacity group-hover:opacity-100 group-active:bg-[var(--v2-overlay-simple-overlay-contrast-pressed)] group-active:opacity-100"
      />
      <Icon name="plus" class="relative size-4 shrink-0" />
      <span class="relative min-w-0 truncate">{language.t("replica.rail.newSession")}</span>
    </button>
  )
}

/**
 * The home destination: pinned conversations, then recent ones, each row carrying its project's icon. Rows sit
 * 2px apart so a selected background never reads as one continuous block.
 */
/** One session row: click opens it, double-click on the title renames it in place, right-click shows its actions. */
function SessionRow(props: {
  entry: Accessor<InboxEntry>
  active: Accessor<boolean>
  group: string
  index: number
  onOpen: (entry: InboxEntry) => void
  onArchive: (entry: InboxEntry) => void
  onDelete: (entry: InboxEntry) => void
  /** Opens the bulk-archive picker over every session in the workspace, not just this row's. */
  onBulkArchive: () => void
  /** Opens the bulk-delete picker over every session in the workspace, not just this row's. */
  onBulkDelete: () => void
  /** The projects this session can move into, which are the column's folders on its own server. */
  moveTargets: (entry: InboxEntry) => SessionMoveTarget[]
  /** Moves the session into another project, the same way dropping it on that folder does. */
  onMove: (entry: InboxEntry, target: SessionMoveTarget) => void
  /** Whether a row from another project may land here, which moves the session into this project. */
  crossProject?: boolean
}) {
  const language = useLanguage()

  const pins = usePinnedSessions()

  const platform = usePlatform()

  const copySessionID = useCopySessionID()

  const settings = useSettingsSurface()

  const dialog = useDialog()

  const navigate = useNavigate()

  // The row is the sortable element itself: dnd-kit refuses a drag that starts on a row's own pressed
  // button when that button is only a descendant of a different element.
  const sortable = useSortable({
    // Only the keyboard stays. The optimistic plugin physically moves the carried row into the destination list on
    // every pointer move, and Solid then reconciles that DOM back, so the list would reflow per move. The landing is
    // drawn as a line, and the order changes once, on drop.
    plugins: (defaults) => defaults.filter((plugin) => plugin !== OptimisticSortingPlugin),
    get id() {
      return props.entry().key
    },
    get index() {
      return props.index
    },
    get group() {
      return props.group
    },
    get data() {
      return { group: props.group }
    },
    accept: (source) => {
      const group = String(source.data?.group ?? "")

      if (group === props.group) return true

      // A project folder takes conversations from its siblings; pinned rows keep their own section.
      return !!props.crossProject && group.startsWith(`${RECENT_GROUP}:`)
    },
  })

  const nativeMenu = () => !!platform.showContextMenu

  const [renaming, setRenaming] = createSignal(false)
  let label!: HTMLSpanElement

  const project = () => props.entry().ctx.projects.forSession(props.entry().session)

  /** An archived row is kept visible only so it can be unarchived, so it never reopens the conversation. */
  const archived = () => inboxArchived(props.entry())

  const creator = () => createdFrom(props.entry().session.metadata)

  // Keeping the origin on the row itself leaves it readable after the chip has faded, even across reloads.
  const createdByTitle = () => {
    const by = creator()

    if (!by) return undefined

    const name = creatorName(props.entry().ctx.data.session.get(by)?.title, by)

    if (!name) return undefined

    return language.t("replica.session.createdBy", { title: name })
  }

  createEffect(() => {
    if (props.active()) openedSessions.add(props.entry().session.id)
  })

  const openProjectSettings = () => {
    const current = project()

    if (!current) return

    settings.openProject({ server: props.entry().server, project: current.worktree })
  }

  /** Read when the menu opens, so a project added or removed meanwhile is already reflected. */
  const targets = () => props.moveTargets(props.entry())

  createEffect(() => {
    const value = sessionLabel(props.entry().session)

    if (!label || renaming()) return
    label.textContent = value
  })

  const startRename = () => {
    if (renaming()) return
    label.textContent = sessionLabel(props.entry().session)
    setRenaming(true)

    requestAnimationFrame(() => {
      label.focus()
      const range = document.createRange()
      range.selectNodeContents(label)
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
    })
  }

  const beginRename = (event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    startRename()
  }

  const commit = async (save: boolean) => {
    if (!renaming()) return

    const entry = props.entry()
    const original = sessionLabel(entry.session)
    const next = (label.textContent ?? "").trim()
    setRenaming(false)
    label.textContent = original

    if (!save || !next || next === original) return
    const ctx = entry.ctx
    const id = entry.session.id

    await ctx.sdk.api.session
      .update({ sessionID: id, title: next })
      .then(() => {
        ctx.data.session.remember({ ...(ctx.data.session.get(id) ?? entry.session), title: next })
        // A rename advances time.updated server-side, so re-read the canonical record.
        ctx.data.session.invalidate(id)
        void ctx.data.session.sync(id).catch(() => undefined)
      })
      .catch(() => undefined)
  }

  // A branch carries the conversation: fork it through its newest message, then move the copy into a worktree of the
  // same project so the two branches diverge from the same history.
  const createBranch = async () => {
    const entry = props.entry()
    const ctx = entry.ctx
    const directory = entry.session.location.directory
    const root = ctx.data.location.info({ directory })?.project.canonical ?? directory

    try {
      const forked = await ctx.sdk.api.session.fork({ sessionID: entry.session.id })
      ctx.data.session.remember(forked)

      const created = await createWorktree({ api: ctx.sdk.api, data: ctx.data, directory: root })
      await ctx.sdk.api.session.move({ sessionID: forked.id, directory: created })

      navigate(sessionHref(entry.server, forked.id))
    } catch (cause: unknown) {
      showToast({
        title: language.t("common.requestFailed"),
        description: cause instanceof Error ? cause.message : String(cause),
      })
    }
  }

  // Desktop draws the platform menu; only the web build needs the in-app one.
  const showNativeMenu = async (position: { x: number; y: number }) => {
    const show = platform.showContextMenu

    if (!show) return

    const entry = props.entry()

    const session = entry.session

    const pinned = pins.isPinned(session.id)

    const move = targets()

    const chosen = await show(
      [
        { id: "rename", label: language.t("common.rename"), accelerator: "Alt+CmdOrCtrl+R", icon: "rename" },
        {
          id: "pin",
          label: pinned ? language.t("common.unpin") : language.t("common.pin"),
          accelerator: "Alt+CmdOrCtrl+P",
          icon: pinned ? "unpin" : "pin",
        },
        // The submenu lists the folders the column shows, so a move is a menu dive instead of a drag.
        ...(move.length > 0
          ? [
              {
                id: "moveTo",
                label: language.t("session.moveTo"),
                icon: "project",
                submenu: move.map((target, index) => ({ id: `moveTo:${index}`, label: target.name })),
              },
            ]
          : []),
        // No unread state for a row yet; the entry stays as the placeholder the native menu shape expects.
        {
          id: "markUnread",
          label: language.t("common.markUnread"),
          accelerator: "Shift+CmdOrCtrl+U",
          icon: "markUnread",
          enabled: false,
        },
        { id: "sessionSettings", label: language.t("session.settings.menu"), icon: "settings" },
        { id: "projectSettings", label: language.t("project.settings.menu"), icon: "project" },
        { type: "separator" },
        // A branch keeps the history it was made from and continues in a checkout of its own.
        { id: "createBranch", label: language.t("common.createBranch"), icon: "branch" },
        { type: "separator" },
        {
          id: "copy",
          label: language.t("common.copy"),
          icon: "copy",
          submenu: [{ id: "copyID", label: language.t("command.session.copyID") }],
        },
        // Placeholder until a session can open in a second window.
        { id: "openInNewWindow", label: language.t("common.openInNewWindow"), icon: "newWindow", enabled: false },
        { type: "separator" },
        {
          id: "archive",
          label: session.time.archived !== undefined ? language.t("common.unarchive") : language.t("common.archive"),
          icon: "archive",
        },
        { id: "bulkArchive", label: `${language.t("replica.session.bulkArchive")}…`, icon: "archive" },
        { id: "bulkDelete", label: `${language.t("replica.session.bulkDelete")}…`, icon: "delete" },
        { type: "separator" },
        { id: "delete", label: `${language.t("common.delete")}…`, icon: "delete" },
      ],
      position,
    )

    if (chosen === "pin") pins.toggle(session.id)
    else if (chosen?.startsWith("moveTo:")) {
      const target = move[Number(chosen.slice("moveTo:".length))]

      if (target) props.onMove(entry, target)
    }
    else if (chosen === "rename") startRename()
    else if (chosen === "copyID") void copySessionID(session.id)
    else if (chosen === "sessionSettings")
      dialog.show(() => <SessionSettingsDialog server={entry.server} session={entry.session} />)
    else if (chosen === "projectSettings") openProjectSettings()
    else if (chosen === "createBranch") void createBranch()
    else if (chosen === "archive") props.onArchive(entry)
    else if (chosen === "bulkArchive") props.onBulkArchive()
    else if (chosen === "bulkDelete") props.onBulkDelete()
    else if (chosen === "delete") props.onDelete(props.entry())
  }

  createEffect(() => {
    if (!renaming()) return

    const cleanup = makeEventListener(
      document,
      "pointerdown",
      (event) => {
        const target = event.target

        if (!(target instanceof Node)) return

        if (label.contains(target)) return

        // A pointer that lands before the editor took focus belongs to whatever is still closing, not to
        // an outside click on the editor.
        if (document.activeElement !== label) return

        void commit(true)
      },
      { capture: true },
    )

    onCleanup(cleanup)
  })

  return (
    <Menu.Context modal={false}>
      <Menu.Context.Trigger
        as="div"
        ref={sortable.ref}
        data-slot="replica-row"
        data-ui="sidebar-row"
        data-session-server={props.entry().server}
        data-session-id={props.entry().session.id}
        data-state={props.active() ? "pressed" : undefined}
        data-sortable-key={props.entry().key}
        data-sortable-group={props.group}
        data-dragging={sortable.isDragging() ? "" : undefined}
        data-renaming={renaming() ? "" : undefined}
        data-archived={archived() ? "" : undefined}
        title={createdByTitle()}
        role="button"
        tabindex={renaming() ? undefined : 0}
        class={`${ROW} outline-none focus-visible:[box-shadow:inset_0_0_0_1px_var(--color-icon-secondary)]`}
        classList={{ "cursor-default": archived() }}
        onClick={() => {
          if (renaming() || archived()) return
          props.onOpen(props.entry())
        }}
        onContextMenu={(event) => {
          if (!nativeMenu()) return
          event.preventDefault()
          void showNativeMenu({ x: event.clientX, y: event.clientY })
        }}
        onKeyDown={(event: KeyboardEvent) => {
          if (renaming() || archived() || event.key !== "Enter") return
          event.preventDefault()
          props.onOpen(props.entry())
        }}
      >
        <Icon name="bubble-5" class="size-4 shrink-0 text-[var(--color-icon-secondary)]" />
        <span
          ref={label}
          data-slot="replica-row-title"
          dir="auto"
          class="min-w-0 flex-1 outline-none"
          classList={{
            truncate: !renaming(),
            "cursor-text select-text": renaming(),
            "text-[var(--color-text-tertiary)]": archived(),
          }}
          contenteditable={renaming() ? "plaintext-only" : undefined}
          onDblClick={beginRename}
          onKeyDown={(event) => {
            if (!renaming()) return
            event.stopPropagation()

            if (event.key === "Enter") {
              event.preventDefault()
              void commit(true)

              return
            }

            if (event.key !== "Escape") return
            event.preventDefault()
            void commit(false)
          }}
          onBlur={() => {
            // Losing the window (a native menu closing, another app taking focus) is not the user leaving
            // the editor; keep it open so the rename survives.
            if (!document.hasFocus()) return
            void commit(true)
          }}
          onPointerDown={(event) => {
            if (renaming()) event.stopPropagation()
          }}
          onClick={(event) => {
            if (!renaming()) return
            event.preventDefault()
            event.stopPropagation()
          }}
        />
        <StatusMark status={props.entry().status} />
      </Menu.Context.Trigger>
      <Menu.Context.Portal>
        <Menu.Context.Content
          onCloseAutoFocus={(event) => {
            if (renaming()) event.preventDefault()
          }}
        >
          <Menu.Group>
            <Menu.GroupLabel>{language.t("menu.group.organize")}</Menu.GroupLabel>
            <Menu.Item onSelect={() => pins.toggle(props.entry().session.id)}>
              {pins.isPinned(props.entry().session.id) ? language.t("common.unpin") : language.t("common.pin")}
            </Menu.Item>
            <Menu.Item onSelect={startRename}>{language.t("common.rename")}</Menu.Item>
            <Show when={targets().length > 0}>
              <Menu.Sub>
                <Menu.SubTrigger>{language.t("session.moveTo")}</Menu.SubTrigger>
                <Menu.Portal>
                  <Menu.SubContent class="w-max min-w-[172px] max-w-[calc(100vw-32px)]">
                    <For each={targets()}>
                      {(target) => (
                        <Menu.Item onSelect={() => props.onMove(props.entry(), target)}>
                          <bdi dir="auto" class="min-w-0 truncate">
                            {target.name}
                          </bdi>
                        </Menu.Item>
                      )}
                    </For>
                  </Menu.SubContent>
                </Menu.Portal>
              </Menu.Sub>
            </Show>
            <Menu.Item onSelect={() => props.onArchive(props.entry())}>
              {props.entry().session.time.archived !== undefined
                ? language.t("common.unarchive")
                : language.t("common.archive")}
            </Menu.Item>
            <Menu.Item onSelect={props.onBulkArchive}>{`${language.t("replica.session.bulkArchive")}…`}</Menu.Item>
            <Menu.Item onSelect={props.onBulkDelete}>{`${language.t("replica.session.bulkDelete")}…`}</Menu.Item>
          </Menu.Group>
          <Menu.Separator />
          <Menu.Group>
            <Menu.GroupLabel>{language.t("menu.group.copyExport")}</Menu.GroupLabel>
            <SessionMenuCopyID sessionID={props.entry().session.id} />
          </Menu.Group>
          <Menu.Separator />
          <Menu.Group>
            <Menu.GroupLabel>{language.t("menu.group.danger")}</Menu.GroupLabel>
            <Menu.Item data-variant="critical" onSelect={() => props.onDelete(props.entry())}>
              {language.t("common.delete")}…
            </Menu.Item>
          </Menu.Group>
        </Menu.Context.Content>
      </Menu.Context.Portal>
    </Menu.Context>
  )
}

/**
 * One project row: a fold button that is also the project's sortable handle. The folder icon brightens when the
 * project holds the open session, so the tree and the conversation it came from stay connected. Right-click offers the
 * same actions a conversation row offers its session, so the folder is a way into the project rather than a dead label,
 * and a rename edits the label where it stands.
 */
function ProjectRow(props: {
  project: Accessor<ReplicaProjectGroup>
  index: number
  active: Accessor<boolean>
  folded: Accessor<boolean>
  onToggle: () => void
  actions: ReturnType<typeof createProjectActions>
}) {
  const language = useLanguage()

  const platform = usePlatform()

  const global = useGlobal()

  const renameProject = useRenameProject()

  const copyPath = useCopyText({
    title: language.t("toast.project.copyPath.failed.title"),
    description: language.t("toast.project.copyPath.failed.description"),
  })

  const sortable = useSortable({
    // Same as a conversation row: the folder never leaves its place while it is carried.
    plugins: (defaults) => defaults.filter((plugin) => plugin !== OptimisticSortingPlugin),
    get id() {
      return `project:${props.project().key}`
    },
    get index() {
      return props.index
    },
    get group() {
      return PROJECT_GROUP
    },
    get data() {
      return { group: PROJECT_GROUP }
    },
    accept: (source) => source.data?.group === PROJECT_GROUP,
  })

  const nativeMenu = () => !!platform.showContextMenu

  const group = () => props.project()

  /** The folder the project's sessions share: every action here runs against it. */
  const directory = () => group().directory

  // A folder on another machine has no place here to open, so that row leaves the menu entirely.
  const canReveal = () => props.actions.canReveal(group().conn)

  // The global project stands for directories that belong to no repository, and an unregistered folder was never a
  // project: neither has a project row the trash could take.
  const canDelete = () => {
    const id = group().project?.id

    return !!id && id !== Project.ID.global
  }

  const revealLabel = () =>
    language.t(
      fileManagerApp(platform.platform === "desktop" ? (platform.os ?? "unknown") : "unknown").actionLabel,
    )

  // A folder the server has not reported yet still takes a name: the write falls back to the local record of it.
  const target = (): LocalProject => group().project ?? { worktree: directory() }

  const [renaming, setRenaming] = createSignal(false)

  const [draft, setDraft] = createSignal("")

  const [saving, setSaving] = createSignal(false)

  let row!: HTMLDivElement

  let input: HTMLInputElement | undefined

  const startRename = () => {
    if (renaming()) return
    setDraft(group().name)
    setRenaming(true)
    requestAnimationFrame(() => {
      input?.focus()
      input?.select()
    })
  }

  const endRename = () => {
    setRenaming(false)
    setSaving(false)
    requestAnimationFrame(() => row.focus())
  }

  const commitRename = async () => {
    if (saving()) return

    const name = draft().trim()
    const ctx = global.serverCtx(group().server)

    // Nothing to write, or nothing changed: the label simply goes back to standing still.
    if (!name || name === group().name || !ctx) {
      endRename()

      return
    }

    setSaving(true)

    // A failed write keeps the field open with the name in it, so a retry is a keystroke instead of a menu dive.
    if (await renameProject(ctx, target(), name)) endRename()
    else setSaving(false)
  }

  // Desktop draws the platform menu; only the web build needs the in-app one.
  const showNativeMenu = async (position: { x: number; y: number }) => {
    const show = platform.showContextMenu

    if (!show) return

    const conn = group().conn

    // Every row carries a glyph: a menu where only some items have one reads as a list with holes in it.
    const items: ContextMenuItem[] = [
      { id: "newSession", label: language.t("command.session.new"), icon: "newSession" },
      { type: "separator" },
      { id: "rename", label: language.t("common.rename"), icon: "rename" },
      {
        id: "fold",
        label: language.t(props.folded() ? "replica.project.unfold" : "replica.project.fold"),
        icon: props.folded() ? "unfold" : "fold",
      },
      { type: "separator" },
      { id: "copyPath", label: language.t("session.location.copyPath"), icon: "copy" },
    ]

    if (canReveal()) items.push({ id: "reveal", label: revealLabel(), icon: "reveal" })

    items.push(
      { type: "separator" },
      { id: "settings", label: `${language.t("project.settings.menu")}…`, icon: "project" },
    )

    // A folder the trash can take ends the menu under its own rule.
    if (canDelete())
      items.push({ type: "separator" }, { id: "delete", label: language.t("settings.projects.delete"), icon: "delete" })

    const chosen = await show(items, position)

    if (chosen === "newSession") props.actions.openNewSession(conn, directory())
    else if (chosen === "rename") startRename()
    else if (chosen === "fold") props.onToggle()
    else if (chosen === "copyPath") void copyPath(directory())
    else if (chosen === "reveal") props.actions.reveal(conn, target())
    else if (chosen === "settings") props.actions.edit(conn, target())
    else if (chosen === "delete") props.actions.remove(conn, target())
  }

  return (
    <Menu.Context modal={false}>
      <Menu.Context.Trigger
        as="div"
        data-replica-control
        ref={(element: HTMLDivElement) => {
          row = element
          sortable.ref(element)
        }}
        data-slot="replica-project-row"
        data-state={props.active() ? "active" : undefined}
        data-sortable-key={`project:${props.project().key}`}
        data-sortable-group={PROJECT_GROUP}
        data-dragging={sortable.isDragging() ? "" : undefined}
        aria-expanded={!props.folded()}
        role="button"
        tabindex={renaming() ? undefined : 0}
        class={`${ROW} outline-none focus-visible:[box-shadow:inset_0_0_0_1px_var(--color-icon-secondary)]`}
        onClick={() => {
          if (renaming()) return
          props.onToggle()
        }}
        onContextMenu={(event) => {
          if (!nativeMenu()) return
          event.preventDefault()
          void showNativeMenu({ x: event.clientX, y: event.clientY })
        }}
        onKeyDown={(event: KeyboardEvent) => {
          if (renaming() || event.key !== "Enter") return
          event.preventDefault()
          props.onToggle()
        }}
      >
        <Icon name={props.folded() ? "folder" : "folder-open"} class="replica-project-icon size-4 shrink-0" />
        <Show
          when={!renaming()}
          fallback={
            <InlineInput
              ref={input}
              data-slot="replica-project-name-input"
              aria-label={language.t("common.rename")}
              dir="auto"
              value={draft()}
              disabled={saving()}
              class="min-w-0 flex-1"
              onInput={(event) => setDraft(event.currentTarget.value)}
              onKeyDown={(event) => {
                event.stopPropagation()

                if (event.isComposing || event.keyCode === 229) return

                if (event.key === "Enter") {
                  event.preventDefault()
                  void commitRename()

                  return
                }

                if (event.key !== "Escape") return
                event.preventDefault()
                endRename()
              }}
              onPointerDown={(event) => {
                if (renaming()) event.stopPropagation()
              }}
              onClick={(event) => {
                event.preventDefault()
                event.stopPropagation()
              }}
              onBlur={() => {
                // Escape already closed the field; the blur that follows it is the row taking focus back, not the
                // user leaving the name to keep. A menu closing takes focus with it, and that is not a leave either.
                if (!renaming() || !document.hasFocus()) return
                void commitRename()
              }}
            />
          }
        >
          <span data-slot="replica-project-name" class="min-w-0 flex-1 truncate">
            {props.project().name}
          </span>
        </Show>
        <Icon
          name="chevron-down"
          size="small"
          class="replica-project-chevron shrink-0 text-[var(--color-icon-secondary)]"
        />
      </Menu.Context.Trigger>
      <Menu.Context.Portal>
        <Menu.Context.Content
          onCloseAutoFocus={(event) => {
            if (renaming()) event.preventDefault()
          }}
        >
          <Menu.Group>
            <Menu.GroupLabel>{language.t("menu.group.open")}</Menu.GroupLabel>
            <Menu.Item onSelect={() => props.actions.openNewSession(group().conn, directory())}>
              {language.t("command.session.new")}
            </Menu.Item>
          </Menu.Group>
          <Menu.Separator />
          <Menu.Group>
            <Menu.GroupLabel>{language.t("menu.group.organize")}</Menu.GroupLabel>
            <Menu.Item onSelect={startRename}>{language.t("common.rename")}</Menu.Item>
            <Menu.Item onSelect={props.onToggle}>
              {language.t(props.folded() ? "replica.project.unfold" : "replica.project.fold")}
            </Menu.Item>
          </Menu.Group>
          <Menu.Separator />
          <Menu.Group>
            <Menu.GroupLabel>{language.t("menu.group.copyExport")}</Menu.GroupLabel>
            <Menu.Item onSelect={() => void copyPath(directory())}>{language.t("session.location.copyPath")}</Menu.Item>
            <Show when={canReveal()}>
              <Menu.Item onSelect={() => props.actions.reveal(group().conn, target())}>
                {revealLabel()}
              </Menu.Item>
            </Show>
          </Menu.Group>
          <Menu.Separator />
          <Menu.Group>
            <Menu.GroupLabel>{language.t("menu.group.settings")}</Menu.GroupLabel>
            <Menu.Item onSelect={() => props.actions.edit(group().conn, target())}>
              {language.t("project.settings.menu")}…
            </Menu.Item>
          </Menu.Group>
          <Show when={canDelete()}>
            <Menu.Separator />
            <Menu.Group>
              <Menu.GroupLabel>{language.t("menu.group.danger")}</Menu.GroupLabel>
              <Menu.Item data-variant="critical" onSelect={() => props.actions.remove(group().conn, target())}>
                {language.t("settings.projects.delete")}
              </Menu.Item>
            </Menu.Group>
          </Show>
        </Menu.Context.Content>
      </Menu.Context.Portal>
    </Menu.Context>
  )
}

function ConversationNav() {
  const language = useLanguage()
  const tabs = useTabs()
  const layout = useLayout()
  const global = useGlobal()
  const inbox = createSessionInbox({ archived: true })
  const servers = useServers()
  const pins = usePinnedSessions()
  const dialog = useDialog()
  const settings = useSettings()
  const share = createSessionShare({ enabled: () => settings.experimental.crossDeviceShare() })

  // The folder menu runs the same actions the home project list does, so the sidebar asks that module for them once
  // and hands the result to every row rather than rebuilding it per row.
  const projectActions = createProjectActions()

  const openSearch = () =>
    void import("@/shell/commands/session-search").then(({ DialogSessionSearch }) =>
      dialog.show(() => <DialogSessionSearch />),
    )

  /** Hands the session to another machine; the store delivers it on that machine's next heartbeat. */
  const shareTo = async (entry: InboxEntry, machine: FleetMachine) => {
    try {
      await entry.ctx.sdk.api.experimental.fleet.share({ sessionID: entry.session.id, target: machine.id })
      showToast({
        variant: "success",
        icon: "circle-check",
        title: language.t("toast.session.share.success.title"),
        description: language.t("toast.session.share.success.description", {
          session: sessionLabel(entry.session),
          machine: machine.name,
        }),
      })
    } catch (cause) {
      showToast({
        variant: "error",
        title: language.t("toast.session.share.failed.title"),
        description:
          cause instanceof Error ? cause.message : language.t("toast.session.share.failed.description"),
      })
    }
  }

  // A cross-session delivery sends a letter from the sender's row to the recipient's. Only `send` stamps the
  // envelope into the payload, so a person's own prompt never triggers it.
  createEffect(() => {
    for (const conn of global.servers.list()) {
      const server = ServerConnection.key(conn)
      const ctx = global.serverCtx(server)

      if (!ctx) continue

      onCleanup(
        ctx.data.on("session.inbox.enqueued", (event) => {
          if (event.data.item.type !== "user") return
          const from = deliveryFrom(event.data.item.payload.metadata)

          if (!from) return
          // The recipient row arrives with this event, so measure the rows after the list has rendered.
          requestAnimationFrame(() =>
            requestAnimationFrame(() => playDeliveryFlight(server, from, event.data.sessionID)),
          )
        }),
      )

      // A created session grows out of the row that made it. The event arrives before the new row renders, so the
      // two frames below let the list settle and give the branch somewhere to land.
      onCleanup(
        ctx.data.on("session.created", (event) => {
          const by = createdFrom(event.data.metadata)

          // A session the person made themselves has no creator to name, so it simply appears.
          if (!by) return

          const target = event.data.sessionID

          // A row that is already open carries its own activity; a creation cue would read as stale news.
          if (openedSessions.has(target)) return

          // The list paints the new row from a later refresh than this event, so it can take seconds to
          // arrive. Poll for it: drawing into a row that does not exist yet paints nothing at all.
          const started = performance.now()

          const draw = () => {
            if (replicaRow(server, target)) {
              playBranchGrowth(server, by, target)

              return
            }

            if (performance.now() - started > 10000) return

            setTimeout(draw, 50)
          }

          draw()
        }),
      )
    }
  })

  // A withdrawal has no flight. The target row stamps itself and names the sender at its trailing edge. One undo
  // can cancel several items; the count aggregates them so the stamp plays once.
  const voidBatches = new Map<string, { count: number; timer: ReturnType<typeof setTimeout> }>()

  createEffect(() => {
    onCleanup(() => {
      for (const batch of voidBatches.values()) clearTimeout(batch.timer)
      voidBatches.clear()
    })

    for (const conn of global.servers.list()) {
      const server = ServerConnection.key(conn)
      const ctx = global.serverCtx(server)

      if (!ctx) continue

      onCleanup(
        ctx.data.on("session.inbox.cancelled", (event) => {
          const by = event.data.by

          // A local removal in the target is not a cross-session withdrawal, so nothing is stamped.
          if (!by) return

          const target = event.data.sessionID
          const key = `${server}|${target}|${by}`
          const batch = voidBatches.get(key)
          const count = (batch?.count ?? 0) + 1

          if (batch) clearTimeout(batch.timer)
          const timer = setTimeout(() => voidBatches.delete(key), 1500)
          voidBatches.set(key, { count, timer })

          requestAnimationFrame(() => requestAnimationFrame(() => playUndoDrop(server, target, by, count)))
        }),
      )
    }
  })

  const [order, setOrder] = persisted(Persist.global("replica.sidebar.sessions"), SidebarSessionOrder, {
    recent: {},
    projects: [],
  })

  /** The folder a session belongs to: its project, or the unregistered bucket for a directory never added. */
  const folderKeyFor = (entry: InboxEntry) =>
    entry.ctx.projects.forSession(entry.session)?.id ?? `${UNREGISTERED_GROUP}${entry.server}`

  // The order a project's sessions read in. A stored bucket wins; a session it does not list joins in creation order.
  // PMT ISSUE [261229]: 每个项目只读自己的桶，别的项目置顶改不到它。
  const projectOrder = (projectKey: string, list: InboxEntry[]) => {
    const bucket = order.recent[projectKey] ?? []
    const listed = new Map(list.map((entry) => [entry.session.id, entry]))
    const ranked = new Set(bucket)
    const fresh = list
      .filter((entry) => !ranked.has(entry.session.id))
      .toSorted(
        (a, b) =>
          b.session.time.created - a.session.time.created ||
          (a.session.id < b.session.id ? -1 : a.session.id > b.session.id ? 1 : 0),
      )
    return [...bucket.flatMap((id) => listed.get(id) ?? []), ...fresh]
  }

  // A new user prompt lifts its session to the top of its own project. Only user prompts move a row; steps, tools and
  // run outcomes could repeat this on every event and make the list jump while the run goes. The bucket belongs to
  // the project alone, so a promotion never reorders another project, and `order.projects` (folder order) is never
  // touched.
  // PMT ISSUE [261229]: 只在用户刚开始执行对话时置顶会话，且只改它所属项目自己的桶。
  createEffect(() => {
    for (const conn of global.servers.list()) {
      const ctx = global.serverCtx(ServerConnection.key(conn))

      if (!ctx) continue

      onCleanup(
        ctx.data.on("session.inbox.enqueued", (event) => {
          if (event.data.item.type !== "user") return
          const entry = inbox.byKey().get(`${ServerConnection.key(conn)}\0${event.data.sessionID}`)
          if (!entry) return
          const sessionID = entry.session.id
          if (pins.ids().includes(sessionID)) return

          const projectKey = folderKeyFor(entry)
          const bucket = order.recent[projectKey] ?? []
          if (bucket[0] === sessionID) return

          setOrder("recent", projectKey, [sessionID, ...bucket.filter((id) => id !== sessionID)])
        }),
      )
    }
  })

  // The insertion line while a row is carried. The list never moves during a drag, so a pointer move writes this one
  // fixed element at most, never a row, a placeholder or the order.
  const [dropLine, setDropLine] = createSignal<{ top: number; left: number; width: number } | undefined>()

  // The rows read when the drag started, in the order they sit on screen. Nothing reflows the list while a row is
  // carried, so these boxes stay valid until the column itself scrolls.
  let dragRows: DropRow[] = []

  // The carried row, its key, and the last pointer position. A column scroll moves the boxes under a still pointer,
  // so the line is recomputed from these three rather than from another pointer move.
  let carried: Element | undefined
  let carriedKey = ""
  let pointer = { x: 0, y: 0 }

  // The column's box, read when the drag starts: past its right edge the drag offers machines instead of a slot.
  let dragColumn: DOMRect | undefined

  const setCarried = (element: Element | undefined) => {
    carried?.removeAttribute("data-dragging")
    carried = element
    carried?.setAttribute("data-dragging", "")
  }

  // The carried row's shadow: one copy of the row, built when the drag starts and then only translated. The row under
  // the pointer is never rebuilt, and the original stays in the list as the place the row came from.
  let ghostLayer: HTMLDivElement | undefined
  let grab = { x: 0, y: 0 }

  const moveGhost = (point: { x: number; y: number }) => {
    if (!ghostLayer) return

    ghostLayer.style.transform = `translate3d(${point.x - grab.x}px, ${point.y - grab.y}px, 0)`
  }

  const clearGhost = () => {
    ghostLayer?.remove()
    ghostLayer = undefined
  }

  const buildGhost = (element: Element, point: { x: number; y: number }) => {
    clearGhost()

    const clone = element.cloneNode(true)
    // The scroll column masks its own content for the edge fades; a shadow moving inside that mask repaints the whole
    // faded area, so the shadow is hosted by the column itself instead.
    const host = list()?.closest('[data-slot="replica-sidebar"]')

    if (!(clone instanceof HTMLElement) || !(host instanceof HTMLElement)) return

    const rect = element.getBoundingClientRect()

    // The copy must not answer a pointer, a query or a sortable lookup: it is a picture of the row, not a row.
    clone.removeAttribute("data-sortable-key")
    clone.removeAttribute("data-sortable-group")
    clone.removeAttribute("data-dragging")
    clone.removeAttribute("data-state")
    // The copy holds the row's buttons and links; without `inert` they would stay focusable inside a picture of a row.
    clone.setAttribute("aria-hidden", "true")
    clone.setAttribute("inert", "")

    grab = { x: point.x - rect.left, y: point.y - rect.top }

    ghostLayer = document.createElement("div")
    ghostLayer.dataset.slot = "replica-drag-ghost"
    ghostLayer.style.width = `${rect.width}px`
    ghostLayer.append(clone)
    host.append(ghostLayer)
    moveGhost(point)
  }

  onCleanup(clearGhost)

  // The line sits on the slot under the pointer. Writing the same box again would still restyle it, so only a slot
  // that moved is written; the setter keeps the previous object when nothing changed.
  const showDropLine = () => {
    const area = list()?.getBoundingClientRect()

    const inside =
      !!area && pointer.x >= area.left && pointer.x <= area.right && pointer.y >= area.top && pointer.y <= area.bottom

    const slot = inside ? dropSlotAt(dragRows, pointer.y, carriedKey) : undefined
    const next = slot ? { top: slot.top, left: slot.left, width: slot.width } : undefined

    setDropLine((current) =>
      current?.top === next?.top && current?.left === next?.left && current?.width === next?.width ? current : next,
    )
  }

  // Pinned sessions live in their own section above the tree, in pin order, so pinning reads as a promotion instead
  // of a badge. The project tree leaves them out of its rows.
  const pinnedIDs = () => new Set(pins.ids())

  // A dragged order wins inside each project's own bucket. A session that arrives afterwards joins the top of its
  // project in creation order, so sending a message never reorders the list under the pointer. The list is read
  // project by project; `projectGroups` groups it, so every entry it contains must carry its project key.
  const recent = createMemo(() => {
    // Archived sessions live in the session manager, so the workspace list stays focused on current work.
    const list = inbox.entries().filter((entry) => !inboxArchived(entry))
    const byProject = new Map<string, InboxEntry[]>()
    for (const entry of list) {
      const projectKey = folderKeyFor(entry)
      const bucket = byProject.get(projectKey)
      if (bucket) bucket.push(entry)
      else byProject.set(projectKey, [entry])
    }

    // Every loaded entry is listed; the sidebar scrolls instead of hiding the tail behind a fixed count.
    const ordered = [...byProject.entries()].flatMap(([projectKey, entries]) => projectOrder(projectKey, entries))

    const route = layout.route()
    const currentID = route.type === "session" ? route.sessionId : undefined

    // The open session stays reachable even when it is older than the fetched index.
    if (currentID && !ordered.some((entry) => entry.session.id === currentID)) {
      const current = list.find((entry) => entry.session.id === currentID)

      if (current) ordered.push(current)
    }

    return ordered
  })

  /** Pinned rows in pin order; a pin whose session has not loaded yet simply has no row. */
  const pinnedEntries = createMemo(() => {
    const byID = new Map(recent().map((entry) => [entry.session.id, entry]))

    return pins.ids().flatMap((id) => byID.get(id) ?? [])
  })

  /**
   * The recent list read as a project tree: one folder row per project with its sessions underneath. A folder outlives
   * the rows under it: a project this client lists keeps its folder before it holds a session, and one whose sessions
   * are all archived still has them, so the folder never vanishes with its last visible row. A project the user
   * dragged keeps that position; the rest follow the list itself. A folder's sessions read in the order the recent
   * list stores; a drag rewrites that order, and so does a run that ends, so the two never fight over the list.
   */
  const projectGroups = createMemo(() => {
    const groups = new Map<string, ReplicaProjectGroup>()

    /** The folder a session belongs to, created on first sight so a folder can be built before its rows arrive. */
    const folderFor = (entry: InboxEntry) => {
      const project = entry.ctx.projects.forSession(entry.session)
      // A session whose directory was never added as a project belongs to the unregistered group rather than a
      // project row, because opening a location never registers it.
      const key = project?.id ?? `${UNREGISTERED_GROUP}${entry.server}`
      const existing = groups.get(key)

      if (existing) return existing

      const folder: ReplicaProjectGroup = {
        key,
        name: project ? displayName(project) : language.t("replica.project.unregistered"),
        entries: [],
        pinned: false,
        server: entry.server,
        conn: entry.conn,
        directory: project?.worktree ?? entry.session.location.directory,
        project,
      }

      groups.set(key, folder)

      return folder
    }

    // Rows join in the order the recent list stores, which a drag and a finished run both rewrite.
    for (const entry of recent()) folderFor(entry).entries.push(entry)

    // An archived session still says its project exists, so it keeps the folder even when the archive toggle hides
    // the row itself.
    for (const entry of inbox.entries()) folderFor(entry)

    // A listed project owns a folder before it has any session, the way Home lists it, so adding one shows up at once.
    // A folder a session already built keeps its own name and directory: two projects can share an ID such as `global`.
    for (const conn of servers.visible) {
      const server = ServerConnection.key(conn)
      const ctx = global.serverCtx(server)

      if (!ctx) continue

      for (const project of ctx.projects.used()) {
        if (groups.has(project.id)) continue

        groups.set(project.id, {
          key: project.id,
          name: displayName(project),
          entries: [],
          pinned: false,
          server,
          conn,
          directory: project.worktree,
          project,
        })
      }
    }

    const pinned = pinnedIDs()
    const ranked = order.projects

    const rank = (key: string) => {
      // Unregistered directories always sit after the registered projects.
      if (key.startsWith(UNREGISTERED_GROUP)) return ranked.length + 1
      const index = ranked.indexOf(key)

      return index === -1 ? ranked.length : index
    }

    return [...groups.values()]
      .flatMap((group) => {
        const entries = group.entries.filter((entry) => !pinned.has(entry.session.id))

        // An unregistered directory is only a folder while one of its sessions shows; a project keeps its own.
        if (entries.length === 0 && group.key.startsWith(UNREGISTERED_GROUP)) return []

        return [{ ...group, entries, pinned: group.entries.some((entry) => pinned.has(entry.session.id)) }]
      })
      .toSorted((a, b) => rank(a.key) - rank(b.key))
  })

  // Rows leave the list through its top and bottom edges, so fade them there rather than cutting them off. The fade
  // shows only on the edges the list can actually scroll, which the row count and the scroll position decide.
  const [list, setList] = createSignal<HTMLDivElement>()

  // The count effect fires right after the rows were written. Reading `scrollTop`/`scrollHeight` there forces the
  // browser to lay the whole list out synchronously, ahead of the frame it was about to lay out anyway — on a long
  // session that layout is the expensive part of switching conversations. Defer the read to one frame so the browser
  // lays out once and the fade reads a settled box; a scroll only re-reads when the offset actually moved.
  let fadeFrame: number | undefined
  let fadeForce = false
  let fadeTop = -1

  const measureFades = (element: HTMLDivElement) => {
    const top = element.scrollTop

    if (!fadeForce && top === fadeTop) return

    fadeForce = false
    fadeTop = top
    element.toggleAttribute("data-fade-top", top > 0)
    element.toggleAttribute("data-fade-bottom", element.scrollHeight - top - element.clientHeight > 1)
  }

  const scheduleFades = (force = false) => {
    fadeForce ||= force

    if (fadeFrame !== undefined) return

    fadeFrame = requestAnimationFrame(() => {
      fadeFrame = undefined
      const element = list()

      if (!element) {
        fadeForce = false

        return
      }

      measureFades(element)
    })
  }

  onCleanup(() => {
    if (fadeFrame !== undefined) cancelAnimationFrame(fadeFrame)
  })

  createEffect(
    on(
      () => pinnedEntries().length + projectGroups().length,
      () => scheduleFades(true),
      { defer: true },
    ),
  )

  // A folded project stays folded while the list re-sorts underneath, because the key is the project, not the row.
  const [foldedProjects, setFoldedProjects] = createSignal<ReadonlySet<string>>(new Set())

  const toggleProject = (key: string) => {
    setFoldedProjects((current) => {
      const next = new Set(current)

      if (next.has(key)) next.delete(key)
      else next.add(key)

      return next
    })
  }

  const currentTab = createMemo(() => {
    const route = layout.route()

    if (route.type === "session") return tabs.sessionTab(route.server, route.sessionId)

    if (route.type === "draft")
      return tabs.store.find((item) => item.type === "draft" && item.draftID === route.draftID)
  })

  const active = (entry: InboxEntry) => {
    const tab = currentTab()

    return !!tab && tab.type === "session" && tab.server === entry.server && tab.sessionId === entry.session.id
  }

  /**
   * Brings the row of the conversation this window has open back into view. A folded project unfolds first, so the
   * row is not scrolled to while its panel is still clipped shut; a row that is not listed (an archived session with
   * the archive hidden) has nowhere to go and the click does nothing.
   */
  const locate = () => {
    const tab = currentTab()

    if (tab?.type !== "session") return

    const row = list()?.querySelector<HTMLElement>(
      `[data-slot="replica-row"][data-session-server="${CSS.escape(tab.server)}"][data-session-id="${CSS.escape(tab.sessionId)}"]`,
    )

    if (!row) return

    const group = projectGroups().find((item) =>
      item.entries.some((entry) => entry.server === tab.server && entry.session.id === tab.sessionId),
    )

    const reduceMotion = () => document.documentElement.dataset.motion === "reduce"
    const reveal = () => row.scrollIntoView({ block: "center", behavior: reduceMotion() ? "auto" : "smooth" })

    if (!group || !foldedProjects().has(group.key)) {
      reveal()

      return
    }

    setFoldedProjects((current) => {
      const next = new Set(current)

      next.delete(group.key)

      return next
    })

    // The panel's rows animate open; scrolling into the still-short list would clamp at its current end.
    if (reduceMotion()) {
      reveal()

      return
    }

    const panel = row.closest<HTMLElement>(".replica-project-sessions")
    const timer = setTimeout(finish, 250)

    function finish() {
      clearTimeout(timer)
      panel?.removeEventListener("transitionend", finish)
      reveal()
    }

    panel?.addEventListener("transitionend", finish)
  }

  /** The project that holds the open session, so its folder can brighten without tinting the whole tree. */
  const activeProjectKeys = createMemo(() => {
    const keys = new Set<string>()
    const tab = currentTab()

    if (!tab || tab.type !== "session") return keys

    const entry = recent().find((item) => item.server === tab.server && item.session.id === tab.sessionId)

    if (!entry) return keys

    const project = entry.ctx.projects.forSession(entry.session)
    keys.add(project?.id ?? project?.worktree ?? entry.session.location.directory)

    return keys
  })

  const open = (entry: InboxEntry) => {
    const directory = entry.ctx.projects.forSession(entry.session)?.worktree ?? entry.session.location.directory
    inbox.open(entry)
    entry.ctx.projects.touch(directory)
  }

  const archive = (entry: InboxEntry) => {
    if (inboxArchived(entry)) {
      void inbox.unarchive(entry)

      return
    }

    void inbox.archive(entry)
  }

  /**
   * The folders on the session's own server that it does not already sit in. They are the rows a drop targets, so the
   * menu and a drag agree on what counts as another project.
   */
  const moveTargets = (entry: InboxEntry): SessionMoveTarget[] => {
    const current = entry.ctx.projects.forSession(entry.session)?.worktree ?? entry.session.location.directory
    const key = pathKey(current)

    return projectGroups().flatMap((group) =>
      group.server === entry.server && group.project && pathKey(group.directory) !== key
        ? [{ name: group.name, directory: group.project.worktree, projectID: group.project.id }]
        : [],
    )
  }

  const moveSession = (entry: InboxEntry, target: SessionMoveTarget) =>
    void inbox.relocate(entry, { directory: target.directory, projectID: target.projectID })

  // Bulk archiving and deleting run through the same one-row paths, so every picked session moves its cached row and
  // closes its tabs exactly the way the row menu would. The picker sees a snapshot taken here: the live list re-sorts
  // on every activity tick and sheds archived rows, which would shuffle the checkboxes under the pointer. Archiving
  // offers only unarchived sessions; deleting offers everything, because the trash outranks the archive.
  const bulkArchive = () => {
    const snapshot = [...inbox.entries()]

    dialog.show(() => (
      <BulkSessionDialog
        entries={snapshot.filter((entry) => !inboxArchived(entry))}
        title={language.t("replica.bulkArchive.title")}
        description={language.t("replica.bulkArchive.description")}
        empty={language.t("replica.bulkArchive.empty")}
        confirm={(count) => language.plural("replica.bulkArchive.confirm", count)}
        onConfirm={(selected) => selected.forEach((entry) => void inbox.archive(entry))}
      />
    ))
  }

  const bulkDelete = () => {
    const snapshot = [...inbox.entries()]

    dialog.show(() => (
      <BulkSessionDialog
        entries={snapshot}
        title={language.t("replica.bulkDelete.title")}
        description={language.t("replica.bulkDelete.description")}
        empty={language.t("replica.bulkDelete.empty")}
        confirm={(count) => language.plural("replica.bulkDelete.confirm", count)}
        tone="danger"
        onConfirm={(selected) =>
          selected.forEach((entry) => {
            pins.remove(sessionTreeIDs(entry.ctx.data.session.list(), entry.session.id))
            void inbox.trash(entry)
          })
        }
      />
    ))
  }

  const confirmDelete = (entry: InboxEntry) => {
    const ids = sessionTreeIDs(entry.ctx.data.session.list(), entry.session.id)

    void dialog.show(() => (
      <Dialog fit>
        <DialogHeader hideClose>
          <DialogTitleGroup
            title={language.t("session.delete.title")}
            description={language.t("session.delete.confirm", { name: sessionLabel(entry.session) })}
          />
        </DialogHeader>
        <DialogFooter>
          <Button variant="neutral" autofocus onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
          <Button
            variant="danger"
            onClick={() => {
              dialog.close()
              pins.remove(ids)
              void inbox.trash(entry)
            }}
          >
            {language.t("session.delete.button")}
          </Button>
        </DialogFooter>
      </Dialog>
    ))
  }

  return (
    <>
      {/* The action row stays put while the list scrolls under it, the way the brand and the primary nav above do. */}
      <div
        data-slot="replica-workspace-head"
        class="mt-2 flex h-7 shrink-0 items-center justify-end ps-2 pe-3"
      >
        <div class="flex items-center gap-0.5">
          <Tooltip placement="top" openDelay={400} value={language.t("replica.workspace.search")}>
            <button
              type="button"
              data-replica-control
              aria-label={language.t("replica.workspace.search")}
              class={HEAD_BUTTON}
              onClick={openSearch}
            >
              <Icon name="magnifying-glass" size="small" />
            </button>
          </Tooltip>
          <Tooltip placement="top" openDelay={400} value={language.t("replica.sessionManager.title")}>
            <button
              type="button"
              data-replica-control
              aria-label={language.t("replica.sessionManager.title")}
              class={HEAD_BUTTON}
              onClick={() => void dialog.show(() => <SessionManagerDialog />)}
            >
              <Icon name="archive-box" size="small" />
            </button>
          </Tooltip>
          <Tooltip placement="top" openDelay={400} value={language.t("replica.workspace.locate")}>
            <button
              type="button"
              data-replica-control
              aria-label={language.t("replica.workspace.locate")}
              class={`${HEAD_BUTTON} disabled:pointer-events-none disabled:opacity-40`}
              disabled={currentTab()?.type !== "session"}
              onClick={locate}
            >
              <Icon name="locate" size="small" />
            </button>
          </Tooltip>
        </div>
      </div>

      <div
        ref={setList}
        data-slot="replica-sidebar-scroll"
        class="min-h-0 flex-1 overflow-y-auto px-2 pb-3"
        onScroll={(event) => {
          scheduleFades()

          // The row boxes were read when the drag started, so a column scroll under a still pointer moves them.
          if (carried) {
            dragRows = dropRows()
            showDropLine()
          }

          const element = event.currentTarget

          // Start the next page before the list runs out, so scrolling never stops at an empty edge.
          if (element.scrollHeight - element.scrollTop - element.clientHeight > 320) return

          void inbox.loadMore()
        }}
      >
        <DragDropProvider
          sensors={(defaults) => [
            // No keyboard sensor: the sidebar draws its own drag feedback, and dnd-kit's keyboard sorting needs the
            // drag shape its feedback plugin would build. A row stays a plain button for the keyboard.
            ...defaults.filter((sensor) => sensor !== PointerSensor && sensor !== KeyboardSensor),
            PointerSensor.configure({
              activationConstraints: [new PointerActivationConstraints.Distance({ value: 4 })],
              // A row is a button (a project folder) or holds the session's own click target, and the sensor's
              // default guard refuses a drag that starts on one of those. The whole row is the handle here.
              preventActivation: () => false,
            }),
          ]}
          modifiers={[RestrictToVerticalAxis, RestrictToElement.configure({ element: () => list() ?? null })]}
          plugins={(defaults) => [
            // Everything the preset adds for a drag's look is out. The feedback plugin measures and rewrites the
            // carried row on every pointer move, and it, the cursor and the selection plugin each inject a
            // document-wide stylesheet when a drag starts and remove it on the drop, restyling every element in the
            // app twice per drag. The line and the shadow below are the whole drag's look.
            ...defaults.filter(
              (plugin) =>
                plugin !== Accessibility &&
                plugin !== Cursor &&
                plugin !== PreventSelection &&
                plugin !== Feedback,
            ),
          ]}
          onDragStart={(event) => {
            const source = event.operation.source

            if (!isSortable(source)) return

            const point = event.operation.position.current

            setCarried(source.element)
            carriedKey = String(source.id)
            dragRows = dropRows()
            dragColumn = list()?.closest('[data-slot="replica-sidebar"]')?.getBoundingClientRect()

            if (source.element) buildGhost(source.element, point)
          }}
          onDragMove={(event) => {
            const source = event.operation.source

            if (!isSortable(source)) return

            pointer = event.operation.position.current
            moveGhost(pointer)
            showDropLine()

            // Past the column the row is no longer being sorted: the machine list opens beside the pointer, and
            // coming back inside hands the drag back to the list.
            if (dragColumn && pointer.x > dragColumn.right + SHARE_CLEARANCE) {
              const entry = inbox.byKey().get(carriedKey)

              if (entry) {
                if (share.panel().type === "off") share.open(entry, pointer)
                share.hoverAt(pointer)
              }
            } else {
              share.close()
            }
          }}
          onDragEnd={(event) => {
            const source = event.operation.source
            const machine = share.target()

            setDropLine(undefined)
            setCarried(undefined)
            clearGhost()
            dragRows = []
            dragColumn = undefined
            carriedKey = ""
            share.close()

            if (event.canceled || !isSortable(source)) return

            // A release over a machine sends the session there instead of reordering the list.
            if (machine) {
              const entry = inbox.byKey().get(String(source.id))

              if (entry) void shareTo(entry, machine)

              return
            }

            const sourceGroup = String(source.data?.group ?? "")
            // The list never moves with the pointer, so dnd-kit's own index cannot say where the row lands. The
            // pointer does: the row stack under it, minus the row being carried.
            const slot = dropSlotAt(dropRows(), event.operation.position.current.y, String(source.id))

            if (!slot) return

            const group = slot.group
            const landing = slot.index

            const accepted =
              group === sourceGroup ||
              (sourceGroup.startsWith(`${RECENT_GROUP}:`) && group.startsWith(`${RECENT_GROUP}:`))

            if (!accepted) return

            // A conversation dropped into another project's list moves into that folder: the server changes the
            // session's directory and records the switch, so the agent learns its working directory changed.
            if (group !== sourceGroup) {
              const entry = inbox.byKey().get(String(source.id))
              const target = projectGroups().find((item) => projectSessionGroup(item.key) === group)

              if (!sourceGroup.startsWith(`${RECENT_GROUP}:`) || !entry || !target) return

              // Place the arrival where it was dropped so the folder does not reshuffle once the change lands.
              // Each project holds its own bucket, so the arrival is written into the target project's bucket
              // and the source project's bucket is left untouched. The bucket keeps pinned rows too, so the new
              // order is built from the full list and only the moved row is lifted in at its dropped slot.
              const visible = target.entries.map((item) => item.session.id)
              const at = Math.max(0, Math.min(landing, visible.length))
              const anchor = visible[at]
              const targetAll = recent()
                .filter((item) => folderKeyFor(item) === target.key)
                .map((item) => item.session.id)
              // Resolve the visible anchor to its place inside the full bucket, pinned rows included.
              const seat = anchor === undefined ? targetAll.length : targetAll.indexOf(anchor)
              const targetNext = [...targetAll.filter((id) => id !== entry.session.id)]
              targetNext.splice(seat < 0 ? targetNext.length : seat, 0, entry.session.id)
              const sourceKey = sourceGroup.slice(RECENT_GROUP.length + 1)
              const sourceBucket = order.recent[sourceKey] ?? []
              const without = sourceBucket.filter((id) => id !== entry.session.id)
              if (sourceKey !== target.key && without.length !== sourceBucket.length) setOrder("recent", sourceKey, without)
              // PMT ISSUE [261229]: 跨项目移动只写目标项目的桶，并把行按落点写进去。
              setOrder("recent", target.key, targetNext)
              void inbox.relocate(entry, { directory: target.directory, projectID: target.project?.id })

              return
            }

            if (source.initialIndex === landing) return

            if (group === PROJECT_GROUP) {
              setOrder(
                "projects",
                arrayMove(
                  projectGroups().map((item) => item.key),
                  source.initialIndex,
                  landing,
                ),
              )

              return
            }

            if (group === PINNED_GROUP) {
              pins.reorder(
                arrayMove(
                  pinnedEntries().map((entry) => entry.session.id),
                  source.initialIndex,
                  landing,
                ),
              )

              return
            }

            const projectKey = group.startsWith(`${RECENT_GROUP}:`) ? group.slice(RECENT_GROUP.length + 1) : undefined

            if (projectKey !== undefined) {
              // A project reorders inside itself. Its bucket is independent of every other project, so a drag in
              // one project never moves a row in another, and the pinned section keeps its own order.
              const entries = projectGroups().find((item) => item.key === projectKey)?.entries

              if (!entries) return

              // The bucket holds the project's whole list, pinned rows included, so the moved rows are lifted out of
              // the visible slots and put back in place: a drag must not drop a pinned row from the stored order.
              const visible = entries.map((entry) => entry.session.id)
              // PMT ISSUE [261229]: 拖动排序只写当前项目的桶，不整表覆盖别的项目；pinned 行也从完整桶里保留。
              const all = recent()
                .filter((entry) => folderKeyFor(entry) === projectKey)
                .map((entry) => entry.session.id)
              const slots = all.flatMap((id, index) => (visible.includes(id) ? [index] : []))
              const next = [...all]

              arrayMove(visible, source.initialIndex, landing).forEach((id, index) => (next[slots[index]] = id))
              setOrder("recent", projectKey, next)

              return
            }

            if (group !== RECENT_GROUP) return
            // A legacy drop on the flat group is kept as a per-project write; it only exists if a row is left over
            // without a project key, which normal rendering does not produce.
            setOrder("recent", RECENT_GROUP, arrayMove(
              recent().map((entry) => entry.session.id),
              source.initialIndex,
              landing,
            ))
          }}
        >
          <Show when={pinnedEntries().length > 0}>
            <div class="flex flex-col gap-[2px]">
              <h3 class={SECTION}>{language.t("replica.workspace.pinned")}</h3>
              <div class={LIST}>
                <Key each={pinnedEntries()} by={(entry) => entry.key}>
                  {(entry, index) => (
                    <SessionRow
                      entry={entry}
                      active={() => active(entry())}
                      group={PINNED_GROUP}
                      index={index()}
                      onOpen={open}
                      onArchive={archive}
                      onDelete={confirmDelete}
                      onBulkArchive={bulkArchive}
                      onBulkDelete={bulkDelete}
                      moveTargets={moveTargets}
                      onMove={moveSession}
                    />
                  )}
                </Key>
              </div>
            </div>
          </Show>
          <Show when={projectGroups().length > 0}>
            <div class="flex flex-col gap-[2px]" classList={{ "mt-3": pinnedEntries().length > 0 }}>
              <h3 class={SECTION}>{language.t("replica.workspace.name")}</h3>
              <Key each={projectGroups()} by={(group) => group.key}>
                {(group, index) => (
                  <div class="flex flex-col">
                    <ProjectRow
                      project={group}
                      index={index()}
                      active={() => activeProjectKeys().has(group().key)}
                      folded={() => foldedProjects().has(group().key)}
                      onToggle={() => toggleProject(group().key)}
                      actions={projectActions}
                    />
                    {/* The sessions fold open by grid rows, so the column grows instead of the list appearing at once. */}
                    <div class="replica-project-sessions" data-collapsed={foldedProjects().has(group().key)}>
                      <div class={`${LIST} ps-3 min-h-0 overflow-hidden`}>
                        <Key each={group().entries} by={(entry) => entry.key}>
                          {(entry, sessionIndex) => (
                            <SessionRow
                              entry={entry}
                              active={() => active(entry())}
                              group={projectSessionGroup(group().key)}
                              index={sessionIndex()}
                              crossProject
                              onOpen={open}
                              onArchive={archive}
                              onDelete={confirmDelete}
                              onBulkArchive={bulkArchive}
                              onBulkDelete={bulkDelete}
                              moveTargets={moveTargets}
                              onMove={moveSession}
                            />
                          )}
                        </Key>
                      </div>
                    </div>
                  </div>
                )}
              </Key>
            </div>
          </Show>
          <Show when={pinnedEntries().length === 0 && projectGroups().length === 0}>
            <p class="px-1 py-2 text-[13px] leading-5 text-[var(--color-text-tertiary)]">
              {language.t("replica.project.empty")}
            </p>
          </Show>
          {/* The landing slot: one fixed bar over the list, written only when the pointer resolves another slot. */}
          <Show when={dropLine()}>
            {(line) => (
              <div
                data-slot="replica-drop-line"
                aria-hidden="true"
                style={{ top: `${line().top}px`, left: `${line().left}px`, width: `${line().width}px` }}
              />
            )}
          </Show>
        </DragDropProvider>
      </div>
      <SessionShareOverlay panel={share.panel()} language={language} />
    </>
  )
}
