/**
 * 服务端：生成脚本、验收、保存角色。页面只读快照、发起创建，进度靠 `changed` 事件推回去。
 *
 * 生成是异步任务：`create` 立刻返回 job id，模型在后台写；写完先验收再落盘，
 * 失败的任务留在内存里，带着原因等人重试或删掉。
 */
import { Plugin } from "@vulkara/vix"
import type { Context } from "@vulkara/vix/promise/plugin"
import type { RpcRegistration } from "@vulkara/vix/promise/rpc"
import type { Manifest } from "@vulkara/schema/plugin-manifest"
import { join } from "node:path"
import { TankArena } from "../src/rpc.js"
import { PROMPT } from "../src/prompt.js"
import * as store from "../src/store.js"
import { check } from "../src/validate.js"

const manifest = (await Bun.file(join(import.meta.dir, "..", "METAINF")).json()) as Manifest

/** 单次生成的硬上限：模型写 100 行脚本通常几十秒，超过三分钟就别等了。 */
const GENERATE_TIMEOUT_MS = 180_000

/**
 * 值得自动重写的失败：脚本本身的问题。模型/超时属于调用失败，重试没有意义。
 * 自动修一次能挡住大部分「调用了一个不存在的 api」这类机械错误。
 */
const REPAIRABLE = new Set(["structure", "syntax", "runtime", "format", "empty"])

interface Entry {
  job: TankArena.Job
  controller: AbortController
}

export default Plugin.define({
  id: manifest.id,
  display: {
    name: manifest.display.name,
    description: manifest.display.description,
    author: manifest.display.author,
    icon: manifest.display.icon,
  },
  async activate(ctx) {
    const characters = await store.load(ctx.storage)
    const jobs = new Map<string, Entry>()
    let registration: RpcRegistration<typeof TankArena.Definition> | undefined

    const snapshot = (): TankArena.Snapshot => ({
      time: Date.now(),
      characters: characters.slice(),
      jobs: [...jobs.values()].map((entry) => entry.job),
      max: store.max,
    })

    const publish = () => {
      void registration?.events.emit("changed", snapshot()).catch(() => undefined)
    }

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
        if (characters.length + jobs.size >= store.max) return { failure: failure("full") }

        const model = await resolve(ctx, input.providerID, input.modelID)
        if (!model) return { failure: failure("model") }

        const taken = name || model.label
        if (characters.some((character) => same(character.name, taken)) || [...jobs.values()].some((entry) => same(entry.job.name, taken))) {
          return { failure: failure("duplicate", taken) }
        }

        const entry: Entry = {
          job: {
            id: crypto.randomUUID(),
            name: taken,
            providerID: input.providerID,
            modelID: input.modelID,
            modelLabel: model.label,
            state: "writing",
            startedAt: Date.now(),
          },
          controller: new AbortController(),
        }
        jobs.set(entry.job.id, entry)
        publish()
        void generate(entry)
        return { id: entry.job.id }
      },
      retry: async ({ id }) => {
        const entry = jobs.get(id)
        if (!entry || entry.job.state !== "failed") return {}
        const { id: jobID, name, providerID, modelID, modelLabel, startedAt } = entry.job
        entry.job = { id: jobID, name, providerID, modelID, modelLabel, state: "writing", startedAt }
        entry.controller = new AbortController()
        publish()
        void generate(entry)
        return {}
      },
      remove: async ({ id }) => {
        const entry = jobs.get(id)
        if (entry) {
          entry.controller.abort()
          jobs.delete(id)
        }
        const index = characters.findIndex((character) => character.id === id)
        if (index >= 0) {
          characters.splice(index, 1)
          // 删除已经生效；落盘失败只会在下次启动时把这个角色带回来，不再回头打扰用户。
          await store.save(ctx.storage, characters).catch(() => undefined)
        }
        publish()
        return {}
      },
    })

    function update(entry: Entry, state: TankArena.Job["state"], failure?: TankArena.Failure) {
      const job = entry.job
      entry.job = { id: job.id, name: job.name, providerID: job.providerID, modelID: job.modelID, modelLabel: job.modelLabel, state, startedAt: job.startedAt, ...(failure ? { failure } : {}) }
      publish()
    }

    async function generate(entry: Entry) {
      const job = entry.job
      const signal = AbortSignal.any([entry.controller.signal, AbortSignal.timeout(GENERATE_TIMEOUT_MS)])
      try {
        const draft = await ctx.experimental.generate.text(
          { prompt: PROMPT, model: { providerID: job.providerID, id: job.modelID } },
          { signal },
        )
        if (entry.controller.signal.aborted) return
        update(entry, "checking")

        let verdict = await check(draft.text)
        if (entry.controller.signal.aborted) return
        if (!verdict.ok && REPAIRABLE.has(verdict.kind)) {
          // 把失败原因写回提示词，让模型只修这一处；一次重写比让用户手动重试快得多。
          const reason = `原因（${verdict.kind}）：${verdict.detail || "脚本不符合要求"}`
          update(entry, "writing")
          const repaired = await ctx.experimental.generate.text(
            {
              prompt: `${PROMPT}\n\n# 上一次的脚本没通过自动检查\n${reason}\n请修正后重新输出完整脚本，只输出函数体。`,
              model: { providerID: job.providerID, id: job.modelID },
            },
            { signal },
          )
          if (entry.controller.signal.aborted) return
          update(entry, "checking")
          verdict = await check(repaired.text)
          if (entry.controller.signal.aborted) return
        }
        if (!verdict.ok) {
          update(entry, "failed", failure(verdict.kind, verdict.detail))
          return
        }

        const next: TankArena.Character[] = [
          ...characters,
          {
            id: crypto.randomUUID(),
            name: job.name,
            color: store.pickColor(characters),
            providerID: job.providerID,
            modelID: job.modelID,
            modelLabel: job.modelLabel,
            source: verdict.source,
            createdAt: Date.now(),
          },
        ]
        await store.save(ctx.storage, next)
        characters.splice(0, characters.length, ...next)
        jobs.delete(job.id)
        publish()
      } catch (cause) {
        if (entry.controller.signal.aborted) return
        const name = cause instanceof Error ? cause.name : ""
        // 调用失败不是「模型不在列表里」：提供商报错、额度、鉴权都要把原文带回去，否则用户只看到一句不可用。
        update(entry, "failed", failure(name === "TimeoutError" || name === "AbortError" ? "timeout" : "provider", describe(cause)))
      }
    }

    return () => {
      for (const entry of jobs.values()) entry.controller.abort()
      jobs.clear()
    }
  },
})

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
