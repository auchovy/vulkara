import { For, Show, createMemo } from "solid-js"
import { createStore } from "solid-js/store"
import { Button } from "@vulkara/ui/button"
import { Checkbox } from "@vulkara/ui/checkbox"
import { useDialog } from "@vulkara/ui/context/dialog"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitleGroup } from "@vulkara/ui/dialog"
import { MenuScroll } from "@vulkara/ui/menu-scroll"
import { displayName } from "@vulkara/ui/project-avatar"
import { useLanguage } from "@/runtime/i18n/language"
import { sessionLabel } from "@/session/title"
import type { InboxEntry } from "@/shell/titlebar/inbox-model"
import { StatusMark } from "./session-status-mark"
import "./bulk-session-dialog.css"

/** One project folder in the picker: the sessions that sit under it, keyed the way the sidebar groups them. */
type BulkSessionGroup = {
  key: string
  name: string
  entries: InboxEntry[]
}

/**
 * The bulk picker shared by archiving and deleting: every session the caller offers, grouped by project, with a
 * checkbox per row and a per-project toggle that reads as indeterminate when a folder is half picked. The caller
 * owns the candidates and what confirming does, so the sidebar's one-row path stays the only way a session moves.
 */
export function BulkSessionDialog(props: {
  entries: InboxEntry[]
  title: string
  description: string
  empty: string
  confirm: (count: number) => string
  tone?: "danger"
  onConfirm: (selected: InboxEntry[]) => void
}) {
  const dialog = useDialog()

  const language = useLanguage()

  // The caller hands in a snapshot, so the picker's data is computed once at open: an activity tick or a live
  // archive never re-sorts the list or rebuilds the rows under the pointer.
  const candidates = props.entries

  const groups: BulkSessionGroup[] = []
  const byKey = new Map<string, BulkSessionGroup>()

  for (const entry of candidates) {
    const project = entry.ctx.projects.forSession(entry.session)
    const directory = project?.worktree ?? entry.session.location.directory
    const key = `${entry.server}\0${project?.id ?? directory}`
    const existing = byKey.get(key)

    if (existing) {
      existing.entries.push(entry)

      continue
    }

    const name = project
      ? displayName(project)
      : directory.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || key

    const group = { key, name, entries: [entry] }

    byKey.set(key, group)
    groups.push(group)
  }

  const [picked, setPicked] = createStore<Record<string, boolean>>({})

  const setMany = (list: InboxEntry[], value: boolean) => list.forEach((entry) => setPicked(entry.key, value))

  const selected = createMemo(() => candidates.filter((entry) => picked[entry.key]))

  // One read of a folder's ticks drives its header checkbox.
  const tickState = (list: InboxEntry[]) => {
    const on = list.filter((entry) => picked[entry.key]).length

    return { checked: list.length > 0 && on === list.length, indeterminate: on > 0 && on < list.length }
  }

  const confirm = () => {
    const chosen = selected()

    if (chosen.length === 0) return
    dialog.close()
    props.onConfirm(chosen)
  }

  return (
    <Dialog fit>
      <DialogHeader hideClose>
        <DialogTitleGroup title={props.title} description={props.description} />
      </DialogHeader>
      <DialogBody flush>
        <Show when={candidates.length > 0} fallback={<p class="bulk-session-empty">{props.empty}</p>}>
          <MenuScroll class="bulk-session-list">
            <For each={groups}>
              {(group) => (
                <div class="bulk-session-group">
                  <Checkbox
                    appearance="compact"
                    class="bulk-session-row bulk-session-group-head"
                    checked={tickState(group.entries).checked}
                    indeterminate={tickState(group.entries).indeterminate}
                    onChange={(value) => setMany(group.entries, value)}
                  >
                    <span class="bulk-session-name">{group.name}</span>
                    <span class="bulk-session-count">{group.entries.length}</span>
                  </Checkbox>
                  <div class="bulk-session-sessions">
                    <For each={group.entries}>
                      {(entry) => (
                        <Checkbox
                          appearance="compact"
                          class="bulk-session-row"
                          checked={picked[entry.key] === true}
                          onChange={(value) => setPicked(entry.key, value)}
                        >
                          <span class="bulk-session-name">{sessionLabel(entry.session)}</span>
                          <StatusMark status={entry.status} />
                        </Checkbox>
                      )}
                    </For>
                  </div>
                </div>
              )}
            </For>
          </MenuScroll>
        </Show>
      </DialogBody>
      <DialogFooter>
        <Button variant="neutral" autofocus onClick={() => dialog.close()}>
          {language.t("common.cancel")}
        </Button>
        <Button variant={props.tone} disabled={selected().length === 0} onClick={confirm}>
          {props.confirm(selected().length)}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}
