/**
 * 服务端：每个角色是插件数据目录下的一个文件夹，`meta.json` 存身份与状态，`script.js` 由角色的 Agent 会话直接写。
 *
 * 创建角色就是创建一个真正的会话：页面立刻能打开它，看模型写脚本、跑模拟、提交。
 * 会话空闲时自动验收一次，所以即使模型忘了调用 tank-arena_publish，有效脚本也会发布。
 */
import { Plugin } from "@vulkara/vix"
import type { Context } from "@vulkara/vix/promise/plugin"
import type { RpcRegistration } from "@vulkara/vix/promise/rpc"
import type { Manifest } from "@vulkara/schema/plugin-manifest"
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
    for (const meta of await store.list(data)) sessions.set(meta.sessionID, meta.id)

    let registration: RpcRegistration<typeof TankArena.Definition> | undefined

    const changed = async () => {
      if (!registration) return
      try {
        await registration.events.emit("changed", await snapshot())
      } catch {
        // 没有页面在听：事件发不出去不影响角色本身。
      }
    }

    const settle = async (meta: store.Meta, verdict: Verdict) => {
      const next: store.Meta = verdict.ok
        ? { ...meta, state: "ready" }
        : { ...meta, state: "failed", failure: { kind: verdict.kind, detail: verdict.detail } }
      // 验收会剥掉模型偶尔包上的代码围栏；写回正文，比赛编译的才是同一份东西。
      if (verdict.ok) await store.writeSource(data, meta.id, verdict.source)
      await store.write(data, next)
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

    const tools = await ctx.tool.transform((editor) => register(editor, { data, character: characterOf, settle }))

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
          // 会话必须属于一个 Project；插件数据目录不是用户项目，直到这里显式注册。
          await ctx.experimental.project.create({ directory: AbsolutePath.make(directory) })
          const session = await ctx.session.create({
            title: taken,
            model: { providerID: input.providerID, id: input.modelID },
            location: { directory: AbsolutePath.make(directory) },
            metadata: { tankArenaCharacter: id },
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
          settle(meta, { ok: false, kind: "provider", detail: describe(cause) }),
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
          settle(running, { ok: false, kind: "provider", detail: describe(cause) }),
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

    const idle = await ctx.session.hook("experimental.idle", async ({ sessionID }) => {
      const meta = await characterOf(String(sessionID))
      if (!meta) return
      const verdict = await check((await store.readSource(data, meta.id)) ?? "")
      await settle(meta, verdict)
    })

    async function startCharacter(meta: store.Meta) {
      await ctx.session.prompt({ sessionID: meta.sessionID, text: instructions(meta) })
    }

    async function resume(meta: store.Meta, reason: string) {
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
      })
      const sessionID = String(session.id)
      sessions.delete(meta.sessionID)
      sessions.set(sessionID, meta.id)
      const next: store.Meta = { ...meta, sessionID, state: "running", failure: undefined }
      await store.write(data, next)
      await ctx.session.prompt({ sessionID, text: instructions(next) })
    }

    return async () => {
      await idle.dispose()
      await tools.dispose()
    }
  },
})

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
