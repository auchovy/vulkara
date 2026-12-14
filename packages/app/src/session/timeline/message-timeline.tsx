import { createEffect, createMemo, createSignal, on, onCleanup, Show, type Accessor, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import { Predicate } from "effect"
import { abort } from "@vulkara/util/abort"
import { createAnimatedPresence } from "@/runtime/animated-presence"
import type { SessionUserActions } from "@vulkara/session-ui/actions"
import { Button } from "@vulkara/ui/button"
import { Icon } from "@vulkara/ui/icon"
import { IconButton } from "@vulkara/ui/icon-button"
import { Menu } from "@vulkara/ui/menu"
import { InlineInput } from "@vulkara/ui/inline-input"
import { Keybind } from "@vulkara/ui/keybind"
import type { BackgroundTask, MountedSession, SessionScreen } from "@vulkara/vkx/gui"
import { PluginSlot } from "@/runtime/plugin/render"
import { useLanguage } from "@/runtime/i18n/language"
import { useServer } from "@/runtime/server/current"
import { useWorkspaceLocation } from "@/workspaces/location"
import { Timeline } from "@vulkara/session-ui/timeline/projection"
import { preloadMarkdown } from "@vulkara/session-ui/markdown-cache"
import { createTimelineController, type TimelineController, type TimelineSessionSource } from "./controller"
import type { TimelineFollow } from "./follow"
import { AnswerTimeline } from "./answer-timeline"
import { createSelectedEffect } from "./selected-effect"
import { containsDirectory } from "@vulkara/util/path"
import { isWorkspaceDirectory } from "@/workspaces/paths"
import { useCommand } from "@/shell/commands/command"
import { usePluginScoped } from "@/runtime/plugin/commands"
import {
  SessionAncestorTrail,
  SessionHeaderLayout,
  SessionLocation,
  SessionTitleHeader,
} from "../session-identity-header"
import { SessionHeaderSpacer } from "@/session/header/session-header"
import { SessionHeaderGap } from "@/session/header/drag-area"
import { SessionWorkingIndicator } from "@/session/header/session-working-indicator"

type BlockingTask = { type: "shell" | "subagent"; partID: string; id?: string; label?: string }

type SessionBackground = {
  blocking: Accessor<BlockingTask[]>
  tasks: Accessor<readonly BackgroundTask[]>
  move: () => Promise<void>
}

export function BackgroundMoveHint(props: { keybind?: string[]; onMove?: () => void }) {
  const language = useLanguage()
  const command = useCommand()
  const keys = () => props.keybind ?? command.keybindParts("session.background")
  const keybind = () => props.keybind?.join("+") ?? command.keybind("session.background")

  return (
    <Button
      data-component="session-background-hint"
      type="button"
      variant="ghost-faint"
      size="small"
      class="max-w-full"
      aria-label={language.t("session.background.moveInline", { keybind: keybind() })}
      onClick={() => props.onMove?.()}
    >
      <span class="min-w-0 truncate">{language.t("session.background.moveRunning")}</span>
      <Keybind keys={keys()} variant="neutral" />
    </Button>
  )
}

type MessageTimelineProps = {
  hideHeader?: boolean
  /** Hands the header's empty gap to the pane's window drag area. */
  registerHeaderGap?: (gap: HTMLElement) => () => void
  active?: boolean
  session: TimelineSessionSource
  view: MountedSession
  screen: SessionScreen
  background: SessionBackground
  actions?: SessionUserActions
  setScrollRef: (el: HTMLDivElement | undefined) => void
  follow: TimelineFollow
  onUserScroll: (target?: EventTarget | null) => void
  onHistoryScroll: () => void
  centered: boolean
  reserveReviewToggle: boolean
  onContentResize: () => void
  bottomInset?: number
  setVisibleRef?: (el: HTMLDivElement | undefined) => void
  anchor: (id: string) => string
  setRevealMessage?: (fn: (id: string, partID?: string) => void) => void
  setRevealPart?: (fn: (target: string) => boolean) => void
  setScrollToEnd?: (fn: (behavior?: ScrollBehavior) => void) => void
  setPage?: (fn: (direction: 1 | -1) => void) => void
  reveal?: { target: () => string | undefined; done: () => void }
  search?: JSX.Element
}

export function MessageTimeline(props: MessageTimelineProps) {
  const controller = createTimelineController({ session: props.session, active: () => props.active !== false })
  const tail = props.follow.following() ? controller.data.projection.rows().at(-1) : undefined

  if (tail?._tag === "AssistantPart" && tail.group.type === "part") {
    const message = controller.data.projection.messageByID().get(tail.group.ref.messageID)

    if (message?.type === "assistant" && message.time.completed !== undefined) {
      const content = Timeline.resolveContent(message, tail.group.ref.partID)

      // Start the required worker job while the rest of the selected view is constructed.
      if (content?.type === "text" && content.text.trim()) {
        const preload = new AbortController()
        onCleanup(() => abort(preload))
        void preloadMarkdown(content.text, tail.group.ref.partID, preload.signal).catch(() => undefined)
      }
    }
  }

  return (
    <MessageTimelineView {...props} data={controller.data} action={controller.action} pending={controller.pending} />
  )
}

function MessageTimelineView(
  props: MessageTimelineProps & {
    data: TimelineController["data"]
    action: TimelineController["action"]
    pending: TimelineController["pending"]
  },
) {
  const language = useLanguage()
  const command = useCommand()
  const pluginScoped = usePluginScoped()
  const server = useServer()
  const data = server.ctx.data
  const sdk = useWorkspaceLocation()
  const sessionID = props.data.sessionID
  const titleLabel = props.data.titleLabel
  const parentID = props.data.parentID
  const parentTitle = props.data.parentTitle
  const childTitle = props.data.childTitle
  const projection = props.data.projection
  const sessionDirectory = createMemo(() => props.session.data.info()?.location.directory ?? sdk().directory)

  const project = createMemo(() => {
    const session = props.session.data.info()
    const projects = server.ctx.sync.data.project

    return session
      ? server.ctx.projects.forSession(session)
      : projects.find((item) => containsDirectory(item.worktree, sessionDirectory()))
  })

  const workspaceSession = createMemo(() => isWorkspaceDirectory(project(), sessionDirectory()))

  const headerProject = createMemo(() => {
    const session = props.session.data.info()

    if (!session) return

    return server.ctx.projects.forSession(session)
  })

  createSelectedEffect(
    project,
    () => props.active !== false,
    (project) => {
      const directory = project?.worktree

      if (!directory) return
      void data.location.vcs.sync({ directory }).catch(() => undefined)
    },
  )
  const turnPadding = () => "px-4 md:px-6"
  const showHeader = createMemo(() => !props.hideHeader && (props.data.showHeader() || workspaceSession()))


  const [title, setTitle] = createStore({
    draft: "",
    editing: false,
    menuOpen: false,
    pendingRename: false,
  })

  let titleRef: HTMLInputElement | undefined

  createEffect(
    on(
      props.data.sessionKey,
      () =>
        setTitle({
          draft: "",
          editing: false,
          menuOpen: false,
          pendingRename: false,
        }),
      { defer: true },
    ),
  )

  const openTitleEditor = () => {
    if (!sessionID() || parentID()) return
    setTitle({ editing: true, draft: titleLabel() ?? "" })
    requestAnimationFrame(() => {
      if (!titleRef) return
      titleRef.focus()
      titleRef.select()
    })
  }

  const closeTitleEditor = () => {
    if (props.pending.rename()) return
    setTitle("editing", false)
  }

  const saveTitleEditor = async () => {
    if (!title.editing || props.pending.rename()) return

    if (await props.action.rename(title.draft)) setTitle("editing", false)
  }

  command.register(() =>
    props.active === false || props.hideHeader
      ? []
      : [
          {
            id: "session.rename",
            category: language.t("command.category.session"),
            title: language.t("command.session.rename"),
            keybind: "ctrl+r",
            disabled: !sessionID() || !!parentID() || title.editing,
            skip: (event) => pluginScoped(event.target),
            onSelect: openTitleEditor,
          },
          {
            id: "session.delete",
            category: language.t("command.category.session"),
            title: language.t("command.session.delete"),
            disabled: !sessionID() || !!parentID(),
            onSelect: () => {
              const id = sessionID()

              if (id) props.action.showDelete(id)
            },
          },
        ],
  )

  createEffect(() => {
    if (props.active !== false) return
    setTitle({ draft: "", editing: false, menuOpen: false, pendingRename: false })
  })


  const backgroundHintPartID = createMemo(() => {
    const blocking = new Set(props.background.blocking().map((task) => task.partID))

    if (blocking.size === 0) return

    return projection
      .rows()
      .flatMap((row) =>
        Predicate.isTagged(row, "AssistantPart") ? (row.group.type === "part" ? [row.group.ref] : row.group.refs) : [],
      )
      .findLast((ref) => blocking.has(ref.partID))?.partID
  })

  const [backgroundHintRef, setBackgroundHintRef] = createSignal<HTMLDivElement>()

  const backgroundHintPresence = createAnimatedPresence(
    backgroundHintPartID,
    () => backgroundHintRef() ?? null,
    sessionID,
    1000,
  )


  // The bottom lane keeps the background hint in place without competing with the task-level Working header.
  const activity = () => (
    <div
      classList={{
        "min-w-0 w-full max-w-full": true,
        "md:max-w-session md:mx-auto": props.centered,
      }}
    >
      <div
        class={`flex min-h-9 items-start gap-3 pb-1 pt-3 text-[15px] font-medium leading-text-compact ${turnPadding()}`}
      >
        <Show when={backgroundHintPresence.present()}>
          <div
            ref={setBackgroundHintRef}
            data-component="session-background-hint-row"
            class="duration-150 motion-reduce:animate-none"
            classList={{
              "animate-in fade-in": backgroundHintPresence.animate() && backgroundHintPresence.show(),
              "animate-out fade-out fill-mode-forwards":
                backgroundHintPresence.animate() && !backgroundHintPresence.show(),
            }}
          >
            <BackgroundMoveHint onMove={props.background.move} />
          </div>
        </Show>
      </div>
    </div>
  )

  const header = (
        <Show when={!props.hideHeader}>
          <SessionTitleHeader>
            <SessionHeaderLayout
              title={title.editing ? title.draft : childTitle()}
              location={
                <>
                  <SessionLocation
                    project={headerProject()}
                    directory={sessionDirectory()}
                    compact={!!parentID()}
                    trailing={!!(parentID() || childTitle() || title.editing)}
                    context={{
                      get session() {
                        return props.view
                      },
                      get screen() {
                        return props.screen
                      },
                    }}
                  />
                  <Show when={parentID()}>
                    {(id) => (
                      <SessionAncestorTrail
                        sessionID={sessionID() ?? ""}
                        parentID={id()}
                        parentTitle={parentTitle()}
                        trailing={!!(childTitle() || title.editing)}
                      />
                    )}
                  </Show>
                </>
              }
              actions={(fit) => (
                <Show when={sessionID()} keyed>
                  {(_id) => (
                    <>
                      {props.search}
                      <PluginSlot
                        at="session.header"
                        input={{
                          get session() {
                            return props.view
                          },
                          get screen() {
                            return props.screen
                          },
                          get active() {
                            return props.active !== false
                          },
                          get compact() {
                            return fit.compact
                          },
                        }}
                      />
                      <SessionHeaderSpacer visible={props.reserveReviewToggle} />
                    </>
                  )}
                </Show>
              )}
            >
              <Show when={parentID() && childTitle()}>
                {(value) => (
                  <>
                    <SessionWorkingIndicator sessionID={sessionID()} />
                    <h1
                      data-slot="session-title-child"
                      dir="auto"
                      class="max-w-[45%] shrink-0 w-fit truncate rounded-[6px] px-1 py-1.5 text-[13px] font-semibold leading-[18px] tracking-[-0.02em] text-v2-text-text-base"
                    >
                      {value()}
                    </h1>
                  </>
                )}
              </Show>
              <Show when={!parentID() && (childTitle() || title.editing)}>
                <Show
                  when={title.editing}
                  fallback={
                    <h1
                      data-slot="session-title-child"
                      class="truncate text-[13px] font-semibold leading-[18px] tracking-[-0.02em] text-v2-text-text-base w-fit rounded-[6px] px-1 py-1.5 hover:bg-v2-overlay-simple-overlay-hover"
                      classList={{ "max-w-[45%] shrink-0": !!parentID() }}
                      onClick={openTitleEditor}
                    >
                      {childTitle()}
                    </h1>
                  }
                >
                  <InlineInput
                    ref={(el) => {
                      titleRef = el
                    }}
                    data-slot="session-title-child"
                    dir="auto"
                    value={title.draft}
                    disabled={props.pending.rename()}
                    class="block text-[13px] font-semibold leading-[18px] tracking-[-0.02em] text-v2-text-text-base field-sizing-content rounded-[6px] px-1 py-1.5"
                    classList={{ "max-w-[45%] shrink-0": !!parentID() }}
                    style={{
                      "text-align": "start",
                    }}
                    onInput={(event) => setTitle("draft", event.currentTarget.value)}
                    onKeyDown={(event) => {
                      event.stopPropagation()

                      if (event.isComposing || event.keyCode === 229) return

                      if (event.key === "Enter") {
                        event.preventDefault()
                        void saveTitleEditor()

                        return
                      }

                      if (event.key === "Escape") {
                        event.preventDefault()
                        closeTitleEditor()
                      }
                    }}
                    onBlur={() => void saveTitleEditor()}
                  />
                </Show>
              </Show>
              <Show when={!parentID() && sessionID()} keyed>
                {(id) => (
                  <Menu
                    gutter={6}
                    placement="bottom-start"
                    open={title.menuOpen}
                    onOpenChange={(open) => setTitle("menuOpen", open)}
                  >
                    <Menu.Trigger
                      as={IconButton}
                      icon={<Icon name="outline-dots" />}
                      variant="ghost-muted"
                      size="large"
                      class="shrink-0"
                      aria-label={language.t("common.moreOptions")}
                      aria-expanded={title.menuOpen}
                    />
                    <Menu.Portal>
                      <Menu.Content
                        class="session-options-menu w-max"
                        style={{ "min-width": "0" }}
                        onCloseAutoFocus={(event) => {
                          if (!title.pendingRename) return
                          event.preventDefault()
                          setTitle("pendingRename", false)
                          openTitleEditor()
                        }}
                      >
                        <Menu.Item
                          onSelect={() => {
                            setTitle("pendingRename", true)
                            setTitle("menuOpen", false)
                          }}
                        >
                          {language.t("common.rename")}
                        </Menu.Item>
                        <Menu.Item onSelect={() => void props.action.export(id)}>
                          {language.t("common.export")}…
                        </Menu.Item>
                        <Menu.Separator />
                        <Menu.Item onSelect={() => props.action.showDelete(id)}>
                          {language.t("common.delete")}…
                        </Menu.Item>
                      </Menu.Content>
                    </Menu.Portal>
                  </Menu>
                )}
              </Show>
              <Show when={!title.editing}>
                <SessionHeaderGap active={props.active !== false} register={props.registerHeaderGap} />
              </Show>
            </SessionHeaderLayout>
          </SessionTitleHeader>
        </Show>
  )

  return (
    <AnswerTimeline
      header={header}
      showHeader={showHeader()}
      activity={activity()}
      messages={() => props.data.messages()}
      pendingInputIDs={props.data.pendingInputIDs}
      sessionID={sessionID}
      actions={props.actions}
      view={props.data.transcriptView()}
      collapseTiming={props.data.collapseTiming()}
      bottomInset={props.bottomInset ?? 0}
      positionKey={() => props.data.sessionKey()}
      active={() => props.active !== false}
      follow={props.follow}
      setScrollRef={props.setScrollRef}
      setVisibleRef={props.setVisibleRef}
      onUserScroll={props.onUserScroll}
      onHistoryScroll={props.onHistoryScroll}
      onContentResize={props.onContentResize}
      onRestore={() => props.follow.dispatch({ type: "detach" })}
      onRestoreMiss={() => props.follow.dispatch({ type: "follow" })}
      setRevealMessage={props.setRevealMessage}
      setRevealPart={props.setRevealPart}
      setScrollToEnd={props.setScrollToEnd}
      setPage={props.setPage}
    />
  )
}

