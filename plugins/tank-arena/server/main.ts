/**
 * 服务端：每个角色是插件数据目录下的一个文件夹，`meta.json` 存身份与状态，`script.js` 由角色的 Agent 会话直接写。
 *
 * 创建角色就是创建一个真正的会话：页面立刻能打开它，看模型写脚本、跑模拟、提交。
 * 会话成功后空闲时验收一次，所以即使模型忘了调用 tank-arena_publish，有效脚本也会发布。
 * 会话失败或被中断时 idle 钩子不会跑，所以另外盯着执行终态，免得角色永远停在「正在创建」。
 */
import { Plugin } from "@vulkara/vix"
import type { Context } from "@vulkara/vix/promise/plugin"
import type { RpcRegistration } from "@vulkara/vix/promise/rpc"
import type { Manifest } from "@vulkara/schema/plugin-manifest"
import type { Permission } from "@vulkara/schema"
import { AbsolutePath } from "@vulkara/schema/schema"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { PROMPT } from "../src/prompt.js"
import { TankArena } from "../src/rpc.js"
import * as store from "../src/store.js"
import type { Verdict } from "../src/validate.js"
import { check } from "../src/validate.js"
import { register } from "../src/tools.js"

const manifest = (await Bun.file(join(import.meta.dir, "..", "METAINF")).json()) as Manifest

// 角色之间互相隔离：先全关，再只开写脚本要用的几项。
// 黑名单堵不完——shell、子代理、新建会话、读别人会话记录、会话迁移、浏览器控件都能越界；
// 白名单同时还关掉了 Code Mode，否则它能通过 vulkara.session_move 把工作目录挪到对手目录。
// external_directory 没有放行，所以 read/edit/glob/grep 用绝对路径或 .. 出目录一概被拒。
const ISOLATION: Permission.Ruleset = [
  { action: "*", resource: "*", effect: "deny" },
  { action: "read", resource: "*", effect: "allow" },
  // write 与 edit 共用这个动作名。
  { action: "edit", resource: "*", effect: "allow" },
  { action: "glob", resource: "*", effect: "allow" },
  { action: "grep", resource: "*", effect: "allow" },
  { action: "todowrite", resource: "*", effect: "allow" },
  // 插件工具按 options.permission 分组，两个工具共用这一个动作。
  { action: "tank-arena", resource: "*", effect: "allow" },
]

export default Plugin.define({
  id: manifest.id,
  display: {
    name: manifest.display.name,
    description: manifest.display.description,
    author: manifest.display.author,
    icon: manifest.display.icon,
  },
  async activate(ctx) {
    const data = ctx.paths.data
    // sessionID → 角色 id。空闲钩子每次都要查，遍历目录太贵；启动时从 meta.json 恢复。
    const sessions = new Map<string, string>()
    for (const meta of await store.list(data)) {
      sessions.set(meta.sessionID, meta.id)
      // 隔离规则上线前建的角色会话也要补上；会话已被删掉时忽略。
      await ctx.session
        .update({ sessionID: meta.sessionID, permissions: ISOLATION })
        .catch(() => undefined)
    }

    let registration: RpcRegistration<typeof TankArena.Definition> | undefined

    const changed = async () => {
      if (!registration) return
      try {
        await registration.events.emit("changed", await snapshot())
      } catch {
        // 没有页面在听：事件发不出去不影响角色本身。
      }
    }

    // 验收通过就发布；没通过只当模型还在写，页面不报错，等它下一次提交。
    const accept = async (meta: store.Meta, verdict: Verdict) => {
      if (!verdict.ok) return
      // 验收会剥掉模型偶尔包上的代码围栏；写回正文，比赛编译的才是同一份东西。
      await store.writeSource(data, meta.id, verdict.source)
      await store.write(data, { ...meta, state: "ready", failure: undefined })
      await changed()
    }

    // 只有模型回复失败才在页面报错。
    const fail = async (meta: store.Meta, reason: TankArena.Failure) => {
      await store.write(data, { ...meta, state: "failed", failure: reason })
      await changed()
    }

    const snapshot = async (): Promise<TankArena.Snapshot> => {
      const all = await store.list(data)
      return {
        time: Date.now(),
        characters: await Promise.all(
          all
            .filter((meta) => meta.state === "ready")
            .map(async (meta) => ({
              id: meta.id,
              name: meta.name,
              color: meta.color,
              providerID: meta.providerID,
              modelID: meta.modelID,
              modelLabel: meta.modelLabel,
              sessionID: meta.sessionID,
              source: (await store.readSource(data, meta.id)) ?? "",
              createdAt: meta.createdAt,
            })),
        ),
        jobs: all.flatMap((meta) =>
          meta.state === "ready"
            ? []
            : [
                {
                  id: meta.id,
                  name: meta.name,
                  providerID: meta.providerID,
                  modelID: meta.modelID,
                  modelLabel: meta.modelLabel,
                  state: meta.state,
                  sessionID: meta.sessionID,
                  startedAt: meta.createdAt,
                  ...(meta.failure ? { failure: meta.failure } : {}),
                },
              ],
        ),
        max: store.max,
      }
    }

    const characterOf = async (sessionID: string) => {
      const id = sessions.get(sessionID)
      return id === undefined ? undefined : store.read(data, id)
    }

    // 一路收尾交给事件，而不是等实验性 idle 钩子：失败、中断都不会触发那个钩子。
    const stopping = new AbortController()
    void watch().catch(() => undefined)
    void watchActivity().catch(() => undefined)

    // 看门狗：忙碌中连续 3 分钟没有任何输出就判定卡住，中断后发一条继续指令。
    // 工具调用期间（比如模拟跑几百秒）不算卡住，只看没有进行中的工具时的静默。
    const STALL_MS = 180_000
    const boot = Date.now()
    const activity = new Map<string, number>()
    const running = new Map<string, Set<string>>()
    // 看门狗自己发起的中断要留给它收尾，不能被当成用户中断去验收。
    const restarting = new Set<string>()
    const touch = (sessionID: string) => activity.set(sessionID, Date.now())
    const watchdog = setInterval(() => void stallCheck().catch(() => undefined), 30_000)

    async function watchActivity() {
      for await (const event of ctx.event.subscribe({
        types: [
          "session.step.started",
          "session.step.streamed",
          "session.step.ended",
          "session.step.failed",
          "session.text.delta",
          "session.tool.called",
          "session.tool.progress",
          "session.tool.success",
          "session.tool.failed",
        ],
        signal: stopping.signal,
      })) {
        const sessionID = String(event.data.sessionID)
        if (!sessions.has(sessionID)) continue
        touch(sessionID)
        if (event.type === "session.tool.called") {
          const calls = running.get(sessionID) ?? new Set<string>()
          running.set(sessionID, calls.add(event.data.id))
        }
        if (event.type === "session.tool.success" || event.type === "session.tool.failed")
          running.get(sessionID)?.delete(event.data.id)
      }
    }

    async function stallCheck() {
      const now = Date.now()
      for (const sessionID of sessions.keys()) {
        if (restarting.has(sessionID) || (running.get(sessionID)?.size ?? 0) > 0) continue
        if (now - (activity.get(sessionID) ?? boot) < STALL_MS) continue
        const session = await ctx.session.get({ sessionID }).then(
          (info) => info,
          () => undefined,
        )
        if (!session || !isBusy(session)) continue
        const meta = await characterOf(sessionID)
        if (!meta || meta.state !== "running") continue
        restarting.add(sessionID)
        const { interrupted } = await ctx.session.interrupt({ sessionID })
        // 没有执行可中断时不会有中断事件，标记要立刻撤掉，否则之后的真中断会被吞掉。
        if (!interrupted) restarting.delete(sessionID)
        await resume(meta, "上一次运行 3 分钟没有输出，已中断。")
      }
    }

    async function watch() {
      for await (const event of ctx.event.subscribe({
        types: ["session.execution.failed", "session.execution.interrupted"],
        signal: stopping.signal,
      })) {
        // 关机中断会被下次启动接管，superseded 之类的非用户中断留着让下一个回合收尾。
        if (event.type === "session.execution.interrupted" && event.data.reason !== "user") continue
        if (event.type === "session.execution.interrupted" && restarting.delete(String(event.data.sessionID))) continue
        const meta = await characterOf(String(event.data.sessionID))
        if (!meta || meta.state !== "running") continue
        const verdict = await check((await store.readSource(data, meta.id)) ?? "")
        if (verdict.ok) {
          await accept(meta, verdict)
          continue
        }
        // 只有回复失败才报错：页面看到模型自己的错误原文。用户中断只说明还没写完，按正常处理。
        if (event.type === "session.execution.failed")
          await fail(meta, { kind: "provider", detail: event.data.error.message })
      }
    }

    const tools = await ctx.tool.transform((editor) => register(editor, { data, character: characterOf, accept }))

    registration = await ctx.rpc.register(TankArena.Definition, {
      snapshot: async () => snapshot(),
      models: async () => {
        const [providers, models] = await Promise.all([
          ctx.provider.list(),
          ctx.model.list({ types: ["chat"] }),
        ])
        const names = new Map(providers.data.map((provider) => [provider.id, provider.name]))
        const seen = new Set<string>()
        return models.data
          .filter((model) => model.enabled && (model.type === undefined || model.type === "chat"))
          .flatMap((model) => {
            const key = `${model.providerID}\u0000${model.id}`
            if (seen.has(key)) return []
            seen.add(key)
            return [
              {
                providerID: model.providerID,
                modelID: model.id,
                name: `${names.get(model.providerID) ?? model.providerID}/${model.name}`,
              },
            ]
          })
          .sort((a, b) => a.name.localeCompare(b.name))
      },
      create: async (input) => {
        const name = input.name.trim()
        const all = await store.list(data)
        if (all.length >= store.max) return { failure: failure("full") }

        const model = await resolve(ctx, input.providerID, input.modelID)
        if (!model) return { failure: failure("model") }

        const taken = name || model.label
        if (all.some((meta) => same(meta.name, taken))) {
          return { failure: failure("duplicate", taken) }
        }

        const id = crypto.randomUUID()
        const directory = store.directory(data, id)
        await mkdir(directory, { recursive: true })

        let sessionID: string
        try {
          // session 表的 project_id 是外键，会话所在目录必须先有一行 Project；这个 Project 只进数据库，
          // 首页列表只看客户端自己的 usedProjectIDs，插件不会 touch 它，所以角色目录不会出现在首页。
          await ctx.experimental.project.create({ directory: AbsolutePath.make(directory) })
          const session = await ctx.session.create({
            title: taken,
            model: { providerID: input.providerID, id: input.modelID },
            location: { directory: AbsolutePath.make(directory) },
            metadata: { tankArenaCharacter: id },
            permissions: ISOLATION,
          })
          sessionID = String(session.id)
        } catch (cause) {
          await store.remove(data, id)
          return { failure: failure("provider", describe(cause)) }
        }

        const meta: store.Meta = {
          id,
          name: taken,
          color: store.pickColor(all),
          providerID: input.providerID,
          modelID: input.modelID,
          modelLabel: model.label,
          createdAt: Date.now(),
          sessionID,
          state: "running",
        }
        await store.write(data, meta)
        sessions.set(sessionID, id)
        await changed()

        // 起会话是后台工作：提示词投递失败只把角色标成失败，不阻塞页面。
        void startCharacter(meta).catch((cause: unknown) =>
          fail(meta, { kind: "provider", detail: describe(cause) }),
        )
        return { id, sessionID }
      },
      retry: async ({ id }) => {
        const meta = await store.read(data, id)
        if (!meta || meta.state === "ready") return {}
        const reason = meta.failure
          ? `上一次的脚本没有通过检查（${meta.failure.kind}：${meta.failure.detail ?? "原因未知"}）。`
          : "上一次没有留下可用的脚本。"
        const running: store.Meta = { ...meta, state: "running", failure: undefined }
        await store.write(data, running)
        await changed()
        void resume(running, reason).catch((cause: unknown) =>
          fail(running, { kind: "provider", detail: describe(cause) }),
        )
        return {}
      },
      remove: async ({ id }) => {
        const meta = await store.read(data, id)
        if (meta) {
          sessions.delete(meta.sessionID)
          // 先删会话：它会中断正在跑的回合，之后再动目录。
          await ctx.session.remove({ sessionID: meta.sessionID }).catch(() => undefined)
        }
        await store.remove(data, id)
        await changed()
        return {}
      },
    })

    // 模型一轮跑完却没写出可用脚本时不让卡片干等，让它接着改；次数有上限，避免空转烧额度。
    const MAX_CONTINUATIONS = 3
    const continuations = new Map<string, number>()
    const idle = await ctx.session.hook("experimental.idle", async ({ sessionID }) => {
      const meta = await characterOf(String(sessionID))
      if (!meta || meta.state !== "running") return
      const verdict = await check((await store.readSource(data, meta.id)) ?? "")
      if (verdict.ok) {
        continuations.delete(meta.id)
        await accept(meta, verdict)
        return
      }
      const count = (continuations.get(meta.id) ?? 0) + 1
      if (count > MAX_CONTINUATIONS) return
      continuations.set(meta.id, count)
      await resume(meta, "")
    })

    // 上一个进程里失败或中断的会话，重启后不会再发终态事件：按落盘的忙碌时间补一次验收。
    for (const meta of await store.list(data)) {
      if (meta.state !== "running") continue
      const session = await ctx.session.get({ sessionID: meta.sessionID }).then(
        (info) => info,
        () => undefined,
      )
      if (!session || !isBusy(session)) continue
      await accept(meta, await check((await store.readSource(data, meta.id)) ?? ""))
    }

    async function startCharacter(meta: store.Meta) {
      touch(meta.sessionID)
      await ctx.session.prompt({ sessionID: meta.sessionID, text: instructions(meta) })
    }

    async function resume(meta: store.Meta, reason: string) {
      touch(meta.sessionID)
      const alive = await ctx.session.get({ sessionID: meta.sessionID }).then(
        () => true,
        () => false,
      )
      if (alive) {
        await ctx.session.prompt({
          sessionID: meta.sessionID,
          text: `${reason}继续修改 script.js，改完用 tank-arena_publish 提交。`,
        })
        return
      }
      // 会话被删掉了：按同样的模型和目录补一个，角色还能继续。
      const session = await ctx.session.create({
        title: meta.name,
        model: { providerID: meta.providerID, id: meta.modelID },
        location: { directory: AbsolutePath.make(store.directory(data, meta.id)) },
        metadata: { tankArenaCharacter: meta.id },
        permissions: ISOLATION,
      })
      const sessionID = String(session.id)
      sessions.delete(meta.sessionID)
      sessions.set(sessionID, meta.id)
      const next: store.Meta = { ...meta, sessionID, state: "running", failure: undefined }
      await store.write(data, next)
      await ctx.session.prompt({ sessionID, text: instructions(next) })
    }

    return async () => {
      stopping.abort()
      clearInterval(watchdog)
      await idle.dispose()
      await tools.dispose()
    }
  },
})

// 与 Session.sessionStatus 同一条规则：只有比上一次结束更新的 busy 才算在跑。
function isBusy(session: { readonly time: { readonly busy?: number; readonly idle?: number } }) {
  return session.time.busy !== undefined && session.time.busy > (session.time.idle ?? 0)
}

function instructions(meta: store.Meta) {
  return `${PROMPT}

# 你的角色
名称：${meta.name}
工作目录就是这个角色目录。`
}

async function resolve(
  ctx: Context,
  providerID: string,
  modelID: string,
): Promise<{ label: string } | undefined> {
  const [providers, models] = await Promise.all([ctx.provider.list(), ctx.model.list({ types: ["chat"] })])
  const model = models.data.find(
    (candidate) =>
      candidate.providerID === providerID &&
      candidate.id === modelID &&
      candidate.enabled &&
      (candidate.type === undefined || candidate.type === "chat"),
  )
  if (!model) return undefined
  const provider = providers.data.find((candidate) => candidate.id === providerID)
  return { label: `${provider?.name ?? providerID}/${model.name}` }
}

function failure(kind: TankArena.Failure["kind"], detail?: string): TankArena.Failure {
  return detail ? { kind, detail } : { kind }
}

function same(a: string, b: string) {
  return a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase()
}

function describe(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause)
}
