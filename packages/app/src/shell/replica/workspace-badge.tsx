import { Show } from "solid-js"
import { Icon } from "@vulkara/ui/icon"

/**
 * The workspace a conversation runs in, named beside its title: the workspace first, then the branch checked out
 * there. Windows heads its answer panel with it; macOS keeps it in the window bar, after the title.
 */
export function WorkspaceBadge(props: { workspace: string; branch?: string }) {
  return (
    <span class="replica-workspace-badge" title={props.workspace}>
      <Icon name="monitor" class="replica-workspace-badge-icon" aria-hidden="true" />
      <span class="replica-workspace-badge-label">{props.workspace}</span>
      <Show when={props.branch}>
        {(branch) => (
          <>
            <span class="replica-workspace-badge-divider" aria-hidden="true" />
            <Icon name="branch" class="replica-workspace-badge-icon" aria-hidden="true" />
            <span class="replica-workspace-badge-label">{branch()}</span>
          </>
        )}
      </Show>
    </span>
  )
}
