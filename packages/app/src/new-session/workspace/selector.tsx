import { createEffect, createResource, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { Popover } from "@kobalte/core/popover"
import { PopoverCard } from "@vulkara/ui/popover-card"
import { makeEventListener } from "@solid-primitives/event-listener"
import { createResizeObserver } from "@solid-primitives/resize-observer"
import { Icon } from "@vulkara/ui/icon"
import { Keybind } from "@vulkara/ui/keybind"
import { Tooltip } from "@vulkara/ui/tooltip"
import { Typeahead } from "@vulkara/ui/typeahead"
import { useLanguage } from "@/runtime/i18n/language"
import { useCommand } from "@/shell/commands/command"
import type { NewSessionWorkspaceController } from "./controller"
import "@/new-session/card.css"

export function NewSessionBranch(props: { workspace: NewSessionWorkspaceController; onDone: () => void }) {
  const language = useLanguage()

  const command = useCommand()

  const [state, setState] = createStore({ open: false, truncated: false })

  let outside = false

  let trigger: HTMLButtonElement | undefined

  const creating = () => props.workspace.selection.value() === "create"

  // Fetch before opening and retain the result across closes, rather than showing a smaller loading panel.
  // The branches belong to the project root in both modes: choosing one is how a workspace gets created, so the
  // list has to be there before the draft switches.
  const [branches, branchActions] = createResource(
    () => props.workspace.project.root(),
    async (directory) => ({
      directory,
      ...(await props.workspace.branches("").then(
        (items) => ({ items, failed: false }),
        () => ({ items: [], failed: true }),
      )),
    }),
  )

  const initial = () => {
    if (branches.state !== "ready" && branches.state !== "refreshing") return
    const result = branches.latest

    return result?.directory === props.workspace.project.root() ? result : undefined
  }

  const changeOpen = (open: boolean) => {
    setState("open", open)

    // Revalidate on every open; the loaded list stays on screen meanwhile.
    if (open && initial()) branchActions.refetch()
  }

  command.register("new-session-branch", () => [
    {
      id: "session.branch.choose",
      title: language.t("command.session.branch.choose"),
      category: language.t("command.category.workspace"),
      keybind: "mod+alt+b",
      disabled: !props.workspace.bar.branch(),
      onSelect: (source) => {
        changeOpen(source === "palette" || !state.open)

        // Pending opens have no close-autofocus handler.
        if (!state.open && !initial()) props.onDone()
      },
    },
  ])

  createEffect(() => {
    if (!creating()) setState("open", false)
  })

  // Until content mounts, Kobalte has no dismissable layer to cancel a pending open.
  createEffect(() => {
    if (!state.open || initial()) return

    const close = (event: Event) => {
      if (event.target instanceof Node && trigger?.contains(event.target)) return
      setState("open", false)
    }

    makeEventListener(document, "pointerdown", close, { capture: true })
    makeEventListener(document, "focusin", close)
    makeEventListener(window, "blur", close)
    makeEventListener(
      window,
      "keydown",
      (event) => {
        if (event.key === "Escape") setState("open", false)
      },
      { capture: true },
    )
  })

  const label = () =>
    creating()
      ? language.t("session.new.workspace.fromBranch", { branch: props.workspace.bar.branch() ?? "" })
      : props.workspace.bar.branch()

  const observe = (element: HTMLSpanElement) =>
    createResizeObserver(element, () => setState("truncated", element.scrollWidth > element.clientWidth))

  return (
    <Show when={props.workspace.bar.branch()}>
      <Tooltip
        placement="top"
        openDelay={800}
        value={
          <div class="flex flex-col gap-1">
            <span class="flex items-center gap-2">
              {language.t("command.session.branch.choose")}
              <Show when={command.keybindParts("session.branch.choose").length}>
                <Keybind keys={command.keybindParts("session.branch.choose")} variant="neutral" />
              </Show>
            </span>
            <Show when={state.truncated}>{label()}</Show>
          </div>
        }
        disabled={false}
        class="flex min-w-0 max-w-[220px]"
        contentClass="max-w-[calc(100vw-32px)] break-all"
      >
        <Popover open={state.open} onOpenChange={changeOpen} placement="bottom-start" gutter={4}>
          <Popover.Trigger
            ref={trigger}
            aria-busy={branches.loading}
            aria-description={language.t("command.session.branch.choose")}
            class="flex h-7 min-w-0 max-w-[min(220px,40vw)] items-center gap-1.5 rounded-full px-1.5 text-v2-text-text-muted transition-colors hover:bg-v2-overlay-simple-overlay-hover hover:text-v2-text-text-base focus-visible:bg-v2-overlay-simple-overlay-hover focus-visible:text-v2-text-text-base focus-visible:outline-none focus-visible:[box-shadow:inset_0_0_0_1px_var(--v2-border-border-focus)] data-[expanded]:bg-v2-overlay-simple-overlay-pressed data-[expanded]:text-v2-text-text-base"
          >
            <Icon name="branch-out" size="normal" class="shrink-0 text-v2-icon-icon-muted" />
            <span ref={observe} dir="auto" class="min-w-0 truncate">
              {label()}
            </span>
            <Icon name="chevron-down" size="small" class="-ms-0.5 shrink-0 text-v2-icon-icon-muted" />
          </Popover.Trigger>
          <Popover.Portal>
            <Show when={initial()}>
              {(initial) => (
                <PopoverCard
                  data-slot="new-session-branch-card"
                  class="w-[min(260px,calc(100vw_-_32px))] overflow-hidden"
                  onInteractOutside={() => (outside = true)}
                  onCloseAutoFocus={(event) => {
                    // An outside click keeps focus where the user put it.
                    if (event.defaultPrevented || outside) return (outside = false)
                    event.preventDefault()
                    props.onDone()
                  }}
                >
                  <Typeahead
                    initial={initial()}
                    placeholder={language.t("session.new.workspace.branch.search.placeholder")}
                    emptyLabel={language.t("palette.empty")}
                    retryLabel={language.t("common.retry")}
                    source={async (query, signal) => {
                      const directory = props.workspace.project.root()
                      const items = await props.workspace.branches(query, signal)

                      if (!query && directory === props.workspace.project.root())
                        branchActions.mutate({ directory, items, failed: false })

                      return items
                    }}
                    match={(branch, query) => branch.toLowerCase().includes(query.toLowerCase())}
                    delay={100}
                    key={(branch) => branch}
                    selected={props.workspace.bar.branch()}
                    onSelect={(branch) => {
                      // Picking a branch is how a workspace starts: choosing a worktree clears the pending
                      // branch, so the draft moves to "create" first and takes the branch after it.
                      if (!creating()) props.workspace.selection.set("create")
                      props.workspace.selection.branch(branch)
                      setState("open", false)
                    }}
                  >
                    {(branch) => (
                      <span dir="auto" class="min-w-0 truncate">
                        {branch}
                      </span>
                    )}
                  </Typeahead>
                </PopoverCard>
              )}
            </Show>
          </Popover.Portal>
        </Popover>
      </Tooltip>
    </Show>
  )
}
