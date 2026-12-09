import type { Context } from "@vulkara/vix/gui"
import { For, Show, createEffect, createMemo, createResource, createSignal, onCleanup, onMount } from "solid-js"
import type { AppCardField } from "../../src/chat/message.js"
import type { MergeItemRow, MessageRow, ReceiptPerson, ReceiptView } from "./contract.js"
import { text } from "./i18n.js"
import type { MenuTarget } from "./menu.js"
import { Face, avatarOf } from "./avatar.js"
import { CLAMP_AT, clockOf, dayLabel, sizeOf } from "./util.js"

type Row =
  | { kind: "day"; key: string; label: string }
  | { kind: "system"; key: string; body: string }
  | { kind: "divider"; key: string; label: string }
  | { kind: "message"; key: string; message: MessageRow; grouped: boolean; self: boolean }

/** 两行渲染出的内容是否相同；相同就让 `<For>` 继续沿用它上一轮的对象。 */
function sameRow(left: Row, right: Row) {
  if (left.kind !== right.kind) return false
  if (left.kind === "message" && right.kind === "message")
    return left.message === right.message && left.grouped === right.grouped && left.self === right.self
  if (left.kind === "system" && right.kind === "system") return left.body === right.body
  if (left.kind === "day" && right.kind === "day") return left.label === right.label
  if (left.kind === "divider" && right.kind === "divider") return left.label === right.label
  return false
}

/**
 * 消息流。
 *
 * 三条设计约束：
 * - 默认贴底，用户往上翻的时候不抢滚动位置；只有原本就在底部才跟随新消息。
 * - 连续同一个人 5 分钟内的消息并成一组，头像与名字只出现一次。
 * - 进入会话时的第一条未读前面画一道分界，之后 4 秒轮询不会把它重算掉。
 */
export function MessageStream(props: {
  ctx: Context
  messages: readonly MessageRow[]
  /** 单聊对方正在输入；群聊恒为 false。 */
  typing: boolean
  hasMore: boolean
  newMessageId: number
  loadingMore: boolean
  focusId: number | undefined
  onFocusDone: () => void
  onLatest: () => void
  onLoadMore: () => void
  avatars: Record<string, string>
  /** 当前会话 id：取回执名单要用。 */
  sessionId: string
  /** 本人的账号：区分「@我」和「@别人」。 */
  selfAccount: string
  /** 回执版本号：收到新回执就变，弹窗据此重新取名单。 */
  receiptVersion: number
  onReceipts: (input: { sessionId: string; msgId: string; createdAt: number; retry?: boolean }) => Promise<ReceiptView>
  /** 取头像并入共享表；回执名单按需补人。 */
  onAvatars: (paths: readonly string[]) => void
  onMedia: (path: string, msgId: string) => Promise<string>
  onMerge: (input: { path: string; msgId: string }) => Promise<{ items: readonly MergeItemRow[]; error: string }>
  onMergeMedia: (url: string) => Promise<string>
  onOpenFile: (path: string) => void
  onOpenImage: (path: string) => void
  /** 右键消息：复制、看发送者资料。 */
  onMenu: (message: MessageRow, target: MenuTarget) => void
  /** 点发送者头像：资料卡片。 */
  onProfile: (message: MessageRow, element: HTMLElement) => void
  /** 右键发送者头像：资料 / 发消息 / 复制账号。 */
  onPersonMenu: (message: MessageRow, target: MenuTarget) => void
  /** 多选合并转发。 */
  picking: boolean
  picked: ReadonlySet<number>
  onPick: (message: MessageRow) => void
}) {
  let stream: HTMLDivElement | undefined
  const [atBottom, setAtBottom] = createSignal(true)
  /** 打开回执弹窗的那条消息；空表示弹窗关闭。 */
  const [receiptOf, setReceiptOf] = createSignal<MessageRow>()
  // 换了会话，原来那条消息的回执名单就不再属于当前视图，直接关掉弹窗。
  let lastSession = props.sessionId
  createEffect(() => {
    if (props.sessionId === lastSession) return
    lastSession = props.sessionId
    setReceiptOf(undefined)
  })

  const scrollToBottom = () => {
    if (stream === undefined) return
    stream.scrollTop = stream.scrollHeight
    setAtBottom(true)
  }

  const nearBottom = () => {
    if (stream === undefined) return true
    return stream.scrollHeight - stream.scrollTop - stream.clientHeight < 48
  }

  onMount(() => {
    scrollToBottom()
  })

  // 只认「首尾 id + 条数」：轮询每次都推来新对象，按数组身份会一直重滚。
  const signature = createMemo(() => {
    const list = props.messages
    return `${list.length}:${list[0]?.id ?? 0}:${list[list.length - 1]?.id ?? 0}:${props.hasMore}`
  })

  createEffect(() => {
    signature()
    if (atBottom()) scrollToBottom()
  })

  // 「正在输入」是流末尾临时长出来的一行：原本贴着底就跟着滚下去，否则会藏在视口下方看不到。
  createEffect(() => {
    if (props.typing && atBottom()) scrollToBottom()
  })

  createEffect(() => {
    const id = props.focusId
    if (id === undefined) return
    const target = stream?.querySelector<HTMLElement>(`[data-mid="${id}"]`)
    if (target !== null && target !== undefined) {
      target.scrollIntoView({ block: "center" })
      target.dataset.flash = "true"
      window.setTimeout(() => {
        target.dataset.flash = "false"
      }, 1_700)
      setAtBottom(false)
    }
    props.onFocusDone()
  })

  /**
   * 行对象按 key 复用。
   *
   * `<For>` 按引用做 diff；每轮都新建行对象就等于每轮重建整片消息（图片重新解码、展开态丢失、滚动跳一截）。
   * 内容没变的行沿用上一轮的对象，只有真正变化的那一行换新的。
   */
  const rowCache = new Map<string, Row>()
  const cachedRow = (row: Row): Row => {
    const old = rowCache.get(row.key)
    if (old !== undefined && sameRow(old, row)) return old
    rowCache.set(row.key, row)
    return row
  }
  const rows = createMemo(() => {
    const out: Row[] = []
    let lastDay = ""
    let previous: MessageRow | undefined
    for (const message of props.messages) {
      const day = dayLabel(props.ctx, message.createdAt)
      if (day !== lastDay) {
        out.push(cachedRow({ kind: "day", key: `day:${message.createdAt}`, label: day }))
        lastDay = day
        previous = undefined
      }

      if (props.newMessageId > 0 && message.id === props.newMessageId) {
        const count = props.messages.filter((item) => item.id >= props.newMessageId).length
        out.push(
          cachedRow({
            kind: "divider",
            key: `divider:${message.id}`,
            label: text(props.ctx, "hytim.chat.messages.divider", { count }),
          }),
        )
        previous = undefined
      }

      if (message.kind === "recall" || message.kind === "notice") {
        out.push(cachedRow({ kind: "system", key: `sys:${message.id}`, body: systemLine(props.ctx, message) }))
        previous = undefined
        continue
      }

      const grouped =
        previous !== undefined &&
        !message.outgoing &&
        previous.sender === message.sender &&
        message.createdAt - previous.createdAt <= 5 * 60_000
      out.push(
        cachedRow({ kind: "message", key: `msg:${message.id}`, message, grouped, self: message.outgoing }),
      )
      previous = message
    }
    // 翻页、切会话后，离开这一页的行不再需要缓存。
    const keys = new Set(out.map((row) => row.key))
    for (const key of rowCache.keys()) if (!keys.has(key)) rowCache.delete(key)
    return out
  })

  return (
    <>
      <div class="stream-wrap">
        <div
          class="stream"
          ref={stream}
          role="log"
          aria-live="polite"
          aria-label={text(props.ctx, "hytim.chat.side.title")}
          onScroll={() => setAtBottom(nearBottom())}
        >
          <div class="flow">
            <Show when={props.hasMore}>
              <button class="more" type="button" disabled={props.loadingMore} onClick={() => props.onLoadMore()}>
                {props.loadingMore
                  ? text(props.ctx, "hytim.chat.messages.loadingMore")
                  : text(props.ctx, "hytim.chat.messages.loadMore")}
              </button>
            </Show>

            <Show when={props.messages.length === 0}>
              <p class="system">{text(props.ctx, "hytim.chat.messages.empty")}</p>
            </Show>

            <For each={rows()}>
              {(row) => {
                if (row.kind === "day") return <div class="stamp">{row.label}</div>
                if (row.kind === "divider") return <div class="divider">{row.label}</div>
                if (row.kind === "system") return <p class="system">{row.body}</p>
                return (
                  <Message
                    ctx={props.ctx}
                    message={row.message}
                    grouped={row.grouped}
                    self={row.self}
                    selfAccount={props.selfAccount}
                    avatars={props.avatars}
                    onMedia={props.onMedia}
                    onMerge={props.onMerge}
                    onMergeMedia={props.onMergeMedia}
                    onOpenFile={props.onOpenFile}
                    onOpenImage={props.onOpenImage}
                    onMenu={props.onMenu}
                    onProfile={props.onProfile}
                    onPersonMenu={props.onPersonMenu}
                    onReceipt={() => setReceiptOf(row.message)}
                    picking={props.picking}
                    picked={props.picked.has(row.message.id)}
                    onPick={props.onPick}
                  />
                )
              }}
            </For>

            <Show when={props.typing}>
              <p class="typing" role="status" aria-live="polite">
                <span class="typing-dots" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
                {text(props.ctx, "hytim.chat.typing")}
              </p>
            </Show>
          </div>
        </div>

        <Show when={!atBottom()}>
          <button
            class="jump"
            type="button"
            onClick={() => {
              scrollToBottom()
              props.onLatest()
            }}
          >
            {text(props.ctx, "hytim.chat.jump.latest")}
          </button>
        </Show>
      </div>

      <Show when={receiptOf()}>
        {(message) => (
          <ReceiptDialog
            ctx={props.ctx}
            sessionId={props.sessionId}
            message={message()}
            version={props.receiptVersion}
            onFetch={props.onReceipts}
            avatars={props.avatars}
            onAvatars={props.onAvatars}
            onClose={() => setReceiptOf(undefined)}
          />
        )}
      </Show>
    </>
  )
}

/** 一条消息：按类型挑气泡、胶囊、文件卡或合并转发。 */
function Message(props: {
  ctx: Context
  message: MessageRow
  grouped: boolean
  self: boolean
  selfAccount: string
  avatars: Record<string, string>
  onMedia: (path: string, msgId: string) => Promise<string>
  onMerge: (input: { path: string; msgId: string }) => Promise<{ items: readonly MergeItemRow[]; error: string }>
  /** 取合并消息里的图片：主进程按下载地址代取，返回 data URL。 */
  onMergeMedia: (url: string) => Promise<string>
  onOpenFile: (path: string) => void
  onOpenImage: (path: string) => void
  onMenu: (message: MessageRow, target: MenuTarget) => void
  onProfile: (message: MessageRow, element: HTMLElement) => void
  onPersonMenu: (message: MessageRow, target: MenuTarget) => void
  /** 打开这条消息的已读回执弹窗。 */
  onReceipt: () => void
  /** 多选合并转发：选中模式与已选消息。 */
  picking: boolean
  picked: boolean
  onPick: (message: MessageRow) => void
}) {
  const [expanded, setExpanded] = createSignal(false)
  /** 应用卡片字段较多（告警常带十几项）：默认只列前几条，其余展开看。 */
  const [cardOpen, setCardOpen] = createSignal(false)
  const [merge, setMerge] = createSignal<{ items: readonly MergeItemRow[]; error: string } | undefined>()
  const [merging, setMerging] = createSignal(false)
  const [mergeOpen, setMergeOpen] = createSignal(false)

  const body = () => props.message.text.trim()
  const clamped = () => body().length > CLAMP_AT && !expanded()
  const long = () => body().length > CLAMP_AT

  const openMerge = async () => {
    if (merging()) return
    if (merge() === undefined) {
      setMerging(true)
      setMerge(await props.onMerge({ path: props.message.filePath, msgId: props.message.msgId }))
      setMerging(false)
    }
    setMergeOpen(true)
  }

  return (
    <div
      class="msg"
      data-mid={props.message.id}
      data-grouped={props.grouped ? "true" : undefined}
      data-self={props.self ? "true" : undefined}
      data-picking={props.picking ? "true" : undefined}
      data-picked={props.picked ? "true" : undefined}
      tabIndex={0}
      onContextMenu={(event) => props.onMenu(props.message, event)}
      onKeyDown={(event) => {
        if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
          event.preventDefault()
          props.onMenu(props.message, event.currentTarget)
        }
      }}
    >
      <Show when={props.picking}>
        <input
          class="pick"
          type="checkbox"
          checked={props.picked}
          aria-label={props.message.senderNick || props.message.sender}
          onChange={() => props.onPick(props.message)}
        />
      </Show>
      <Show when={!props.self}>
        {/* 头像单独响应点击与右键；键盘用户先聚焦它，再按 Shift+F10。 */}
        <button
          class="msg-face-btn"
          type="button"
          aria-label={props.message.senderNick || props.message.sender}
          onClick={(event) => props.onProfile(props.message, event.currentTarget)}
          onContextMenu={(event) => {
            event.preventDefault()
            event.stopPropagation()
            props.onPersonMenu(props.message, event)
          }}
          onKeyDown={(event) => {
            if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
              event.preventDefault()
              event.stopPropagation()
              props.onPersonMenu(props.message, event.currentTarget)
            }
          }}
        >
          <Face
            class="msg-face"
            // 应用消息的「头像」就是应用自己的图标；没有图标时退回应用名首字。
            name={props.message.app?.name || props.message.senderNick || props.message.sender}
            src={avatarOf(props.avatars, props.message.senderHead)}
          />
        </button>
      </Show>
      <div class="msg-body">
        <Show when={!props.grouped}>
          <div class="msg-meta">
            <span class="msg-name">
              {props.self
                ? text(props.ctx, "hytim.chat.msg.self")
                : props.message.senderNick || props.message.sender}
            </span>
            <span class="msg-time">{clockOf(props.message.createdAt)}</span>
          </div>
        </Show>

        <Show when={props.message.kind === "text"}>
          <div
            class="bubble"
            classList={{ "bubble--block": long(), "bubble--prose": long() }}
          >
            <span class="bubble-text" data-clamped={clamped() ? "true" : undefined}>
              <Rich ctx={props.ctx} body={body()} at={props.message.at} selfAccount={props.selfAccount} />
            </span>
            <Show when={long()}>
              <button class="expand" type="button" onClick={() => setExpanded(!expanded())}>
                {expanded()
                  ? text(props.ctx, "hytim.chat.msg.collapse")
                  : text(props.ctx, "hytim.chat.msg.expandLong", { count: body().length })}
              </button>
            </Show>
          </div>
        </Show>

        <Show when={props.message.kind === "image"}>
          <div class="bubble bubble--block bubble--w">
            <Show when={body().length > 0}>
              <Rich ctx={props.ctx} body={body()} at={props.message.at} selfAccount={props.selfAccount} />
            </Show>
            <div class="shots">
              <Shot
                ctx={props.ctx}
                path={props.message.filePath}
                msgId={props.message.msgId}
                onMedia={props.onMedia}
                onOpen={props.onOpenImage}
              />
            </div>
          </div>
        </Show>

        <Show when={props.message.kind === "file"}>
          <div class="bubble bubble--block bubble--w">
            <Show when={body().length > 0}>
              <Rich ctx={props.ctx} body={body()} at={props.message.at} selfAccount={props.selfAccount} />
            </Show>
            <button
              class="file"
              type="button"
              title={text(props.ctx, "hytim.chat.msg.file.open")}
              onClick={() => props.onOpenFile(props.message.filePath || props.message.fileUrl)}
            >
              <span class="file-mark" aria-hidden="true">
                {fileMark(props.message.fileName)}
              </span>
              <span class="file-text">
                <span class="file-name">{props.message.fileName || body() || text(props.ctx, "hytim.chat.msg.file.open")}</span>
                <span class="file-size">{fileMeta(props.ctx, props.message)}</span>
              </span>
            </button>
          </div>
        </Show>

        <Show when={props.message.app}>
          {(app) => (
            <div class="app-card">
              <div class="app-card-head">
                <Show when={app().icon.length > 0}>
                  <img class="app-card-icon" src={app().icon} alt="" />
                </Show>
                <span class="app-card-name">{app().name || props.message.senderNick}</span>
                <span class="app-card-tag">{text(props.ctx, "hytim.chat.msg.app.tag")}</span>
              </div>
              <Show when={app().title.length > 0}>
                <p class="app-card-title">{app().title}</p>
              </Show>
              <Show when={app().headline.length > 0}>
                <p class="app-card-headline">{app().headline}</p>
              </Show>
              <Show when={app().summary.length > 0}>
                <p class="app-card-summary">{app().summary}</p>
              </Show>
              <Show when={app().fields.length > 0}>
                <dl class="app-card-fields">
                  <For each={cardFields(app().fields, cardOpen())}>
                    {(item) => (
                      <>
                        <Show when={item.group.length > 0}>
                          <div class="app-card-group">{item.group}</div>
                        </Show>
                        <div class="app-card-field">
                          <dt>{item.field.key}</dt>
                          <dd>{item.field.value}</dd>
                        </div>
                      </>
                    )}
                  </For>
                </dl>
                <Show when={app().fields.length > CARD_FIELDS}>
                  <button class="app-card-more" type="button" onClick={() => setCardOpen(!cardOpen())}>
                    {cardOpen()
                      ? text(props.ctx, "hytim.chat.msg.app.less")
                      : text(props.ctx, "hytim.chat.msg.app.more", { count: app().fields.length - CARD_FIELDS })}
                  </button>
                </Show>
              </Show>
              <Show when={app().actions.length > 0}>
                <div class="app-card-actions">
                  <For each={app().actions}>
                    {(action) => (
                      <button
                        class="app-card-action"
                        type="button"
                        disabled={action.url.length === 0}
                        onClick={() => props.onOpenFile(action.url)}
                      >
                        {action.name || text(props.ctx, "hytim.chat.msg.app.open")}
                      </button>
                    )}
                  </For>
                </div>
              </Show>
            </div>
          )}
        </Show>

        <Show when={props.message.kind === "voice" || props.message.kind === "video" || props.message.kind === "call"}>
          <div class="capsule">
            <Show when={props.message.kind === "voice"}>
              <span class="wave" aria-hidden="true">
                <i />
                <i />
                <i />
                <i />
              </span>
            </Show>
            <span>{capsuleLabel(props.ctx, props.message.kind)}</span>
            <Show
              when={props.message.filePath.length > 0}
              fallback={<span class="hint">{text(props.ctx, "hytim.chat.msg.clientOnly")}</span>}
            >
              <button type="button" onClick={() => props.onOpenFile(props.message.filePath)}>
                {text(props.ctx, "hytim.chat.msg.reveal")}
              </button>
            </Show>
          </div>
        </Show>

        <Show when={props.message.kind === "merge"}>
          <button class="merge-card" type="button" onClick={() => void openMerge()}>
            <span class="merge-title">{mergeTitle(props.ctx, props.message)}</span>
            <Show
              when={(props.message.merge?.lines.length ?? 0) > 0}
              fallback={
                <span class="merge-text">
                  {props.message.text || text(props.ctx, "hytim.chat.msg.merge.open")}
                </span>
              }
            >
              <For each={props.message.merge?.lines ?? []}>{(line) => <span class="merge-text">{line}</span>}</For>
            </Show>
          </button>
          <Show when={mergeOpen() && merge() !== undefined}>
            <MergeDialog
              ctx={props.ctx}
              message={props.message}
              result={merge()!}
              onMedia={props.onMergeMedia}
              onOpenFile={props.onOpenFile}
              onClose={() => setMergeOpen(false)}
            />
          </Show>
        </Show>

        <Show when={props.message.kind === "other"}>
          <div class="unknown">
            {text(props.ctx, "hytim.chat.msg.unsupported")}
            <Show when={body().length > 0}>
              <b> · {body()}</b>
            </Show>
          </div>
        </Show>

        {/* 回执：只有自己发出的消息挂一行；它是常驻说明，不是悬浮工具栏。 */}
        <Show when={props.message.receipt}>
          {(receipt) => (
            <button
              class="receipt-line"
              type="button"
              data-kind={receipt().available ? "read" : "unavailable"}
              title={text(props.ctx, "hytim.chat.receipt.open")}
              onClick={() => props.onReceipt()}
            >
              <ReceiptLabel ctx={props.ctx} value={receipt()} />
            </button>
          )}
        </Show>
      </div>
    </div>
  )
}

/** 回执入口的一行文案：群聊报人数，单聊报状态，拿不到就直说拿不到。 */
function ReceiptLabel(props: {
  ctx: Context
  value: { available: boolean; group: boolean; read: number; unread: number }
}) {
  return (
    <Show
      when={props.value.available}
      fallback={<>{text(props.ctx, "hytim.chat.receipt.unavailable")}</>}
    >
      <Show
        when={props.value.group}
        fallback={
          <>{text(props.ctx, props.value.read > 0 ? "hytim.chat.receipt.direct.read" : "hytim.chat.receipt.direct.unread")}</>
        }
      >
        <Show
          when={props.value.read > 0}
          fallback={
            <>
              {text(props.ctx, "hytim.chat.receipt.none")}
              {props.value.unread > 0
                ? ` · ${text(props.ctx, "hytim.chat.receipt.unread", { count: props.value.unread })}`
                : ""}
            </>
          }
        >
          <b>{text(props.ctx, "hytim.chat.receipt.read", { count: props.value.read })}</b>
          {props.value.unread > 0
            ? ` · ${text(props.ctx, "hytim.chat.receipt.unread", { count: props.value.unread })}`
            : ""}
        </Show>
      </Show>
    </Show>
  )
}

/**
 * 已读回执弹窗：未读在上、已读在下，都带头像与名字；已读区带时间。
 *
 * 打开期间收到新回执只合并、不重排：同账号的人沿用上一次的对象，
 * `For` 不会重建已经渲染的行，未读的人挪到已读段时也只会移动这一条。
 */
/** 卡片与弹窗的标题：UserData 给的「XX和YY的消息记录」，没有就说「合并转发」。 */
function mergeTitle(ctx: Context, message: MessageRow) {
  const title = message.merge?.title ?? ""
  return title.length > 0 ? title : text(ctx, "hytim.chat.msg.merge")
}

/** 合并消息弹窗：把 txt 解出的条目逐条列出，图片由主进程按下载地址代取后内联。 */
function MergeDialog(props: {
  ctx: Context
  message: MessageRow
  result: { items: readonly MergeItemRow[]; error: string }
  onMedia: (url: string) => Promise<string>
  onOpenFile: (path: string) => void
  onClose: () => void
}) {
  let dialog: HTMLDivElement | undefined
  /** 打开弹窗的卡片：关闭时把焦点还回去，与回执弹窗同一做法。 */
  let opener: Element | null = null

  onMount(() => {
    opener = document.activeElement
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") props.onClose()
    }
    window.addEventListener("keydown", onKey)
    onCleanup(() => {
      window.removeEventListener("keydown", onKey)
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus()
    })
    dialog?.focus()
  })

  return (
    <div
      class="receipt-veil"
      onClick={(event) => {
        if (event.target === event.currentTarget) props.onClose()
      }}
    >
      <div
        class="receipt merge-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={mergeTitle(props.ctx, props.message)}
        tabIndex={-1}
        ref={dialog}
      >
        <div class="receipt-head">
          <strong>{mergeTitle(props.ctx, props.message)}</strong>
          <span class="sum">{text(props.ctx, "hytim.chat.msg.merge.count", { count: props.result.items.length })}</span>
          <button class="x" type="button" aria-label={text(props.ctx, "hytim.chat.receipt.close")} onClick={props.onClose}>
            ×
          </button>
        </div>
        <Show when={props.result.error.length === 0} fallback={<p class="merge-error">{props.result.error}</p>}>
          <Show
            when={props.result.items.length > 0}
            fallback={<p class="merge-error">{text(props.ctx, "hytim.chat.msg.merge.empty")}</p>}
          >
            <div class="merge-body">
              <For each={props.result.items}>
                {(item) => (
                  <div class="md-item">
                    <div class="md-who">
                      {item.account}
                      <Show when={item.time > 0}>
                        <span class="md-time">{clockOf(item.time)}</span>
                      </Show>
                    </div>
                    <Show
                      when={item.kind === "image"}
                      fallback={
                        <Show
                          when={item.url.length > 0}
                          fallback={<p class="md-text">{item.content || item.title}</p>}
                        >
                          <button class="file md-file" type="button" onClick={() => props.onOpenFile(item.url)}>
                            <span class="file-mark" aria-hidden="true">{fileMark(item.title)}</span>
                            <span class="file-text">
                              <span class="file-name">{item.title || item.content || text(props.ctx, "hytim.chat.msg.file.open")}</span>
                            </span>
                          </button>
                        </Show>
                      }
                    >
                      <MergeShot ctx={props.ctx} url={item.remoteUrl} onMedia={props.onMedia} />
                      <Show when={item.content.length > 0}>
                        <p class="md-text">{item.content}</p>
                      </Show>
                    </Show>
                  </div>
                )}
              </For>
            </div>
          </Show>
        </Show>
      </div>
    </div>
  )
}

/** 合并消息里的一张图：取不到（离线地址失效、未登录）就退回 [图片] 占位，不blocking 其余内容。 */
function MergeShot(props: { ctx: Context; url: string; onMedia: (url: string) => Promise<string> }) {
  const [src, setSrc] = createSignal("")
  createEffect(() => {
    const url = props.url
    if (url.length === 0) return
    void props.onMedia(url).then(setSrc)
  })
  return (
    <Show when={src().length > 0} fallback={<p class="md-text">{text(props.ctx, "hytim.chat.msg.merge.image")}</p>}>
      <img class="md-shot" src={src()} alt="" />
    </Show>
  )
}

function ReceiptDialog(props: {
  ctx: Context
  sessionId: string
  message: MessageRow
  /** 回执版本号：变一次就重新取一次名单。 */
  version: number
  onFetch: (input: { sessionId: string; msgId: string; createdAt: number; retry?: boolean }) => Promise<ReceiptView>
  avatars: Record<string, string>
  onAvatars: (paths: readonly string[]) => void
  onClose: () => void
}) {
  const [data, setData] = createSignal<ReceiptView>()
  const [query, setQuery] = createSignal("")
  const [error, setError] = createSignal("")
  const [retrying, setRetrying] = createSignal(false)
  let dialog: HTMLDivElement | undefined
  /** 打开弹窗的那个回执入口：关闭时把焦点还回去，键盘用户不会掉到页面顶部。 */
  let opener: Element | null = null

  const apply = (next: ReceiptView) => {
    // 名单里的头像与消息流、成员列表同一来源，先请求再渲染。
    props.onAvatars([...next.read, ...next.unread].map((person) => person.head))
    const previous = data()
    if (previous === undefined) {
      setData(next)
      return
    }
    const known = new Map([...previous.read, ...previous.unread].map((person) => [person.account, person]))
    // 同一个人、同一时间才复用旧对象；从「未读」挪到「已读」时必须换成带时间的对象。
    const keep = (list: readonly ReceiptPerson[]) =>
      list.map((person) => {
        const old = known.get(person.account)
        return old !== undefined && old.at === person.at && old.name === person.name ? old : person
      })
    setData({ ...next, read: keep(next.read), unread: keep(next.unread) })
  }

  const fetch = (retry: boolean) => {
    setRetrying(true)
    void props.onFetch({
      sessionId: props.sessionId,
      msgId: props.message.msgId,
      createdAt: props.message.createdAt,
      retry,
    })
      .then((next) => {
        apply(next)
        setError("")
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)))
      .then(() => setRetrying(false))
  }

  createEffect(() => {
    // 只依赖版本号与消息 id：轮询推来的新对象不该让弹窗重新请求。
    void props.version
    void props.message.msgId
    fetch(false)
  })

  onMount(() => {
    opener = document.activeElement
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") props.onClose()
    }
    window.addEventListener("keydown", onKey)
    onCleanup(() => {
      window.removeEventListener("keydown", onKey)
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus()
    })
    dialog?.focus()
  })

  const matches = (person: ReceiptPerson) => {
    const needle = query().trim().toLowerCase()
    if (needle.length === 0) return true
    return person.name.toLowerCase().includes(needle) || person.account.toLowerCase().includes(needle)
  }

  const people = (list: readonly ReceiptPerson[], unread: boolean) => (
    <ul class="people">
      <For each={list}>
        {(person) => (
          <li data-unread={unread ? "true" : undefined}>
            <Face class="pface" name={person.name} src={avatarOf(props.avatars, person.head)} />
            <span class="pname">{person.name}</span>
            <span class="pside">
              {unread ? text(props.ctx, "hytim.chat.receipt.unreadTag") : clockOf(person.at)}
            </span>
          </li>
        )}
      </For>
    </ul>
  )

  return (
    <div
      class="receipt-veil"
      onClick={(event) => {
        if (event.target === event.currentTarget) props.onClose()
      }}
    >
      <div
        class="receipt"
        role="dialog"
        aria-modal="true"
        aria-label={text(props.ctx, "hytim.chat.receipt.title")}
        tabIndex={-1}
        ref={dialog}
      >
        <div class="receipt-head">
          <strong>{text(props.ctx, "hytim.chat.receipt.title")}</strong>
          {/* 汇总只在群聊且可用时出现：单聊内容就一个人，不可用时标题已说明。 */}
          <Show when={data()}>
            {(view) => (
              <Show when={view().available && view().group}>
                <span class="sum">
                  <ReceiptLabel
                    ctx={props.ctx}
                    value={{
                      available: view().available,
                      group: view().group,
                      read: view().read.length,
                      unread: view().unread.length,
                    }}
                  />
                </span>
              </Show>
            )}
          </Show>
          <button class="x" type="button" aria-label={text(props.ctx, "hytim.chat.receipt.close")} onClick={props.onClose}>
            ×
          </button>
        </div>

        <Show
          when={data()}
          fallback={
            <p class="receipt-state">
              {error().length > 0 ? error() : text(props.ctx, "hytim.chat.receipt.loading")}
            </p>
          }
        >
          {(view) => (
            <Show
              when={view().available}
              fallback={
                <div class="receipt-state">
                  <p>{text(props.ctx, "hytim.chat.receipt.unavailable.hint")}</p>
                  <button class="receipt-retry" type="button" disabled={retrying()} onClick={() => fetch(true)}>
                    {retrying() ? text(props.ctx, "hytim.chat.receipt.loading") : text(props.ctx, "hytim.chat.receipt.retry")}
                  </button>
                </div>
              }
            >
              <Show when={view().group && view().read.length + view().unread.length > 6}>
                <input
                  class="receipt-search"
                  type="search"
                  value={query()}
                  placeholder={text(props.ctx, "hytim.chat.receipt.search")}
                  aria-label={text(props.ctx, "hytim.chat.receipt.search")}
                  onInput={(event) => setQuery(event.currentTarget.value)}
                />
              </Show>

              <div class="receipt-body">
                <Show when={view().unread.filter(matches).length > 0}>
                  <Show when={view().group}>
                    <p class="pgroup">{text(props.ctx, "hytim.chat.receipt.section.unread")}</p>
                  </Show>
                  {people(view().unread.filter(matches), true)}
                </Show>
                <Show when={view().read.filter(matches).length > 0}>
                  <Show when={view().group}>
                    <p class="pgroup">{text(props.ctx, "hytim.chat.receipt.section.read")}</p>
                  </Show>
                  {people(view().read.filter(matches), false)}
                </Show>
                <Show when={view().read.filter(matches).length + view().unread.filter(matches).length === 0}>
                  <p class="receipt-state">
                    {query().trim().length > 0
                      ? text(props.ctx, "hytim.chat.receipt.noMatch")
                      : text(props.ctx, "hytim.chat.receipt.empty")}
                  </p>
                </Show>
              </div>

              <p class="receipt-foot">
                {view().group
                  ? text(props.ctx, "hytim.chat.receipt.foot")
                  : text(props.ctx, "hytim.chat.receipt.direct.foot")}
              </p>
            </Show>
          )}
        </Show>
      </div>
    </div>
  )
}

/** 正文里的 @：只认 UserData 里的真实提醒。自己的（含所有人）用底色，别人的用蓝字。 */
function Rich(props: { ctx: Context; body: string; at: readonly { account: string; name: string }[]; selfAccount: string }) {
  const parts = createMemo(() => {
    const refs = props.at.filter((ref) => ref.name.length > 0 || ref.account.length > 0)
    if (refs.length === 0) return [{ body: props.body, kind: "text" as const }]
    const accounts = new Map<string, string>()
    for (const ref of refs) accounts.set(`@${ref.name || ref.account}`, ref.account)
    const pattern = new RegExp(`(${[...accounts.keys()].map(escapeRegExp).join("|")})`, "g")
    return props.body
      .split(pattern)
      .filter((part) => part.length > 0)
      .map((part) => {
        const account = accounts.get(part)
        if (account === undefined) return { body: part, kind: "text" as const }
        const mine = part === "@所有人" || (props.selfAccount.length > 0 && account === props.selfAccount)
        return { body: part, kind: mine ? ("me" as const) : ("other" as const) }
      })
  })

  return (
    <>
      <For each={parts()}>
        {(part) =>
          part.kind === "text" ? (
            <>{part.body}</>
          ) : (
            <span class="at" data-me={part.kind === "me" ? "true" : undefined}>
              {part.body}
            </span>
          )
        }
      </For>
    </>
  )
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/** 图片格子：读本地文件，读不到就退回设计稿里的色块占位。 */
function Shot(props: {
  ctx: Context
  path: string
  /** 本地没有文件时主进程按它向服务端补下载。 */
  msgId: string
  onMedia: (path: string, msgId: string) => Promise<string>
  onOpen: (path: string) => void
}) {
  // 键里带上消息 id：补下载完成后 path 会变，那时应当再读一次。
  const [src] = createResource(() => `${props.msgId}\u0000${props.path}`, () => props.onMedia(props.path, props.msgId))
  /** 读到了地址但解码失败：一样退回色块，不要浏览器默认的破图图标。 */
  const [broken, setBroken] = createSignal(false)
  createEffect(() => {
    src()
    setBroken(false)
  })

  return (
    <button
      class="shot"
      type="button"
      aria-label={text(props.ctx, "hytim.chat.msg.image.open")}
      data-hue="a"
      disabled={props.path.length === 0}
      onClick={() => props.onOpen(props.path)}
    >
      <Show when={src() !== undefined && !broken()} fallback={text(props.ctx, "hytim.chat.msg.image.missing")}>
        <img src={src()} alt="" onError={() => setBroken(true)} />
      </Show>
    </button>
  )
}

/** 应用卡片折叠时最多显示的字段数。 */
const CARD_FIELDS = 4

function cardFields(fields: readonly AppCardField[], open: boolean) {
  const list = open ? fields : fields.slice(0, CARD_FIELDS)
  // 同一个组的标题只印一次；字段按服务端 order_index 排好序，相邻即同组。
  return list.map((field, index) => ({
    field,
    group: field.label.length > 0 && field.label !== (list[index - 1]?.label ?? "") ? field.label : "",
  }))
}


function fileMark(name: string) {
  const extension = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : ""
  if (extension.length === 0) return "件"
  const labels: Readonly<Record<string, string>> = {
    xlsx: "表",
    xls: "表",
    csv: "表",
    doc: "文",
    docx: "文",
    pdf: "PDF",
    ppt: "演",
    pptx: "演",
    zip: "包",
    rar: "包",
    png: "图",
    jpg: "图",
    jpeg: "图",
  }
  return labels[extension] ?? extension.slice(0, 3).toUpperCase()
}

function fileMeta(ctx: Context, message: MessageRow) {
  const size = sizeOf(message.fileSize)
  const sender = message.outgoing ? text(ctx, "hytim.chat.msg.self") : message.senderNick
  return [size, sender, clockOf(message.createdAt)].filter((part) => part.length > 0).join(" · ")
}

function capsuleLabel(ctx: Context, kind: MessageRow["kind"]) {
  if (kind === "voice") return text(ctx, "hytim.chat.msg.voice.short")
  if (kind === "video") return text(ctx, "hytim.chat.msg.video.short")
  return text(ctx, "hytim.chat.msg.call.short")
}

function systemLine(ctx: Context, message: MessageRow) {
  if (message.kind === "notice") return message.text
  const name = message.outgoing ? text(ctx, "hytim.chat.msg.self") : message.senderNick || message.sender
  return text(ctx, "hytim.chat.msg.recallBy", { name })
}
