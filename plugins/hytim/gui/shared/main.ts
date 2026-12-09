import type { IpcProvider } from "@vulkara/vix/gui"
import type { MainContext } from "@vulkara/vix/gui/main"
import { Schema } from "effect"
import { createSupervisor } from "../../src/bridge/supervisor.js"
import type { BridgeSupervisor, SupervisorStatus } from "../../src/bridge/supervisor.js"
import { readSavedCredentials } from "../../src/credentials.js"
import { mergeProfile } from "../../src/profile/merge.js"
import type { ProfilePatch } from "../../src/profile/merge.js"
import { defaultProfile } from "../../src/profile/schema.js"
import type { HytimProfile } from "../../src/profile/schema.js"
import { describeProfile } from "../../src/style/profile.js"
import { HytimIpc } from "./contract.js"
import type { HytimState } from "./contract.js"
import * as Data from "./data.js"

type Snapshot = HytimState

export interface HytimIpcOptions {
  /** 宿主若能把 plugin data 路径交给 GUI 主进程，从这里传；否则按默认规则推导。 */
  readonly dataDir?: string
}

/**
 * 主进程侧的唯一读盘入口。
 *
 * 窗口通过 `ctx.main(HytimIpc)` 订阅 state，写操作调用方法；每次写入后由这里 `changed()` 推送，
 * 因此设置页与引导不需要重启插件就能看到结果。
 */
export function provideHytimIpc(ctx: MainContext, options: HytimIpcOptions = {}): IpcProvider<typeof HytimIpc.spec> {
  const dataDir = Data.resolveDataDir(options.dataDir)
  const settings = ctx.storage.store("gui", {
    schema: Schema.Struct({ chfileRoot: Schema.String, bridgePath: Schema.String }),
    initial: { chfileRoot: "", bridgePath: "" },
  })

  let current: Snapshot = {
    dataDir,
    profile: null,
    chfileRoot: "",
    bridgePath: "",
    account: null,
    department: "",
    logins: [],
    bridge: { state: "stopped", restarts: 0, ownProcess: false },
    knowledge: { entries: 0, updatedAt: "" },
    style: { summary: "", updatedAt: "" },
  }
  let runtime: { readonly root: string; readonly executable: string; readonly bridge: BridgeSupervisor } | undefined
  let provider: IpcProvider<typeof HytimIpc.spec> | undefined

  const report = () => provider?.changed()

  /**
   * 与聊天页、服务端共用 `src/bridge/supervisor.ts` 这一套生命周期：发现文件、子进程竞态、
   * 退避重连都在那边。这里只按当前设置缓存实例；停止后丢弃，下次启动重建。
   */
  const bridgeFor = (root: string, executable: string) => {
    if (runtime?.root === root && runtime.executable === executable) return runtime.bridge
    void runtime?.bridge.stop()
    const bridge = createSupervisor({ chfileRoot: root, executable, autoStart: true })
    runtime = { root, executable, bridge }
    return bridge
  }

  /** 读一遍全部本地状态；这是唯一会读盘的地方，其余方法都从它拿结果。 */
  const load = async (): Promise<Snapshot> => {
    const chfileRoot = Data.resolveChfileRoot(settings.value.chfileRoot)
    const logins = Data.readLogins(chfileRoot)
    const lastUser = Data.readLastUser(chfileRoot)
    // 与聊天页同一优先级：插件里保存的凭据优先，没有时才回退到 login.db。
    const saved = await readSavedCredentials(dataDir)
    const fallback = Data.pickLogin(logins, "", lastUser)
    const profile = await Data.readProfile(dataDir, saved?.account ?? fallback?.account ?? "")
    const login =
      saved === undefined
        ? (Data.pickLogin(logins, profile.account, lastUser) ?? null)
        : {
            userName: saved.userName,
            account: saved.account,
            displayName: saved.displayName,
            compId: saved.comId,
            autoLogin: true,
          }
    const account = login?.account ?? profile.account
    const knowledge = account.length === 0 ? { entries: 0, updatedAt: "" } : await Data.readKnowledge(dataDir)
    const style =
      account.length === 0
        ? { summary: "", updatedAt: "" }
        : await Data.readStyle(dataDir, account).then((value) => ({
            summary: describeProfile(value),
            updatedAt: value.updatedAt,
          }))
    current = {
      dataDir,
      profile,
      chfileRoot,
      bridgePath: settings.value.bridgePath,
      account: login,
      department: login === null ? "" : Data.readDepartment(chfileRoot, login.account, login.userName),
      logins,
      bridge: bridgeFor(chfileRoot, settings.value.bridgePath).status(),
      knowledge,
      style,
    }
    return current
  }

  /** 方法里统一用这个：先确保 state 已读盘，再返回它。 */
  const ready = async () => (current.profile === null ? load() : current)

  const save = async (patch: ProfilePatch): Promise<Snapshot> => {
    const base: HytimProfile = (await ready()).profile ?? defaultProfile(current.account?.account ?? "")
    const saved = await Data.writeProfile(dataDir, mergeProfile(base, patch))
    current = { ...current, profile: saved }
    // 账号或知识路径可能改动，重读一次把派生字段（部门、计数、风格摘要）一起刷新。
    return load()
  }

  provider = ctx.provide(HytimIpc, {
    state: () => current,

    async patch(input) {
      const next = await save(input)
      report()
      return next
    },

    async refresh() {
      const next = await load()
      report()
      return next
    },

    async setLocation(input) {
      settings.set({
        chfileRoot: input.chfileRoot ?? settings.value.chfileRoot,
        bridgePath: input.bridgePath ?? settings.value.bridgePath,
      })
      const next = await load()
      report()
      return next
    },

    async selectAccount(input) {
      const next = await save({ account: input.account })
      report()
      return next
    },

    async bridge(input) {
      const snapshot = await ready()
      const bridge = bridgeFor(snapshot.chfileRoot, snapshot.bridgePath)
      if (input.action === "stop") {
        await bridge.stop()
        runtime = undefined
        current = { ...current, bridge: bridge.status() }
        report()
        return current.bridge
      }
      // 启动失败不抛给窗口：设置页要看的是失败原因，不是异常。
      const status: SupervisorStatus = await bridge.client().then(
        () => bridge.status(),
        (cause: unknown) => ({
          ...bridge.status(),
          state: "failed" as const,
          lastError: cause instanceof Error ? cause.message : String(cause),
        }),
      )
      current = { ...current, bridge: status }
      report()
      return status
    },

    async people(input) {
      const snapshot = await ready()
      const account = snapshot.account?.account ?? snapshot.profile?.account ?? ""
      if (account.length === 0) return []
      return Data.searchPeople(snapshot.chfileRoot, account, input.query, input.limit)
    },

    async restyle() {
      const snapshot = await ready()
      const login = snapshot.account
      if (login === null) return { summary: snapshot.style.summary, updatedAt: snapshot.style.updatedAt }
      const result = await Data.restyle(dataDir, snapshot.chfileRoot, login.account, login.userName)
      current = { ...current, style: result }
      report()
      return result
    },

    async clearLearning() {
      const snapshot = await ready()
      const account = snapshot.account?.account ?? snapshot.profile?.account ?? ""
      const result = await Data.clearLearning(dataDir, account)
      current = {
        ...current,
        knowledge: { entries: 0, updatedAt: "" },
        style: { summary: "", updatedAt: "" },
      }
      report()
      return result
    },

    async trial() {
      const snapshot = await ready()
      const account = snapshot.account?.account ?? snapshot.profile?.account ?? ""
      if (account.length === 0) return { messages: 0, sessions: 0, lines: [] }
      return Data.readTrial(snapshot.chfileRoot, account)
    },
  })

  // 首次订阅前把真实状态读出来；窗口先拿到 profile 为 null 的快照，随后被这次推送替换。
  void load()
    .then(report)
    .catch((cause: unknown) => {
      current = { ...current, error: cause instanceof Error ? cause.message : String(cause) }
      report()
    })

  ctx.onCleanup(() => void runtime?.bridge.stop())

  return provider
}

export { HytimIpc }
