import type { IpcImpl, IpcProvider, MainContext } from "@vulkara/vix/gui/main"
import { Schema } from "effect"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, join } from "node:path"
import { decodeMergeText } from "../../src/chat/merge.js"
import type { MergeItem } from "../../src/chat/merge.js"
import { parseReceipt } from "../../src/chat/receipts.js"
import { bridgeExecutable } from "../../src/bridge/native.js"
import { EVENTS } from "../../src/bridge/protocol.js"
import type { BridgeMember } from "../../src/bridge/protocol.js"
import { clearSavedCredentials, readSavedCredentialsSync, saveSavedCredentials } from "../../src/credentials.js"
import * as Bridge from "./bridge.js"
import * as Data from "../shared/data.js"
import { ChatIpc } from "./contract.js"
import type {
  AvatarEntry,
  ChatState,
  DraftRow,
  MergeItemRow,
  MessageRow,
  ReceiptPerson,
  SearchHit,
  SendState,
  SessionRow,
} from "./contract.js"
import * as Db from "./db.js"
import { createReceiptLedger } from "./receipts.js"

/**
 * 聊天主界面的主进程入口。
 *
 * 窗口不读盘：会话、消息、草稿、通讯录与白名单都在这里算好，作为一个 state 推给每个窗口；
 * 轮询由窗口驱动（可见时每 4 秒 `refresh` 一次），主进程只负责读与合并。
 */

const MIME: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  svg: "image/svg+xml",
}

const MAX_MEDIA_BYTES = 24 * 1024 * 1024
/** 头像很小；超过这个大小的一定不是头像，直接放弃。 */
const MAX_AVATAR_BYTES = 2 * 1024 * 1024
/**
 * 头像与附件服务前面的网关会拦截没有 UA 的请求（返回 200 + 「您的访问存在异常」的 HTML）。
 * 带上浏览器 UA，下载到的才是图片本身。
 */
const DOWNLOAD_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
/** 远端头像在内存里保留 6 小时；磁盘缓存长期有效，跨重启不重复下载。 */
const AVATAR_TTL = 6 * 60 * 60_000
/** 下载失败的头像记 5 分钟，避免每轮轮询都去请求一个拿不到的地址。 */
const AVATAR_MISS_TTL = 5 * 60_000
/** 群成员名单的缓存时长：退群、拉人不会每 4 秒就变，弹窗里点「重试」可以立刻重拉。 */
const MEMBER_TTL = 5 * 60_000
/**
 * 「正在输入」的失效时间。
 *
 * `MsgType 12` 是 1 → 0 成对的，但对方直接发消息或关窗口时可能没有那条 0；
 * 而对方持续打字时也不会重复发 1——真实样本里 1 → 0 可以隔 22 秒。
 * 所以超时要盖住「一直在打字」的情况，太长又会让残留过久：取 20 秒，
 * 并且对方发来新消息时立刻让位（见 load 里的 answered）。
 */
const TYPING_TTL_MS = 20_000

function emptyState(phase: ChatState["status"]["phase"]): ChatState {
  return {
    status: {
      phase,
      detail: "",
      account: "",
      displayName: "",
      bridge: "missing",
      credential: "missing",
      credentialUser: "",
      authError: "",
      autopilot: false,
      whitelist: 0,
    },
    sessions: [],
    selected: "",
    messages: [],
    hasMore: false,
    newMessageId: 0,
    unread: 0,
    search: { query: "", hits: [] },
    drafts: [],
    members: [],
    send: { enabled: false, reason: "" },
    knowledge: [],
    receiptsVersion: 0,
    typing: { active: false, at: 0 },
  }
}

export function provideChatIpc(ctx: MainContext): IpcProvider<typeof ChatIpc.spec> {
  const dataDir = Data.resolveDataDir()
  const settings = ctx.storage.store("gui", {
    schema: Schema.Struct({ chfileRoot: Schema.String, bridgePath: Schema.String }),
    initial: { chfileRoot: "", bridgePath: "" },
  })
  /**
   * 会话偏好：置顶与免打扰。单独一个键，不去动 `gui` 的 schema，
   * 老配置解码不会因为多出/缺少字段而失败。
   */
  const prefs = ctx.storage.store("prefs", {
    schema: Schema.Struct({
      pinned: Schema.Array(Schema.String),
      muted: Schema.Array(Schema.String),
    }),
    initial: { pinned: [], muted: [] },
  })

  /** 置顶在前；同组按最后一条消息时间倒序。偏好只影响展示，不改客户端库。 */
  const decorateSessions = (
    rows: readonly Omit<SessionRow, "pinned" | "muted">[],
    prefsValue = prefs.value,
  ): SessionRow[] => {
    const pinned = new Set(prefsValue.pinned)
    const muted = new Set(prefsValue.muted)
    return rows
      .map((row) => ({ ...row, pinned: pinned.has(row.id), muted: muted.has(row.id) }))
      .sort((left, right) => Number(right.pinned) - Number(left.pinned) || right.lastAt - left.lastAt)
  }

  /**
   * 写一份新的偏好并立刻用它重排，不等下一次读盘。
   * 返回值是写进去的值，调用方拿它算未读，避免「刚 set 完读回来还是旧的」。
   */
  const setPref = (key: "pinned" | "muted", id: string, on: boolean) => {
    const before = prefs.value
    const rest = before[key].filter((item) => item !== id)
    const next = { ...before, [key]: on ? [...rest, id] : rest }
    prefs.set(next)
    return next
  }
  // 插件自带的桥接安装在 exc 下；打包布局与版本无关，路径固定。
  const pluginRoot = join(homedir(), ".vulkara", "vix", "changhong.vulkara.hytim")

  let current = emptyState("loading")
  let selected = ""
  let messages: MessageRow[] = []
  let hasMore = false
  let newMessageId = 0
  let markedRead = new Map<string, number>()
  let searchState = { query: "", hits: [] as SearchHit[] }
  let provider: IpcProvider<typeof ChatIpc.spec> | undefined
  /** 正在换会话：期间不响应轮询刷新。 */
  let switching = false
  /** 最近一次切会话请求；快速连点时只让最后一次生效。 */
  let selectToken = 0
  /**
   * 读库串行队列。
   *
   * `load` 是「读会话 + 读当前页 + 读成员」的组合，结果写进模块里的 `messages / selected / hasMore`。
   * 轮询、切会话、发送、翻页都会走它；并发跑就会互相覆盖：慢的那次最后落地，界面被拉回上一个会话，
   * 或者新消息页被旧页盖掉。所有入口排成一队，一次只跑一个。
   */
  let reading: Promise<unknown> = Promise.resolve()
  const serial = <T>(task: () => Promise<T>): Promise<T> => {
    const run = reading.then(task, task)
    reading = run.catch(() => undefined)
    return run
  }

  // 已读回执：桥接推送的实时流，落一份盘；`connectedAt` 之前发出的消息补不回来，标成不可用。
  const receipts = createReceiptLedger(join(dataDir, "receipts.json"))
  let connectedAt = 0
  let receiptsVersion = 0
  /** 最近一次后台静默登录的失败原因；成功时清空，显示在整页空态里。 */
  let warmError = ""
  // 群成员按会话缓存：未读要用成员总数，而 SDK 拉一次要等回调，不能每次 4 秒轮询都拉。
  const memberCache = new Map<string, { readonly at: number; readonly ok: boolean; readonly members: readonly BridgeMember[] }>()
  // 已经上报过已读的消息：轮询不能反复上报同一条。
  const reported = new Set<string>()

  // 头像按「路径 + mtime」缓存：同一张图跨窗口、跨 4 秒轮询只读一次盘。
  const avatarCache = new Map<string, { readonly stamp: number; readonly dataUrl: string }>()
  /** 下载失败的地址 + 失败时间：短时间内不再请求。 */
  const avatarMisses = new Map<string, number>()
  /**
   * 每轮最多发起的网络请求数。
   *
   * 通讯录里同时有上百张只有远端地址的头像，一次全发会把界面卡在等待上；
   * 落到磁盘缓存后下一轮就不再请求，几轮之内自然补齐。
   */
  const AVATAR_FETCH_BUDGET = 12
  /** 远端头像落盘缓存目录：插件自己的数据目录，不写客户端的 HeadFiles。 */
  const avatarDir = join(dataDir, "avatars")

  const avatarFromRemote = async (url: string, budget: { left: number }) => {
    const hit = avatarCache.get(url)
    if (hit !== undefined && Date.now() - hit.stamp < AVATAR_TTL) return hit.dataUrl
    const missedAt = avatarMisses.get(url)
    if (missedAt !== undefined && Date.now() - missedAt < AVATAR_MISS_TTL) return ""

    // 磁盘上已经有就直接读，不占网络预算。
    const file = join(avatarDir, createHash("sha1").update(url).digest("hex"))
    const cachedBytes = readBytes(file)
    if (cachedBytes !== undefined) {
      const cached = rememberAvatar(url, cachedBytes)
      if (cached.length > 0) return cached
      // 以前可能把网关拦下的 HTML 当成头像存了下来，读到就删掉重下。
      rmSync(file, { force: true })
    }

    if (budget.left <= 0) return ""
    budget.left -= 1
    try {
      const response = await fetch(url, {
        headers: { "User-Agent": DOWNLOAD_UA, Accept: "image/*,*/*;q=0.8" },
        signal: AbortSignal.timeout(5_000),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const bytes = Buffer.from(await response.arrayBuffer())
      if (bytes.length === 0 || bytes.length > MAX_AVATAR_BYTES) throw new Error("头像大小异常")
      const dataUrl = avatarDataUrl(bytes)
      // 网关会把拦截页以 200 + HTML 返回；不是图片就不落盘、不再重试。
      if (dataUrl.length === 0) throw new Error("不是图片")
      mkdirSync(avatarDir, { recursive: true })
      writeFileSync(file, bytes)
      return rememberAvatar(url, bytes)
    } catch {
      avatarMisses.set(url, Date.now())
      return ""
    }
  }

  const rememberAvatar = (url: string, bytes: Buffer) => {
    const dataUrl = avatarDataUrl(bytes)
    if (dataUrl.length === 0) return ""
    avatarCache.set(url, { stamp: Date.now(), dataUrl })
    avatarMisses.delete(url)
    return dataUrl
  }

  const report = () => provider?.changed()

  const rootOf = () => Data.resolveChfileRoot(settings.value.chfileRoot)

  const isGroup = (sessionId: string) => current.sessions.find((item) => item.id === sessionId)?.group === true

  /** 缓存里的群成员；过期或上次失败都算未知（返回 undefined），不用 0 个成员冒充「都读完了」。 */
  const knownMembers = (sessionId: string) => {
    const cached = memberCache.get(sessionId)
    if (cached === undefined || !cached.ok || Date.now() - cached.at > MEMBER_TTL) return undefined
    return cached.members
  }

  /**
   * 拉群成员并缓存。失败也记一条短缓存，避免每次轮询都等一轮 SDK 超时。
   * 成功或失败都推新状态：未读人数依赖它。
   */
  const refreshMembers = async (sessionId: string, force = false) => {
    const cached = memberCache.get(sessionId)
    if (!force && cached !== undefined && Date.now() - cached.at < MEMBER_TTL) return
    const result = await sender.members(sessionId)
    const fresh = { at: Date.now(), ok: result.ok, members: result.members }
    memberCache.set(sessionId, fresh)
    if (sessionId !== selected) return
    refreshReceipts()
    report()
  }

  /** 消息行上的回执摘要；别人的消息没有回执。 */
  const receiptOf = (message: MessageRow, group: boolean): MessageRow["receipt"] => {
    if (!message.outgoing || message.msgId.length === 0) return undefined
    const record = receipts.get(message.msgId)
    // 有记录就是事实；没记录且消息早于本次连接，说明这段回执永远补不回来，不能报 0。
    if (record === undefined && !(connectedAt > 0 && message.createdAt >= connectedAt)) {
      return { available: false, group, read: 0, unread: -1 }
    }
    const read = record === undefined ? [] : [...record.read.keys()].filter((account) => account !== current.status.account)
    if (!group) return { available: true, group, read: read.length > 0 ? 1 : 0, unread: read.length > 0 ? 0 : 1 }
    const members = knownMembers(selected)
    const known = members === undefined ? undefined : members.filter((item) => item.account !== current.status.account)
    const counted = known === undefined ? read : read.filter((account) => known.some((item) => item.account === account))
    return {
      available: true,
      group,
      read: counted.length,
      unread: known === undefined ? -1 : Math.max(0, known.length - counted.length),
    }
  }

  /** 回执进来时只重算消息行上的摘要与版本号，不读库；窗口按版本号重新取弹窗名单。 */
  const refreshReceipts = () => {
    const group = isGroup(selected)
    messages = messages.map((message) =>
      message.outgoing ? { ...message, receipt: receiptOf(message, group) } : message,
    )
    receiptsVersion += 1
    current = { ...current, messages, receiptsVersion }
  }

  const sender = Bridge.createSender({
    root: () => Data.resolveChfileRoot(settings.value.chfileRoot),
    executable: () => bridgeExecutable(pluginRoot, settings.value.bridgePath),
    credentials: () => {
      // 插件保存的凭据优先：不依赖虹云通客户端是否装过、登录过。
      const saved = readSavedCredentialsSync(dataDir)
      if (saved !== undefined) return { userName: saved.userName, password: saved.password }
      const root = Data.resolveChfileRoot(settings.value.chfileRoot)
      const account = current.status.account || (Data.readLastUser(root) ?? "")
      return Data.readCredential(root, account)
    },
    onEvent: (method, params) => {
      if (method !== EVENTS.readReceipt) return
      const notice = parseReceipt(params)
      if (notice === undefined) return
      if (!receipts.record(notice, current.status.account)) return
      connectedAt = connectedAt > 0 ? connectedAt : Date.now()
      refreshReceipts()
      report()
    },
  })
  ctx.onCleanup(() => {
    receipts.flush()
    void sender.stop()
  })


  const readConfigWhitelist = () => {
    const parsed = readJson(join(dataDir, "config.json"))
    const list = isRecord(parsed) ? parsed.whitelist : undefined
    return Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : []
  }

  /** 两个来源的白名单取并集：档案里的是用户在本机选的，config.json 里的是安装清单或项目配置。 */
  const mergedWhitelist = (profile: { capabilities: { autopilot: { whitelist: readonly string[] } } }) => {
    const fromProfile = profile.capabilities.autopilot.whitelist
    const fromConfig = readConfigWhitelist()
    return Array.from(new Set([...fromProfile, ...fromConfig].map((item) => item.trim()).filter(Boolean)))
  }

  /** 只有「没有打开会话」时才不能发；白名单、连接状态都不再拦输入，失败原因由发送结果给出。 */
  const sendState = (selectedId: string): SendState => {
    if (selectedId.length === 0) return { enabled: false, reason: "not-allowed" }
    return { enabled: true, reason: "" }
  }

  const load = async (
    mergeMessages: boolean,
    options: { target?: string; anchor?: number } = {},
  ): Promise<ChatState> => {
    const root = rootOf()
    try {
      // 插件保存的凭据优先于客户端 login.db：没装客户端时也能确定账号。
      const saved = readSavedCredentialsSync(dataDir)
      const logins = Data.readLogins(root)
      const lastUser = Data.readLastUser(root)
      const profile = await Data.readProfile(dataDir, saved?.account ?? "")
      const login =
        saved === undefined
          ? Data.pickLogin(logins, profile.account, lastUser)
          : {
              userName: saved.userName,
              account: saved.account,
              displayName: saved.displayName,
              compId: saved.comId,
              autoLogin: true,
            }
      const credential: ChatState["status"]["credential"] =
        saved !== undefined ? "saved" : login === undefined ? "missing" : "client"
      if (login === undefined) {
        const state = emptyState("no-account")
        current = { ...state, status: { ...state.status, detail: root, credential, authError: warmError } }
        return current
      }
      if (!Db.hasChatData(root, login.account)) {
        const state = emptyState("no-data")
        current = {
          ...state,
          status: {
            ...state.status,
            account: login.account,
            displayName: login.displayName,
            detail: join(root, login.account),
            credential,
            credentialUser: login.userName,
            authError: warmError,
          },
        }
        return current
      }

      const sessions = decorateSessions(Db.readSessions(root, login.account, markedRead))
      const wanted = options.target ?? selected
      const chosen = sessions.find((item) => item.id === wanted) ?? sessions[0]
      // 先算在局部变量里，全部成功后才提交到模块状态。
      // 否则「读消息失败」时 selected 已经改、messages 还是旧会话的，用户会被悄悄换到另一个会话，
      // 或者状态自相矛盾：标题是新会话、内容是旧会话。
      const nextSelected = chosen?.id ?? ""
      const latest = Db.readMessages(
        root,
        login.account,
        nextSelected,
        options.anchor === undefined ? undefined : options.anchor + 1,
      )
      let nextMessages: MessageRow[]
      let nextHasMore: boolean
      let nextNewMessageId = newMessageId
      if (mergeMessages && messages.length > 0) {
        // 合并模式（轮询、发送）：这一页暂时读不到时保留已有内容，绝不清空。
        // 客户端正在写库时只读查询可能拿不到行，把「这一次没读到」当成「没有消息」正是空态的由来。
        if (latest.messages.length > 0) {
          const oldestLoaded = latest.messages[0]?.id ?? Number.MAX_SAFE_INTEGER
          const kept = messages.filter((message) => message.id < oldestLoaded)
          nextMessages = [...kept, ...latest.messages]
          nextHasMore = latest.hasMore || kept.length > 0
        } else {
          nextMessages = messages
          nextHasMore = hasMore
        }
      } else {
        nextMessages = latest.messages
        nextHasMore = latest.hasMore
        // 只在整页换掉时重算分界：进入会话后马上会标已读，若让 4 秒轮询也重算，分隔线会在几秒内自己消失。
        // 锚定到某条旧消息时没有「新消息」可言。
        nextNewMessageId = options.anchor === undefined ? latest.firstUnreadId : 0
      }

      const whitelist = mergedWhitelist(profile)
      const bridge = (await sender.ready()) ? "ready" : "missing"
      if (bridge === "ready" && connectedAt === 0) connectedAt = Date.now()
      // 回执摘要同步算；群成员不在缓存里就后台拉一次，拉到后自己推新状态。
      const group = chosen?.group === true
      const withReceipts = nextMessages.map((message) =>
        message.outgoing ? { ...message, receipt: receiptOf(message, group) } : message,
      )
      if (group && chosen !== undefined && knownMembers(chosen.id) === undefined) void refreshMembers(chosen.id)
      // 在这个界面读了别人的消息，也要上报一次，否则对方永远看不到「已读」。
      // 只报当前会话最新一条，失败的从记录里去掉，下次轮询再试。
      const lastIncoming = [...withReceipts].reverse().find((message) => !message.outgoing && message.msgId.length > 0)
      if (bridge === "ready" && lastIncoming !== undefined && !reported.has(lastIncoming.msgId)) {
        reported.add(lastIncoming.msgId)
        void sender.markRead(lastIncoming.msgId, group).then((result) => {
          if (!result.ok) reported.delete(lastIncoming.msgId)
        })
      }
      const drafts = readDrafts(dataDir, nextSelected)
      // 免打扰的会话不计入全局未读角标：不然「已经静音」和「还在提醒」看起来没区别。
      const unread = sessions.reduce((total, item) => total + (item.muted ? 0 : item.unread), 0)
      // 输入状态只在单聊显示：群聊里多个人同时打字，提示只会变成噪音。
      const presence =
        chosen === undefined || group ? { active: false, at: 0 } : Db.readTyping(root, login.account, nextSelected)
      // 对方已经发来比这条输入状态更新的消息：提示立即让位，不必等超时（那条 0 可能根本没来）。
      const newest = withReceipts[withReceipts.length - 1]
      const answered =
        presence.at > 0 && newest !== undefined && !newest.outgoing && newest.createdAt >= presence.at
      // 对方中途关掉窗口时，库里可能永远等不到那条「停止输入」：超过时限就当已停止。
      const typing =
        presence.active && !answered && Date.now() - presence.at < TYPING_TTL_MS
          ? presence
          : { active: false, at: presence.at }
      selected = nextSelected
      messages = withReceipts
      hasMore = nextHasMore
      newMessageId = nextNewMessageId
      current = {
        status: {
          phase: "ready",
          detail: join(root, login.account),
          account: login.account,
          displayName: login.displayName,
          bridge,
          credential,
          credentialUser: login.userName,
          authError: warmError,
          autopilot: profile.capabilities.autopilot.enabled,
          whitelist: whitelist.length,
        },
        sessions,
        selected: nextSelected,
        messages: withReceipts,
        hasMore: nextHasMore,
        newMessageId: nextNewMessageId,
        unread,
        search: searchState.query.length === 0 ? { query: "", hits: [] } : searchState,
        drafts,
        members: Db.readSessionMembers(root, login.account, nextSelected),
        send: sendState(nextSelected),
        knowledge: [],
        receiptsVersion,
        typing,
      }
      return current
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause)
      console.warn("[hytim] 读取聊天数据失败：", detail)
      // 读不到库时没法重算输入状态，但提示也不能一直挂着：到点就熄灭。
      if (current.typing.active && Date.now() - current.typing.at >= TYPING_TTL_MS)
        current = { ...current, typing: { active: false, at: current.typing.at } }
      // 已经有过一份可用数据时，失败不能把它替换成空态：读库被客户端写锁挡一下，界面就会整块闪空。
      // 保留旧数据，等下一轮轮询自愈；只有从未成功进入过聊天时，才显示错误空态。
      if (current.status.phase === "ready") return current
      current = {
        ...emptyState("error"),
        status: { ...emptyState("error").status, detail },
      }
      return current
    }
  }

  const readDrafts = (dir: string, sessionId: string): DraftRow[] => {
    const parsed = readJson(join(dir, "hytim", "drafts.json"))
    const drafts = isRecord(parsed) && Array.isArray(parsed.drafts) ? parsed.drafts : []
    return drafts.flatMap((value, index) => {
      if (!isRecord(value)) return []
      const text = str(value.text)
      const target = str(value.sessionId)
      if (text.length === 0 || target !== sessionId) return []
      return [
        {
          id: str(value.id) || `${target}:${index}`,
          sessionId: target,
          text,
          createdAt: createdAtOf(value.createdAt),
          note: str(value.note),
        },
      ]
    })
  }

  /**
   * 静默登录失败后，在轮询里再试一次。
   *
   * 账号密码已经存在本地，失败通常来自桥接刚启动、旧实例还没退出、或网络抖动；
   * 这些都不该让用户重新输密码。真正的凭据失效下一次也仍旧失败，界面上的告警条会一直说明原因。
   */
  let warmRetrying = false
  const retryWarm = () => {
    if (warmRetrying) return
    warmRetrying = true
    void sender
      .warm()
      .then(() => {
        warmError = ""
        connectedAt = connectedAt > 0 ? connectedAt : Date.now()
      })
      .catch((cause: unknown) => {
        warmError = cause instanceof Error ? cause.message : String(cause)
      })
      .finally(() => {
        warmRetrying = false
      })
  }

  const impl: IpcImpl<typeof ChatIpc.spec> = {
    state: () => current,

    async refresh() {
      // 切会话的这几百毫秒里，轮询会读到「新会话 + 旧消息」的半成品状态并推给窗口，
      // 界面先闪一版再被覆盖。切完再刷这一轮就跳过去。
      if (switching) return
      // 静默登录曾失败时顺带再试一次：网络或桥接恢复后不该还要用户重新输密码。
      if (warmError.length > 0 && current.status.credential === "saved") retryWarm()
      await serial(async () => {
        // 排队期间用户可能已经开始切会话：这一轮就没有意义了。
        if (switching) return
        await load(true)
        report()
      })
    },

    async selectSession(input) {
      const token = ++selectToken
      switching = true
      try {
        await serial(async () => {
          // 快速连点：轮到这一项时已经有更新的点击，直接跳过，避免中间闪一版旧目标。
          if (token !== selectToken) return
          searchState = { query: "", hits: [] }
          // 目标会话与锚点都作为参数交给 load：读失败时模块状态一个字段都不改，
          // 用户仍然停在原会话，而不是「标题变了、内容没变」。
          await load(false, {
            target: input.sessionId,
            anchor: input.messageId !== undefined && input.messageId > 0 ? input.messageId : undefined,
          })
          report()
        })
      } finally {
        if (token === selectToken) switching = false
      }
    },

    async loadMore() {
      await serial(async () => {
        const account = current.status.account
        if (account.length === 0 || selected.length === 0 || !hasMore) return
        const before = messages[0]?.id
        if (before === undefined) return
        let page: ReturnType<typeof Db.readMessages>
        try {
          page = Db.readMessages(rootOf(), account, selected, before)
        } catch (cause) {
          // 这一页没读到就保持现状；用户再点一次即可，不能把已加载的消息清掉。
          console.warn("[hytim] 读取更早消息失败：", cause instanceof Error ? cause.message : String(cause))
          return
        }
        if (page.messages.length === 0) return
        // 翻上来的旧消息同样要报回执状态：有记录报人数，没记录就报「暂不可用」。
        const group = isGroup(selected)
        messages = [
          ...page.messages.map((message) =>
            message.outgoing ? { ...message, receipt: receiptOf(message, group) } : message,
          ),
          ...messages,
        ]
        hasMore = page.hasMore
        current = { ...current, messages, hasMore }
        report()
      })
    },

    async search(input) {
      await serial(async () => {
        const query = input.query.trim()
        const account = current.status.account
        const names = new Map(current.sessions.map((item) => [item.id, item.name]))
        const hits =
          query.length === 0 || account.length === 0
            ? []
            : Db.searchMessages(rootOf(), account, query).map((hit) => ({
                sessionId: hit.sessionId,
                sessionName: names.get(hit.sessionId) ?? hit.sessionId,
                message: hit.message,
              }))
        searchState = { query, hits }
        current = { ...current, search: searchState }
        report()
      })
    },

    async searchPeople(input) {
      const account = current.status.account
      if (input.query.trim().length === 0 || account.length === 0) return { people: [] }
      return { people: Db.searchPeople(rootOf(), account, input.query) }
    },

    async markRead(input) {
      await serial(async () => {
        // 先落库再改内存：只改内存的话重启后未读会复活，桥写进来的角标也降不下来。
        try {
          Db.markSessionRead(rootOf(), current.status.account, input.sessionId)
        } catch (cause) {
          console.warn("[hytim] 标记已读失败：", cause instanceof Error ? cause.message : String(cause))
        }
        markedRead.set(input.sessionId, Date.now())
        const sessions = current.sessions.map((item) => (item.id === input.sessionId ? { ...item, unread: 0 } : item))
        current = {
          ...current,
          sessions,
          unread: sessions.reduce((total, item) => total + (item.muted || item.id === input.sessionId ? 0 : item.unread), 0),
        }
        report()
      })
    },

    async pinSession(input) {
      const next = setPref("pinned", input.sessionId, input.pinned)
      current = { ...current, sessions: decorateSessions(current.sessions, next) }
      report()
      return { ok: true }
    },

    async muteSession(input) {
      const next = setPref("muted", input.sessionId, input.muted)
      const sessions = decorateSessions(current.sessions, next)
      current = {
        ...current,
        sessions,
        unread: sessions.reduce((total, item) => total + (item.muted ? 0 : item.unread), 0),
      }
      report()
      return { ok: true }
    },

    async markAllRead() {
      await serial(async () => {
        try {
          Db.markAllRead(rootOf(), current.status.account)
        } catch (cause) {
          console.warn("[hytim] 一键已读失败：", cause instanceof Error ? cause.message : String(cause))
        }
        // 记下标记时刻：之后客户端才写进来的未读仍会显示，只清掉此刻之前的。
        const now = Date.now()
        for (const item of current.sessions) markedRead.set(item.id, now)
        current = {
          ...current,
          sessions: current.sessions.map((item) => (item.unread === 0 ? item : { ...item, unread: 0 })),
          unread: 0,
        }
        report()
      })
    },

    async send(input) {
      const body = input.text.trim()
      if (body.length === 0) return { ok: false, reason: "empty" }
      const sessionId = input.sessionId.length > 0 ? input.sessionId : current.selected
      if (sessionId.length === 0) return { ok: false, reason: "not-allowed" }

      const account = current.status.account
      const sent = await sender.send(sessionId, body)
      if (!sent.ok) return { ok: false, reason: sent.reason }
      connectedAt = connectedAt > 0 ? connectedAt : Date.now()

      // 消息已经发出去了：写库失败只影响本地历史，不能把成功报成失败。
      const recorded = Db.appendOwnMessage(rootOf(), account, {
        sessionId,
        text: body,
        sender: account,
        senderNick: current.status.displayName,
        msgId: sent.msgId,
      })
      // 合并模式：保留已经加载的历史，只把新页并进来。整页替换会让长会话在发送后重建一次列表。
      await serial(async () => {
        await load(true)
        report()
      })
      return { ok: true, reason: recorded.recorded ? "" : `已发送，但未写入本地历史：${recorded.error}` }
    },

    async recall(input) {
      const msgId = input.msgId.trim()
      if (msgId.length === 0) return { ok: false, reason: "这条消息没有可撤回的消息 id" }
      // 时间窗交给服务端：这里不判断「发了多久」，拒绝原因就是服务端的判定结果。
      const result = await sender.recall(msgId)
      if (!result.ok) return { ok: false, reason: result.error || "撤回没有成功" }
      // 撤回通知走服务端广播，通常几百毫秒内落库；立刻刷一次，慢到的下一次轮询补上。
      await serial(async () => {
        await load(true)
        report()
      })
      return { ok: true, reason: "" }
    },

    async login(input) {
      const userName = input.userName.trim()
      const result = await sender.login(userName, input.password)
      // pending：PBS 已接受账号密码，只是连接回调慢于等待时间；凭据同样要保存，发送时再登录一次即可。
      if (!result.ok && !result.pending)
        return { ok: false, account: result.account, message: result.message || "登录没有成功。" }
      // 账号目录与客户端一致（cs 前缀）；PBS 返回的 account 有时不带前缀。
      const account = Data.accountOf(result.account.length > 0 ? result.account : userName)
      const known = Data.readLogins(rootOf()).find((item) => item.account === account)
      await saveSavedCredentials(dataDir, {
        userName,
        password: input.password,
        account,
        displayName: known?.displayName ?? account,
        ...(result.comId.length > 0 ? { comId: result.comId } : {}),
        ...(result.env.length > 0 ? { env: result.env } : {}),
      })
      warmError = ""
      await serial(async () => {
        await load(false)
        report()
      })
      return { ok: true, account, message: result.pending ? result.message : "" }
    },

    async logout() {
      const result = await sender.logout()
      // 退出后不再保留插件凭据；客户端 login.db 里的账号仍会被识别，但不主动登录。
      await clearSavedCredentials(dataDir)
      warmError = ""
      await serial(async () => {
        await load(false)
        report()
      })
      return result
    },

    async merge(input) {
      const root = rootOf()
      let path = input.path
      // 合并正文是个 txt 附件：本机没有副本（离线收到的）就先按消息 id 让服务端补下载。
      if ((path.length === 0 || !insideRoot(path, root)) && input.msgId.length > 0) {
        const downloaded = await sender.download(input.msgId)
        if (downloaded.path.length > 0 && insideRoot(downloaded.path, root)) path = downloaded.path
      }
      if (path.length === 0 || !insideRoot(path, root)) return { items: [], error: "合并内容还没有下载到本机" }
      const text = readText(path)
      if (text === undefined) return { items: [], error: "文件不存在或无法读取" }
      const names = Db.readPersonNames(root, current?.status.account ?? "")
      return { items: decodeMergeText(text).map((item) => mergeRow(item, names)), error: "" }
    },

    async mergeMedia(input) {
      const url = input.url.trim()
      if (!/^https?:\/\//i.test(url)) return { dataUrl: "", error: "只支持 http(s) 地址" }
      try {
        // 渲染进程受 CORS 限制读不到内网文件服务器，由主进程代取一次再转 data URL。
        const response = await fetch(url)
        if (!response.ok) return { dataUrl: "", error: `服务端返回 ${response.status}` }
        const bytes = new Uint8Array(await response.arrayBuffer())
        const name = url.split("?")[0]?.split("/").pop() ?? "merge-media"
        return mediaOf(bytes, name)
      } catch (cause) {
        return { dataUrl: "", error: cause instanceof Error ? cause.message : String(cause) }
      }
    },

    async pick(input) {
      const dialog = electronDialog()
      if (dialog === undefined) return { path: "", error: "当前环境没有系统文件选择框" }
      const result = await dialog.showOpenDialog({
        properties: ["openFile"],
        filters: input.kind === "image" ? [{ name: "图片", extensions: IMAGE_EXTENSIONS }] : [],
      })
      if (result.canceled || result.filePaths.length === 0) return { path: "", error: "" }
      return { path: result.filePaths[0] ?? "", error: "" }
    },

    async sendMedia(input) {
      const sessionId = input.sessionId.trim()
      const filePath = input.filePath.trim()
      if (sessionId.length === 0) return { ok: false, reason: "没有选中的会话" }
      if (filePath.length === 0) return { ok: false, reason: "没有选中文件" }
      const result = await sender.sendMedia(sessionId, filePath)
      if (!result.ok) return { ok: false, reason: result.error.length > 0 ? result.error : "发送没有成功" }
      // 服务端把这条消息推回来落库有延迟：立刻刷一次，慢到的下一次轮询补上。
      await serial(async () => {
        await load(true)
        report()
      })
      return { ok: true, reason: "" }
    },

    async sendPasted(input) {
      const sessionId = input.sessionId.trim()
      if (sessionId.length === 0) return { ok: false, reason: "没有选中的会话" }
      // 64MB 上限：再大就不该走粘贴，让用户用回形针挑文件，省得把 IPC 通道撑住。
      if (input.data.length > 90_000_000) return { ok: false, reason: "文件太大，请用回形针选择" }
      const bytes = Buffer.from(input.data, "base64")
      if (bytes.length === 0) return { ok: false, reason: "粘贴的内容是空的" }
      // 每次粘贴单独一个目录：文件名保持原样（客户端显示的就是它），又不会互相覆盖。
      const dir = join(rootOf(), "SendFiles", String(Date.now()))
      mkdirSync(dir, { recursive: true })
      const path = join(dir, safeFileName(input.name))
      writeFileSync(path, bytes)
      const result = await sender.sendMedia(sessionId, path)
      if (!result.ok) return { ok: false, reason: result.error.length > 0 ? result.error : "发送没有成功" }
      await serial(async () => {
        await load(true)
        report()
      })
      return { ok: true, reason: "" }
    },

    async sendMerge(input) {
      if (input.items.length === 0) return { ok: false, reason: "没有选中任何消息" }
      const result = await sender.sendMerge(input.sessionId, input.title, input.items)
      if (!result.ok) return { ok: false, reason: result.error.length > 0 ? result.error : "发送没有成功" }
      await serial(async () => {
        await load(true)
        report()
      })
      return { ok: true, reason: "" }
    },

    async receipts(input) {
      const root = rootOf()
      const account = current.status.account
      const group = isGroup(input.sessionId)
      const record = receipts.get(input.msgId)
      if (group) await refreshMembers(input.sessionId, input.retry === true)
      // 与消息行同一口径：有记录就是事实；没记录且早于本次连接，回执补不回来。
      if (record === undefined && !(connectedAt > 0 && input.createdAt >= connectedAt)) {
        return { available: false, group, read: [], unread: [] }
      }

      const people = Db.readPersonNames(root, account)
      const heads = Db.readPersonHeads(root, account)
      const person = (who: string, at: number): ReceiptPerson => ({
        account: who,
        name: people.get(who) ?? who,
        head: heads.get(who) ?? "",
        at,
      })
      const readAccounts = record === undefined ? new Map<string, number>() : new Map(record.read)
      readAccounts.delete(account)

      if (!group) {
        const peer = input.sessionId
        const at = readAccounts.get(peer)
        const read = at === undefined ? [] : [person(peer, at)]
        return { available: true, group: false, read, unread: read.length > 0 ? [] : [person(peer, 0)] }
      }

      const members = knownMembers(input.sessionId)
      const read = [...readAccounts.entries()]
        .filter(([who]) => members === undefined || members.some((item) => item.account === who))
        .sort((left, right) => right[1] - left[1])
        .map(([who, at]) => person(who, at))
      const unread =
        members === undefined
          ? []
          : members
              .filter((item) => item.account !== account && !readAccounts.has(item.account))
              .map((item) => person(item.account, 0))
      return {
        available: true,
        group: true,
        read,
        unread,
      }
    },

    async media(input) {
      const root = rootOf()
      const path = input.path
      const bytes = path.length > 0 && insideRoot(path, root) ? readBytes(path) : undefined
      if (bytes !== undefined) return mediaOf(bytes, path)
      const msgId = input.msgId ?? ""
      if (msgId.length === 0) return { dataUrl: "", error: "文件不存在或无法读取" }
      const account = current.status.account
      // 本地没有副本（客户端不在线时收到的图片/文件）：先用消息里的 FileUrl 直接取一次。
      // 附件在 LVS 端口的 http 服务上，比 SDK 的 FileServer 配置可靠。
      const source = Db.readFileSource(root, account, msgId)
      if (source !== undefined) {
        // 自己发出的媒体：FileFullPath 就是发送时的原始文件，还在本机就直接读，
        // 与官方客户端同一做法；不补下载也不重复写 RecvFiles。
        if (source.sender === account && source.fullPath.length > 0) {
          const original = readBytes(source.fullPath)
          if (original !== undefined) return mediaOf(original, source.fullPath)
        }
        const fetched = await fetchFileBytes(signedFileUrl(fileServerBase(root), source.url))
        if (fetched !== undefined) {
          const saved = writeRecvFile(root, account, source, fetched)
          Db.recordMediaPath(root, account, msgId, saved)
          return mediaOf(fetched, saved)
        }
      }
      // 直连拿不到时再交给原生桥：它走 SDK 的下载接口，能处理签名与断点。
      const downloaded = await sender.download(msgId)
      if (downloaded.path.length === 0) {
        return { dataUrl: "", error: downloaded.error.length > 0 ? downloaded.error : "文件还在下载，稍后重试" }
      }
      if (!insideRoot(downloaded.path, root)) return { dataUrl: "", error: "下载路径不在数据目录内" }
      const fetched = readBytes(downloaded.path)
      if (fetched === undefined) return { dataUrl: "", error: "文件已下载但无法读取" }
      Db.recordMediaPath(root, account, msgId, downloaded.path)
      return mediaOf(fetched, downloaded.path)
    },

    async avatars(input) {
      const root = rootOf()
      const budget = { left: AVATAR_FETCH_BUDGET }
      return Promise.all(
        input.paths.slice(0, 200).map(async (path): Promise<AvatarEntry> => {
          // 通讯录里大多数头像本地没有缓存，`headPath` 会是远端地址；下载一次后长期复用。
          if (isRemote(path)) return { path, dataUrl: await avatarFromRemote(path, budget) }
          if (path.length === 0 || !insideRoot(path, root)) return { path, dataUrl: "" }
          const stamp = mtimeOf(path)
          if (stamp === undefined) return { path, dataUrl: "" }
          const cached = avatarCache.get(path)
          if (cached !== undefined && cached.stamp === stamp) return { path, dataUrl: cached.dataUrl }
          const bytes = readBytes(path)
          const dataUrl = bytes === undefined ? "" : avatarDataUrl(bytes)
          avatarCache.set(path, { stamp, dataUrl })
          return { path, dataUrl }
        }),
      )
    },
  }

  const provided = ctx.provide(ChatIpc, impl)
  provider = provided
  // 打开页面就在后台把独立通道准备好：拉起桥接、用本地凭据登录，之后发消息不再等启动。
  void sender
    .warm()
    .then(() => {
      connectedAt = connectedAt > 0 ? connectedAt : Date.now()
      warmError = ""
    })
    .then(() =>
      serial(async () => {
        await load(false)
        report()
      }),
    )
    .catch((error: unknown) => {
      warmError = error instanceof Error ? error.message : String(error)
      ctx.log.write("warn", "hytim bridge warm failed", { error: warmError })
      // 失败原因要落到页面上：用户据此判断是密码失效、被踢下线，还是网络不通。
      void serial(async () => {
        await load(false)
        report()
      })
    })

  return provided
}

function mergeRow(item: MergeItem, names: ReadonlyMap<string, string>): MergeItemRow {
  return {
    account: names.get(item.account) ?? item.account,
    title: item.title,
    content: item.content,
    kind: item.kind,
    time: item.time,
    remoteUrl: item.remoteUrl,
    url: item.url,
  }
}

const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "bmp", "webp", "heic", "heif", "tif", "tiff"]

interface OpenDialogResult {
  readonly canceled: boolean
  readonly filePaths: readonly string[]
}

/** Electron 主进程的 dialog：插件 gui main 就运行在它里面，electron 保持运行时外部模块。 */
function electronDialog(): { showOpenDialog(options: object): Promise<OpenDialogResult> } | undefined {
  try {
    return (require("electron") as { dialog?: { showOpenDialog(options: object): Promise<OpenDialogResult> } }).dialog
  } catch {
    // Web 端或非 Electron 宿主没有这个模块：文件选择退化为不可用，界面会给出原因。
    return undefined
  }
}

function createdAtOf(value: unknown) {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0
  if (typeof value !== "string") return 0
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) ? parsed : 0
}

/** JSON 里取字符串：非字符串给空串，数字转文本。 */
function str(value: unknown) {
  if (typeof value === "string") return value.trim()
  if (typeof value === "number") return String(value)
  return ""
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** 只允许读取数据根目录下的文件，避免窗口通过 Ipc 读任意路径。 */
function insideRoot(path: string, root: string) {
  return path.startsWith(root) && !path.includes("\0")
}

function readJson(path: string) {
  const text = readText(path)
  if (text === undefined) return undefined
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

function readText(path: string) {
  try {
    return readFileSync(path, "utf8")
  } catch {
    return undefined
  }
}

/**
 * 附件服务地址。
 *
 * 客户端自己下载附件走的是 `<domain>:<lvs_port>` 的 **http** 服务（见客户端日志里
 * `http://chim.changhong.com:13142/...png?timestamp=...&sign=...`）；SDK 的 FileServer
 * 配置指向 8090 且用 https，部分网络下握手直接失败（`171251`）。这里按客户端的方式取。
 */
const FILE_SIGN_SECRET = "ronglian@2023!123"
const FILE_SERVER_TTL = 10 * 60_000
let fileServerCache: { readonly root: string; readonly at: number; readonly base: string } | undefined

function fileServerBase(root: string) {
  const hit = fileServerCache
  if (hit !== undefined && hit.root === root && Date.now() - hit.at < FILE_SERVER_TTL) return hit.base
  const config = join(root, "Config")
  const names = readDirNames(config).filter((name) => /^rxSettings.*\.ini$/i.test(name))
  const preferred = names.includes("rxSettings_wai.ini") ? "rxSettings_wai.ini" : names[0]
  const ini = preferred === undefined ? undefined : readText(join(config, preferred))
  const domain = iniValue(ini, "sdk_server", "domain") || "chim.changhong.com"
  const port = iniValue(ini, "sdk_server", "lvs_port") || "13142"
  const base = `http://${domain}:${port}`
  fileServerCache = { root, at: Date.now(), base }
  return base
}

/** 附件地址要带时间戳与 md5 签名，服务端才认。 */
function signedFileUrl(base: string, fileUrl: string) {
  const stamp = Date.now()
  const sign = createHash("md5").update(`${stamp}${FILE_SIGN_SECRET}`).digest("hex")
  const absolute = /^https?:\/\//i.test(fileUrl) ? fileUrl : `${base}${fileUrl}`
  const clean = absolute.split("?")[0] ?? absolute
  return `${clean}?timestamp=${stamp}&sign=${sign}`
}

async function fetchFileBytes(url: string) {
  try {
    const response = await fetch(url, {
      headers: { "User-Agent": DOWNLOAD_UA },
      signal: AbortSignal.timeout(20_000),
    })
    if (!response.ok) return undefined
    const bytes = Buffer.from(await response.arrayBuffer())
    if (bytes.length === 0 || bytes.length > MAX_MEDIA_BYTES) return undefined
    return bytes
  } catch {
    return undefined
  }
}

/** 落盘位置与客户端一致：`RecvFiles/<消息月份>/`，重名加序号。 */
function writeRecvFile(root: string, account: string, source: Db.FileSource, bytes: Buffer) {
  const month = monthKeyOf(source.createdAt > 0 ? source.createdAt : Date.now())
  const dir = join(root, account, "RecvFiles", month)
  mkdirSync(dir, { recursive: true })
  const fromUrl = (source.url.split("?")[0] ?? "").split("/").pop() ?? ""
  // 库里的 FileName 对自发媒体可能是发送时的绝对路径：只取文件名，否则 join 会把整条路径拼进收件目录。
  const name = basename(source.fileName.length > 0 ? source.fileName : fromUrl)
  const base = name.length > 0 ? name : `download-${Date.now()}`
  let target = join(dir, base)
  for (let index = 1; existsSync(target) && index < 200; index += 1) {
    const dot = base.lastIndexOf(".")
    const stem = dot > 0 ? base.slice(0, dot) : base
    const extension = dot > 0 ? base.slice(dot) : ""
    target = join(dir, `${stem} (${index})${extension}`)
  }
  writeFileSync(target, bytes)
  return target
}

function monthKeyOf(epochMs: number) {
  const date = new Date(epochMs)
  return `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, "0")}`
}

function readDirNames(dir: string): readonly string[] {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

/** 极简 ini 读取：只取某个段下的单行键值，够读 `[sdk_server]` 就行。 */
function iniValue(text: string | undefined, section: string, key: string) {
  if (text === undefined) return ""
  let inside = false
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      inside = trimmed.slice(1, -1).trim().toLowerCase() === section.toLowerCase()
      continue
    }
    if (!inside) continue
    const split = trimmed.indexOf("=")
    if (split <= 0) continue
    if (trimmed.slice(0, split).trim().toLowerCase() !== key.toLowerCase()) continue
    return trimmed.slice(split + 1).trim()
  }
  return ""
}

/** 本地文件 → data URL。扩展名决定 MIME，未知类型交给浏览器嗅探。 */
function mediaOf(bytes: Uint8Array, path: string) {
  if (bytes.byteLength > MAX_MEDIA_BYTES) return { dataUrl: "", error: "图片超过 24 MB" }
  const extension = path.slice(path.lastIndexOf(".") + 1).toLowerCase()
  const mime = MIME[extension] ?? "application/octet-stream"
  return { dataUrl: `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`, error: "" }
}

function readBytes(path: string) {
  try {
    return readFileSync(path)
  } catch {
    return undefined
  }
}

function mtimeOf(path: string) {
  try {
    return statSync(path).mtimeMs
  } catch {
    return undefined
  }
}

/** 头像文件没有扩展名，格式也不统一（实测 PNG 与 JPEG 混存），按文件头判断。 */
function isRemote(path: string) {
  return path.startsWith("http://") || path.startsWith("https://")
}

function avatarDataUrl(bytes: Buffer) {
  const mime = avatarMime(bytes)
  return mime.length === 0 ? "" : `data:${mime};base64,${bytes.toString("base64")}`
}

function avatarMime(bytes: Buffer) {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg"
  if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return "image/gif"
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP")
    return "image/webp"
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png"
  if (bytes.subarray(0, 5).toString().startsWith("<")) return ""
  return "image/png"
}

/** 粘贴过来的文件名只留最后一段：去掉路径分隔符与文件名非法字符，空名给个默认值。 */
function safeFileName(name: string) {
  const base = name.split(/[\\/]/).pop() ?? ""
  const cleaned = base
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/[\u0000-\u001f]/g, "")
    .trim()
  return cleaned.length > 0 ? cleaned : "粘贴文件"
}
