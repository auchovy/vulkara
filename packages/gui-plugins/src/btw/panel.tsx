import { createMemo, For, Match, Show, Switch } from "solid-js"
import { createStore } from "solid-js/store"
import { Button } from "@vulkara/ui/button"
import { useI18n } from "@vulkara/ui/context/i18n"
import { Icon } from "@vulkara/ui/icon"
import { IconButton } from "@vulkara/ui/icon-button"
import { TextShimmer } from "@vulkara/ui/text-shimmer"
import { Tooltip } from "@vulkara/ui/tooltip"
import { showToast } from "@vulkara/ui/toast"
import { Markdown } from "@vulkara/session-ui/markdown"
import { usePlugin, type MountedSession } from "@vulkara/vkx/gui"
import type { BtwModel } from "./model"

function UserTurn(props: { question: string; meta: string; stamp: string; copied: boolean; onCopy: () => void }) {
  const i18n = useI18n()

  return (
    <div data-component="user-message" class="mb-3">
      <div data-slot="user-message-body">
        <div data-slot="user-message-text" dir="auto">
          {props.question}
        </div>
      </div>
      <Show when={props.question}>
        <div data-slot="user-message-copy-wrapper">
          <span data-slot="user-message-meta-wrap">
            <Show when={props.meta}>
              <span data-slot="user-message-meta" class="text-12-regular text-text-weak cursor-default">
                {props.meta}
              </span>
            </Show>
            <Show when={props.meta && props.stamp}>
              <span data-slot="user-message-meta-sep" class="text-12-regular text-text-weak cursor-default">
                {"\u00A0\u00B7\u00A0"}
              </span>
            </Show>
            <Show when={props.stamp}>
              <span data-slot="user-message-meta-tail" class="text-12-regular text-text-weak cursor-default">
                {props.stamp}
              </span>
            </Show>
          </span>
          <Tooltip
            appearance="compact"
            value={props.copied ? i18n.t("ui.message.copied") : i18n.t("ui.message.copyMessage")}
            placement="top"
            gutter={4}
          >
            <IconButton
              size="normal"
              variant="ghost-muted"
              icon={<Icon name={props.copied ? "check" : "outline-copy"} size="small" />}
              aria-label={props.copied ? i18n.t("ui.message.copied") : i18n.t("ui.message.copyMessage")}
              onMouseDown={(event) => event.preventDefault()}
              onClick={props.onCopy}
            />
          </Tooltip>
        </div>
      </Show>
    </div>
  )
}

export default function SessionBtwPanel(props: { btw: BtwModel; session: MountedSession; id: string }) {
  const ctx = usePlugin()
  const i18n = useI18n()
  const system = ctx.system
  const chat = () => props.btw.entry(props.session, props.id)
  const turns = () => chat()?.turns ?? []
  const [copied, setCopied] = createStore<{ turns: Record<string, boolean> }>({ turns: {} })
  const [draft, setDraft] = createStore<{ value: string }>({ value: "" })
  const timefmt = createMemo(() => new Intl.DateTimeFormat(i18n.locale(), { timeStyle: "short" }))
  const numfmt = createMemo(() => new Intl.NumberFormat(i18n.locale()))

  const agentLabel = (agent: string | undefined) => (agent ? agent[0]?.toUpperCase() + agent.slice(1) : "")

  const modelLabel = (model: { providerID: string; id: string; variant?: string } | undefined) => {
    if (!model) return ""
    const ref = props.session.directory ? { directory: props.session.directory } : undefined
    const models = props.session.server.data.location.model.list(ref)

    const found = models?.findLast(
      (item) => item.providerID === model.providerID && item.id === model.id && item.status !== "deprecated",
    )

    const name = found?.name ?? model.id

    if (!model.variant || model.variant === "default") return name

    return i18n.t("ui.message.modelVariant", {
      model: name,
      variant: model.variant[0]?.toUpperCase() + model.variant.slice(1),
    })
  }

  const durationLabel = (ms: number | undefined) => {
    if (ms === undefined || !(ms >= 0)) return ""
    const total = Math.round(ms / 1000)

    if (total < 60) return i18n.t("ui.message.duration.seconds", { count: numfmt().format(total) })

    return i18n.t("ui.message.duration.minutesSeconds", {
      minutes: numfmt().format(Math.floor(total / 60)),
      seconds: numfmt().format(total % 60),
    })
  }

  const copy = (turnID: string, value: string | undefined) => {
    if (!value) return
    void system.copy(value).then(
      () => setCopied("turns", turnID, true),
      () => showToast({ title: ctx.t("common.requestFailed") }),
    )
  }

  let input: HTMLTextAreaElement | undefined

  // The textarea grows with its content up to five lines, then scrolls inside.
  const resizeInput = () => {
    if (!input) return
    const style = getComputedStyle(input)
    const line = parseFloat(style.lineHeight) || 20
    const border = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth)
    const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)
    const max = line * 5 + padding + border

    input.style.height = "auto"
    input.style.height = `${Math.min(input.scrollHeight + border, max)}px`
    input.style.overflowY = input.scrollHeight + border > max ? "auto" : "hidden"
  }

  const send = () => {
    const value = draft.value.trim()

    if (!value || props.btw.pending(props.id)) return
    props.btw.follow(props.session, props.id, value)
    setDraft("value", "")
    resizeInput()
  }

  return (
    <div class="flex h-full min-h-0 flex-col bg-v2-background-bg-base" data-slot="session-btw-panel">
      <div class="min-h-0 flex-1 overflow-y-auto" data-scrollable>
        <div class="min-w-0 w-full max-w-full px-4 pt-6 pb-8 md:max-w-session md:mx-auto md:px-6">
          <For each={turns()}>
            {(turn) => {
              const meta = () =>
                [agentLabel(turn.agent), modelLabel(turn.model)].filter(Boolean).join("\u00A0\u00B7\u00A0")

              const answerMeta = () =>
                [agentLabel(turn.agent), modelLabel(turn.model), durationLabel(turn.duration)]
                  .filter(Boolean)
                  .join(" \u00B7 ")

              const stamp = () => (turn.created !== undefined ? timefmt().format(turn.created) : "")

              return (
                <div data-turn-id={turn.id}>
                  <UserTurn
                    question={turn.question}
                    meta={meta()}
                    stamp={stamp()}
                    copied={!!copied.turns[turn.id]}
                    onCopy={() => copy(turn.id, turn.question)}
                  />
                  <Switch>
                    <Match when={props.btw.pending(props.id) && turn.answer === undefined}>
                      <div
                        data-component="session-working"
                        role="status"
                        class="flex h-9 items-center pt-3 text-[15px] font-medium leading-text-compact"
                      >
                        <TextShimmer text={ctx.t("session.timeline.working")} active />
                      </div>
                    </Match>
                    <Match when={props.btw.error(props.session, props.id, turn.id)}>
                      <div class="flex flex-col items-start gap-3 pt-4">
                        <div class="text-13-regular text-text-weak">{ctx.t("error")}</div>
                        <Button
                          size="small"
                          variant="outline"
                          onClick={() => props.btw.retry(props.session, props.id, turn.id)}
                        >
                          {ctx.t("retry")}
                        </Button>
                      </div>
                    </Match>
                    <Match when={props.btw.answer(props.session, props.id, turn.id)}>
                      {(text) => (
                        <div data-component="text-part">
                          <div data-slot="text-part-body">
                            <Markdown text={text()} class="text-14-regular" />
                          </div>
                          <div data-slot="text-part-copy-wrapper">
                            <Tooltip
                              appearance="compact"
                              value={copied.turns[turn.id] ? ctx.t("common.copied") : ctx.t("copy")}
                              placement="top"
                              gutter={4}
                            >
                              <IconButton
                                size="normal"
                                variant="ghost-muted"
                                icon={<Icon name={copied.turns[turn.id] ? "check" : "outline-copy"} size="small" />}
                                aria-label={copied.turns[turn.id] ? ctx.t("common.copied") : ctx.t("copy")}
                                onMouseDown={(event) => event.preventDefault()}
                                onClick={() => copy(turn.id, text())}
                              />
                            </Tooltip>
                            <Show when={answerMeta()}>
                              <span data-slot="text-part-meta" class="text-12-regular text-text-weak cursor-default">
                                {answerMeta()}
                              </span>
                            </Show>
                          </div>
                        </div>
                      )}
                    </Match>
                  </Switch>
                </div>
              )
            }}
          </For>
        </div>
      </div>

      <div class="relative mx-auto mb-3 w-full max-w-session shrink-0 px-4 md:px-6">
        <textarea
          ref={input}
          data-slot="session-btw-input"
          rows={1}
          placeholder={ctx.t("input.placeholder")}
          class="block w-full resize-none overflow-hidden rounded-xl border border-border-default bg-v2-background-bg-layer-01 py-2 pr-10 pl-3.5 text-13-regular leading-compact outline-none placeholder:text-text-faint focus:border-border-focus"
          value={draft.value}
          onInput={(event) => {
            setDraft("value", event.currentTarget.value)
            resizeInput()
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
              event.preventDefault()
              send()
            }
          }}
        />
        <IconButton
          class="absolute top-1/2 right-5 -translate-y-1/2 md:right-7"
          size="normal"
          variant="ghost-muted"
          icon={
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M13 4v4.5H4M7 5.5 4 8.5 7 11.5"
                stroke="currentColor"
                stroke-width="1.25"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          }
          aria-label={ctx.t("input.send")}
          disabled={!draft.value.trim() || props.btw.pending(props.id)}
          onClick={send}
        />
      </div>
    </div>
  )
}
