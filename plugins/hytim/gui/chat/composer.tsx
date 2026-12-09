import type { Context } from "@vulkara/vix/gui"
import { For, Show, createEffect, createMemo, createSignal, onMount } from "solid-js"
import { Face, avatarOf } from "./avatar.js"
import type { DraftRow, MemberRow, PendingFile, SendState } from "./contract.js"
import { text } from "./i18n.js"

/**
 * 输入区。
 *
 * 桥接就绪时就是一个普通的发送框；未就绪时保持同样的布局但整块锁定，并说明原因，
 * 不做「隐藏输入框」这种布局跳变。AI 草稿块在输入框上方，插入只改草稿、不直接发送。
 */
export function Composer(props: {
  ctx: Context
  sessionName: string
  value: string
  send: SendState
  bridge: "ready" | "missing"
  sending: boolean
  members: readonly MemberRow[]
  /** @ 选人的头像：与消息、成员列表共用同一份已解码图片。 */
  avatars: Record<string, string>
  draft: DraftRow | undefined
  basis: number
  notice: string | undefined
  onInput: (value: string) => void
  onSend: (body: string, at: readonly string[]) => void
  /** 挑一个本地文件直接发出：图片按钮走 image（带扩展名过滤），回形针走 file（不过滤）。 */
  onPickMedia: (kind: "image" | "file") => void
  /** 粘贴进来的图片或文件；文字粘贴仍交给浏览器。 */
  onPasteFiles: (files: readonly File[]) => void
  /** 待发送的附件：粘贴进来先挂在这里，随输入框一起发。 */
  attachments: readonly PendingFile[]
  onRemoveAttachment: (id: number) => void
  onUseDraft: (value: string) => void
  onIgnoreDraft: () => void
  onRefresh: () => void
  /** 变化时把焦点放进输入框；卡片里点「发消息」用它。 */
  focus: number
}) {
  let box: HTMLTextAreaElement | undefined
  const [mentionOpen, setMentionOpen] = createSignal(false)
  const [mentionQuery, setMentionQuery] = createSignal("")
  const [active, setActive] = createSignal(0)
  const mentioned = new Map<string, string>()

  const locked = () => !props.send.enabled
  // 只有附件、没有文字也要能发：和微信里先粘一张图再点发送一样。
  const canSend = () =>
    props.send.enabled && !props.sending && (props.value.trim().length > 0 || props.attachments.length > 0)

  const candidates = createMemo(() => {
    const query = mentionQuery().trim().toLowerCase()
    const list = props.members.filter((member) => {
      if (query.length === 0) return true
      return member.name.toLowerCase().includes(query) || member.account.toLowerCase().includes(query)
    })
    return list.slice(0, 8)
  })

  const resize = () => {
    if (box === undefined) return
    box.style.height = "auto"
    box.style.height = `${Math.min(box.scrollHeight, 148)}px`
  }

  onMount(resize)

  // 卡片里点「发消息」后聚焦输入框；拖动分隔线这类操作不会碰它，所以只看变化。
  createEffect(() => {
    if (props.focus === 0) return
    box?.focus()
  })

  /** 输入时盯着光标前那个 @：还在同一个词里就继续过滤，遇到空格就收起。 */
  const syncMention = () => {
    if (box === undefined) return
    const caret = box.selectionStart ?? props.value.length
    const before = props.value.slice(0, caret)
    const at = before.lastIndexOf("@")
    if (at < 0) {
      setMentionOpen(false)
      return
    }
    const word = before.slice(at + 1)
    if (/[\s，。,.！？!?]/.test(word)) {
      setMentionOpen(false)
      return
    }
    setMentionQuery(word)
    setMentionOpen(true)
    setActive(0)
  }

  const insertMention = (member: MemberRow) => {
    if (box === undefined) return
    const caret = box.selectionStart ?? props.value.length
    const before = props.value.slice(0, caret)
    const at = before.lastIndexOf("@")
    const head = at >= 0 ? before.slice(0, at) : before
    const tail = props.value.slice(caret)
    const next = `${head}@${member.name} ${tail}`
    mentioned.set(member.name, member.account)
    props.onInput(next)
    setMentionOpen(false)
    queueMicrotask(() => {
      if (box === undefined) return
      const position = head.length + member.name.length + 2
      box.focus()
      box.setSelectionRange(position, position)
      resize()
    })
  }

  const submit = () => {
    if (!canSend()) return
    const body = props.value
    const at = [...mentioned.entries()]
      .filter(([name]) => body.includes(`@${name}`))
      .map(([, account]) => account)
    mentioned.clear()
    setMentionOpen(false)
    props.onSend(body, at)
  }

  const reason = () => {
    const state = props.send
    if (state.reason === "whitelist-empty") return text(props.ctx, "hytim.chat.composer.disabled.whitelist")
    if (state.reason === "not-allowed") return text(props.ctx, "hytim.chat.composer.disabled.notAllowed")
    if (state.reason === "pending") return text(props.ctx, "hytim.chat.composer.disabled.pending")
    return ""
  }

  return (
    <div class="composer">
      <Show when={props.draft !== undefined}>
        <div class="ai-draft">
          <div class="ai-draft-head">
            {text(props.ctx, "hytim.chat.ai.suggestion")}
            <span>{text(props.ctx, "hytim.chat.ai.basis", { count: props.basis })}</span>
          </div>
          <p class="ai-draft-text">{props.draft?.text}</p>
          <div class="ai-draft-actions">
            <button class="draft-btn" type="button" data-primary="true" onClick={() => props.onUseDraft(props.draft?.text ?? "")}>
              {text(props.ctx, "hytim.chat.ai.insert")}
            </button>
            <button class="draft-btn" type="button" onClick={() => props.onRefresh()}>
              {text(props.ctx, "hytim.chat.ai.drafts.refresh")}
            </button>
            <button class="draft-btn" type="button" onClick={() => props.onIgnoreDraft()}>
              {text(props.ctx, "hytim.chat.ai.ignore")}
            </button>
          </div>
        </div>
      </Show>

      <Show when={props.bridge === "missing"}>
        <div class="send-note">
          <b>{text(props.ctx, "hytim.chat.composer.bridge.missing")}</b>
          {text(props.ctx, "hytim.chat.composer.bridge.hint")}
          <button type="button" onClick={() => props.onRefresh()}>
            {text(props.ctx, "hytim.chat.composer.retry")}
          </button>
          <span class="send-note-extra">{text(props.ctx, "hytim.chat.composer.markNote")}</span>
        </div>
      </Show>

      <Show when={props.bridge === "ready" && reason().length > 0}>
        <div class="send-note">{reason()}</div>
      </Show>

      <Show when={props.notice !== undefined}>
        <div class="send-note">{props.notice}</div>
      </Show>

      <Show when={props.attachments.length > 0}>
        <div class="attachments" role="list" aria-label={text(props.ctx, "hytim.chat.composer.attachments")}>
          <For each={props.attachments}>
            {(file) => (
              <div class="attachment" role="listitem">
                <Show when={file.preview.length > 0} fallback={<span class="attachment-file" aria-hidden="true">{extOf(file.name)}</span>}>
                  <img class="attachment-thumb" src={file.preview} alt="" />
                </Show>
                <span class="attachment-name" title={file.name}>{file.name}</span>
                <span class="attachment-size">{sizeOf(file.size)}</span>
                <button
                  class="attachment-remove"
                  type="button"
                  aria-label={text(props.ctx, "hytim.chat.composer.attach.remove")}
                  onClick={() => props.onRemoveAttachment(file.id)}
                >
                  ×
                </button>
              </div>
            )}
          </For>
        </div>
      </Show>

      <div class="box" data-locked={locked() ? "true" : undefined}>
        <Show when={mentionOpen()}>
          <div class="mention-pop" role="listbox" aria-label={text(props.ctx, "hytim.chat.ai.members")}>
            <Show
              when={candidates().length > 0}
              fallback={<div class="mention-empty">{text(props.ctx, "hytim.chat.composer.mentionEmpty")}</div>}
            >
              <For each={candidates()}>
                {(member, index) => (
                  <button
                    class="mention-item"
                    type="button"
                    role="option"
                    aria-selected={index() === active()}
                    data-active={index() === active() ? "true" : undefined}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => insertMention(member)}
                  >
                    <Face small name={member.name} src={avatarOf(props.avatars, member.headPath)} />
                    {member.name}
                    <small>{member.department || member.account}</small>
                  </button>
                )}
              </For>
            </Show>
          </div>
        </Show>

        <textarea
          ref={box}
          rows={2}
          value={props.value}
          disabled={locked()}
          placeholder={
            props.sessionName.length > 0
              ? text(props.ctx, "hytim.chat.composer.replyPlaceholder", { name: props.sessionName })
              : text(props.ctx, "hytim.chat.composer.placeholder")
          }
          onInput={(event) => {
            props.onInput(event.currentTarget.value)
            syncMention()
            resize()
          }}
          onPaste={(event) => {
            // 剪贴板里只有文字时照常粘贴；带文件就接管，否则 Chromium 会把文件名的文本也插进来。
            const files = Array.from(event.clipboardData?.files ?? [])
            if (files.length === 0) return
            event.preventDefault()
            props.onPasteFiles(files)
          }}
          onKeyDown={(event) => {
            if (mentionOpen() && candidates().length > 0) {
              if (event.key === "ArrowDown") {
                event.preventDefault()
                setActive((active() + 1) % candidates().length)
                return
              }
              if (event.key === "ArrowUp") {
                event.preventDefault()
                setActive((active() - 1 + candidates().length) % candidates().length)
                return
              }
              if (event.key === "Enter" && !event.isComposing) {
                event.preventDefault()
                insertMention(candidates()[active()]!)
                return
              }
              if (event.key === "Escape") {
                event.preventDefault()
                setMentionOpen(false)
                return
              }
            }
            if (event.key !== "Enter" || event.shiftKey || event.isComposing) return
            event.preventDefault()
            submit()
          }}
        />

        <div class="tools">
          <button
            class="tool"
            type="button"
            disabled={locked() || props.sending}
            aria-label={text(props.ctx, "hytim.chat.composer.image")}
            onClick={() => props.onPickMedia("image")}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">
              <rect x="3.5" y="5" width="17" height="14" rx="2.5" />
              <circle cx="9" cy="10" r="1.6" />
              <path d="m5 17 4.5-4 3.5 3 2.5-2 3.5 3" />
            </svg>
          </button>
          <button
            class="tool"
            type="button"
            disabled={locked() || props.sending}
            aria-label={text(props.ctx, "hytim.chat.composer.attach")}
            onClick={() => props.onPickMedia("file")}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">
              <path d="M13.5 6.5 8 12a3.5 3.5 0 0 0 5 5l6-6a2.5 2.5 0 0 0-3.5-3.5l-5.5 5.5" />
            </svg>
          </button>
          <button
            class="tool"
            type="button"
            aria-label={text(props.ctx, "hytim.chat.composer.mention")}
            aria-expanded={mentionOpen() ? "true" : "false"}
            onClick={() => {
              setMentionQuery("")
              setMentionOpen(!mentionOpen())
              setActive(0)
              box?.focus()
            }}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">
              <circle cx="12" cy="12" r="4" />
              <path d="M16 12v1.5a2.5 2.5 0 0 0 5 0V12a9 9 0 1 0-3.6 7.2" />
            </svg>
          </button>
          <span class="tools-hint">{text(props.ctx, "hytim.chat.composer.hint")}</span>
          <button class="send" type="button" disabled={!canSend()} onClick={submit}>
            {props.sending ? text(props.ctx, "hytim.chat.composer.sending") : text(props.ctx, "hytim.chat.composer.send")}
          </button>
        </div>
      </div>
    </div>
  )
}

/** 附件块上的扩展名标：没有扩展名就画一个问号，不猜。 */
function extOf(name: string) {
  const match = /\.([a-z0-9]{1,5})$/i.exec(name)
  return match ? match[1].toUpperCase() : "?"
}

/** 附件大小：按 IM 的习惯用 KB/MB 一位小数，单位不进 i18n。 */
function sizeOf(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
