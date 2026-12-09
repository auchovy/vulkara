/**
 * chatmsg.db 的一行消息，与客户端的表结构同名，读进来后统一转成 ChatMessage。
 * CreatedTime / LocalTime 都是 epoch 毫秒字符串；分页游标用 Id（自增，稳定）。
 */

export type MessageKind =
  | "text"
  | "voice"
  | "video"
  | "image"
  | "file"
  | "recall"
  | "call"
  | "notice"
  | "merge"
  | "app"
  | "other"

export interface ChatRow {
  readonly Id: number | null
  readonly MsgType: number | null
  readonly MsgId: string | null
  readonly Msg: string | null
  readonly Sender: string | null
  readonly SenderNick: string | null
  readonly Receiver: string | null
  readonly CreatedTime: string | null
  readonly LocalTime: string | null
  readonly SessionId: string | null
  readonly SessionType: number | null
  readonly UserData: string | null
  readonly FileName: string | null
  readonly FileUrl: string | null
  readonly FileFullPath: string | null
  readonly FileSize: string | null
  readonly GroupId: string | null
  readonly isAt: number | null
  readonly ReadStatus: number | null
}

export interface AtRef {
  readonly account: string
  readonly name: string
}

export interface ChatMessage {
  readonly id: number
  readonly msgId: string
  readonly msgType: number
  readonly kind: MessageKind
  readonly text: string
  readonly sender: string
  readonly senderNick: string
  readonly receiver: string
  readonly sessionId: string
  readonly sessionType: number
  readonly createdAt: number
  readonly time: string
  readonly isAt: boolean
  readonly at: readonly AtRef[]
  readonly fileName: string
  readonly fileUrl: string
  readonly fileFullPath: string
  readonly groupId: string
}

/**
 * 输入状态同步，不是消息。
 *
 * 对方开始/停止输入时，客户端会在 chatmsg 里插一条 `MsgType = 12`：`Msg` 为 `1`（正在输入）
 * 或 `0`（停止输入），`UserData` 是 `{"deviceType":…,"netType":…}`。它没有正文，
 * 只用于驱动「对方正在输入」提示，所有读取层都要把它排除，否则会话预览和消息流里会出现
 * `0`、`1` 这样的孤立数字。`sc/chat/store.ts` 与 `gui/chat/db.ts` 的 SQL 都按这个值过滤。
 */
export const PRESENCE_MSGTYPE = 12

/** 客户端 MsgType 的含义；未列出的按 other 处理，不丢消息。 */
export const KIND_BY_TYPE: Readonly<Record<number, MessageKind>> = {
  1: "text",
  2: "voice",
  3: "video",
  4: "image",
  6: "file",
  7: "file",
  11: "text",
  12: "notice",
  17: "app",
  25: "recall",
  26: "notice",
  60: "notice",
  101: "call",
  150: "app",
  245: "merge",
  246: "notice",
}

/** 应用消息卡片：`UserData` 里的 `icon` / `agentName` / `title` / `fields` / `actions`。 */
export interface AppCardField {
  /** 组的标题，例如 TEXTAREA 组的「内容」；没有组标题时为空。 */
  readonly label: string
  readonly key: string
  readonly value: string
}

export interface AppCardAction {
  readonly name: string
  readonly url: string
}

export interface AppCard {
  readonly icon: string
  readonly name: string
  readonly title: string
  /** 邮件通知的主标题（`main_title.title`）；普通服务卡为空。 */
  readonly headline: string
  /** 主标题下的描述（`main_title.desc`）。 */
  readonly summary: string
  readonly fields: readonly AppCardField[]
  readonly actions: readonly AppCardAction[]
}


export function kindOf(msgType: number | null | undefined): MessageKind {
  if (typeof msgType !== "number") return "other"
  return KIND_BY_TYPE[msgType] ?? "other"
}

/**
 * UserData 里的 @ 列表：`{"at":[{"account":"cs20254801","name":"刘程"}]}`。
 * @所有人 的 account 是会话 id（g…），照原样保留；字段缺失或 JSON 坏掉都返回空列表，不抛错。
 */
/**
 * 应用消息的卡片内容。
 *
 * 两种格式都要认：
 * - 服务卡（观测服务）：`fields` 是二次编码的 JSON，`TEXTAREA` 的 `value` 又是一组
 *   `{key, value}`；按钮在 `actions`，按 `order_index` 排序。
 * - 邮件通知（`card_type: "email_notice"`）：正文在 `main_title`（JSON），按钮在
 *   `card_action`（`pc_url` 优先）+ `sub_title` 的按钮名。
 *
 * 解析失败就只留能读到的标题，卡片退化成一则普通通知，不能让整条消息消失。
 */
export function parseAppCard(userData: string | null | undefined, fallbackTitle = ""): AppCard {
  const parsed = parseJson(userData)
  if (!isRecord(parsed)) {
    return { icon: "", name: "", title: fallbackTitle, headline: "", summary: "", fields: [], actions: [] }
  }
  const fields = typeof parsed.fields === "string" ? parseJson(parsed.fields) : parsed.fields
  const main = parseLoose(parsed.main_title)
  const sub = parseLoose(parsed.sub_title)
  const action = parseLoose(parsed.card_action)
  const title = typeof parsed.title === "string" && parsed.title.trim().length > 0 ? parsed.title.trim() : fallbackTitle
  return {
    icon: typeof parsed.icon === "string" ? parsed.icon.trim() : "",
    name: typeof parsed.agentName === "string" ? parsed.agentName.trim() : "",
    title,
    headline: field(main, "title"),
    summary: field(main, "desc"),
    fields: appFields(fields),
    actions: appActions(parsed.actions, { action, sub }),
  }
}

function field(value: unknown, key: string): string {
  if (!isRecord(value)) return ""
  const cell = value[key]
  return typeof cell === "string" ? cell.trim() : ""
}

function parseLoose(value: unknown): unknown {
  if (typeof value === "string") return parseJson(value)
  return value
}

function appActions(raw: unknown, email: { action: unknown; sub: unknown }): readonly AppCardAction[] {
  const list: AppCardAction[] = []
  const source = typeof raw === "string" ? parseJson(raw) : raw
  if (Array.isArray(source)) {
    const sorted = [...source].filter(isRecord).sort((left, right) => order(left) - order(right))
    for (const item of sorted) {
      const name = typeof item.name === "string" ? item.name.trim() : ""
      const url = text(item.url_pc) || text(item.url_mobile) || text(item.url)
      if (name.length === 0 && url.length === 0) continue
      list.push({ name, url })
    }
  }
  if (list.length > 0) return list
  // 邮件通知把按钮拆成了两段：sub_title 给名字，card_action 给地址。
  const url = text(email.action, "pc_url") || text(email.action, "app_url")
  const name = text(email.sub, "title") || "查看详情"
  return url.length === 0 ? [] : [{ name, url }]
}

function order(item: Record<string, unknown>) {
  const value = item.order_index
  return typeof value === "number" ? value : 0
}

function text(value: unknown, key?: string) {
  const source = key === undefined ? value : isRecord(value) ? value[key] : undefined
  return typeof source === "string" ? source.trim() : ""
}

function appFields(value: unknown): readonly AppCardField[] {
  if (!Array.isArray(value)) return []
  return [...value]
    .filter(isRecord)
    .sort((left, right) => order(left) - order(right))
    .flatMap((group) => {
      const label = typeof group.label === "string" ? group.label.trim() : ""
      const items = Array.isArray(group.value) ? group.value : []
      if (items.length > 0) {
        return items.flatMap((item) => {
          if (!isRecord(item)) return []
          const key = typeof item.key === "string" ? item.key.trim() : ""
          const body = typeof item.value === "string" ? item.value.trim() : ""
          if (key.length === 0 || body.length === 0) return []
          return [{ label, key, value: body }]
        })
      }
      // 普通 TEXT / IMAGE 字段：一个组就是一行。
      const body = typeof group.value === "string" ? group.value.trim() : ""
      const key = typeof group.key === "string" ? group.key.trim() : ""
      if (body.length === 0) return []
      return [{ label, key: label || key, value: body }]
    })
}

export function parseAt(userData: string | null | undefined): AtRef[] {
  const parsed = parseJson(userData)
  if (!isRecord(parsed) || !Array.isArray(parsed.at)) return []
  return parsed.at.flatMap((item) => {
    if (!isRecord(item)) return []
    const account = typeof item.account === "string" ? item.account.trim() : ""
    const name = typeof item.name === "string" ? item.name.trim() : ""
    if (account.length === 0 && name.length === 0) return []
    return [{ account, name }]
  })
}

/** 是否 @ 了所有人：account 与会话 id 相同，或名字就是「所有人」。 */
export function mentionsAll(at: readonly AtRef[], sessionId: string) {
  return at.some((item) => item.account === sessionId || item.name === "所有人" || item.name === "@所有人")
}

/** 客户端给媒体消息写的正文占位，没有信息量。 */
function placeholderText(value: string | null | undefined) {
  const text = (value ?? "").trim()
  return (
    text === "发来一个文件" ||
    text === "发来一张图片" ||
    text === "发来一个图片" ||
    text === "发来一段语音" ||
    text === "发来一段视频"
  )
}

export function toMessage(row: ChatRow): ChatMessage {
  const createdAt = epoch(row.CreatedTime)
  const kind = kindOf(row.MsgType)
  // 客户端给媒体消息写的占位正文（「发来一个文件」）只说明类型，下面已经有文件卡，正文不再重复。
  const text = placeholderText(row.Msg) ? "" : (row.Msg ?? "")
  return {
    id: row.Id ?? 0,
    msgId: row.MsgId ?? "",
    msgType: row.MsgType ?? 0,
    kind,
    text,
    sender: row.Sender ?? "",
    senderNick: row.SenderNick ?? (row.Sender ?? ""),
    receiver: row.Receiver ?? "",
    sessionId: row.SessionId ?? "",
    sessionType: row.SessionType ?? 0,
    createdAt,
    time: createdAt > 0 ? new Date(createdAt).toISOString() : "",
    isAt: row.isAt === 1,
    at: parseAt(row.UserData),
    fileName: row.FileName ?? "",
    fileUrl: row.FileUrl ?? "",
    fileFullPath: row.FileFullPath ?? "",
    groupId: row.GroupId ?? "",
  }
}

/** 列表里的一行摘要：非文本消息用标签，文本截断到一行。 */
export function preview(message: ChatMessage, limit = 60) {
  const body = message.text.replace(/\s+/g, " ").trim()
  if (body.length > 0) return body.length > limit ? `${body.slice(0, limit)}…` : body
  const label: Readonly<Record<MessageKind, string>> = {
    text: "",
    voice: "[语音]",
    video: "[视频]",
    image: "[图片]",
    file: `[文件]${message.fileName}`,
    recall: "[撤回了一条消息]",
    call: "[通话]",
    notice: "[系统通知]",
    merge: `[合并转发]${message.fileName}`,
    app: message.text || "[应用消息]",
    other: "[消息]",
  }
  return label[message.kind]
}

export function isOutgoing(message: ChatMessage, selfAccount: string) {
  return selfAccount.length > 0 && message.sender === selfAccount
}

function epoch(value: string | null | undefined) {
  const parsed = Number.parseInt(value ?? "", 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

function parseJson(value: string | null | undefined): unknown {
  if (typeof value !== "string" || value.trim().length === 0) return undefined
  try {
    return JSON.parse(value)
  } catch {
    return undefined
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
