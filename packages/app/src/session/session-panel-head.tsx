import { createEffect, createMemo, Show } from "solid-js"
import { Icon } from "@vulkara/ui/icon"
import { displayName } from "@vulkara/ui/project-avatar"
import { containsDirectory, getFilename } from "@vulkara/util/path"
import { useLanguage } from "@/runtime/i18n/language"
import { usePlatform } from "@/runtime/platform/platform"
import { useServer } from "@/runtime/server/current"
import type { LocalProject } from "@/shell/state/layout"
import { ReplicaTitlebarActions } from "@/shell/replica/titlebar-actions"
import { SessionViewTabs } from "@/shell/replica/session-view-tabs"
import { WorkspaceBadge } from "@/shell/replica/workspace-badge"
import { createTitlebarHistory } from "@/shell/titlebar/history-store"
import { workspaceSelectionDirectories } from "@/workspaces/paths"

const BUTTON =
  "flex size-7 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-[var(--color-icon-secondary)] hover:bg-[var(--color-hover)] hover:text-[var(--color-icon-primary)] focus-visible:outline-none focus-visible:[box-shadow:inset_0_0_0_1px_var(--color-icon-secondary)] disabled:opacity-40 disabled:pointer-events-none"

/**
 * Windows: the window bar belongs to the caption strip, so the conversation's own head — its history controls, the
 * title and the trailing actions — takes the top slice of the answer panel instead of the window's top row.
 */
export function SessionPanelHead(props: {
  title: string | undefined
  /** The conversation's directory and project: the only pages whose head can name a workspace and its branch. */
  directory?: string
  project?: Omit<LocalProject, "expanded">
}) {
  const platform = usePlatform()
  const language = useLanguage()
  const history = createTitlebarHistory()
  const server = useServer()

  const workspace = createMemo(() => {
    const directory = props.directory
    const project = props.project

    if (!directory || !project) return
    const root = workspaceSelectionDirectories(project, []).find((item) => containsDirectory(item, directory))

    return {
      workspace: root ? getFilename(root) : displayName(project),
      branch: server.ctx.data.location.vcs.info({ directory })?.branch.current,
    }
  })

  // A branch only exists once this directory has been read; the session's own screens sync it, and a head that mounts
  // before them asks once.
  createEffect(() => {
    const directory = props.directory

    if (!directory) return

    void server.ctx.data.location.vcs.sync({ directory }).catch(() => undefined)
  })

  return (
    <Show when={platform.platform === "desktop" && platform.os === "windows"}>
      <div data-slot="session-panel-head" class="flex shrink-0 flex-col border-b border-v2-border-border-base">
        <div class="flex h-10 items-center gap-1 ps-2 pe-3">
          <button
            type="button"
            class={BUTTON}
            aria-label={language.t("replica.titlebar.back")}
            disabled={!history.canBack()}
            onClick={history.back}
          >
            <Icon name="outline-arrow-left" size="small" />
          </button>
          <button
            type="button"
            class={BUTTON}
            aria-label={language.t("replica.titlebar.forward")}
            disabled={!history.canForward()}
            onClick={history.forward}
          >
            <Icon name="outline-arrow-right" size="small" />
          </button>
          <div class="flex min-w-0 flex-1 items-center gap-2">
            <span
              data-ui="session-panel-head-title"
              class="min-w-0 truncate px-1 text-[14px] font-[500] leading-5 text-[var(--color-text-main)]"
              dir="auto"
            >
              {props.title}
            </span>
            <Show when={workspace()}>
              {(item) => <WorkspaceBadge workspace={item().workspace} branch={item().branch} />}
            </Show>
          </div>
          <div class="flex shrink-0 items-center gap-2">
            <ReplicaTitlebarActions placement="workspace" />
          </div>
        </div>
        {/* The caption strip belongs to the window buttons, so the answer page's views sit in the panel's own head,
            under the title and above the rule that closes it off. */}
        <div data-slot="session-panel-views" class="flex shrink-0 items-center ps-2 empty:hidden">
          <SessionViewTabs />
        </div>
      </div>
    </Show>
  )
}
