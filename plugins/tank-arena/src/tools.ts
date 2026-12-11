/**
 * 角色会话用的两个工具：跑真实引擎、提交脚本。
 *
 * 工具对所有会话可见（默认 Agent 权限是 `*`），所以先按 sessionID 反查角色目录；
 * 不是角色会话的调用直接拒绝，免得用户在别的会话里误改角色。
 */
import type { ToolEditor } from "@vulkara/vix/promise/tool"
import type { Verdict } from "./validate.js"
import { optional } from "@vulkara/schema/schema"
import { Tool } from "@vulkara/schema/tool"
import { Schema } from "effect"
import * as store from "./store.js"
import { describeSimulation, simulate } from "./simulate.js"
import { check } from "./validate.js"

export interface Runtime {
  /** 插件自己的数据目录。 */
  readonly data: string
  /** 按会话反查角色；不是角色会话时返回 undefined。 */
  readonly character: (sessionID: string) => Promise<store.Meta | undefined>
  /** 把验收结果写回 meta 并通知页面。 */
  readonly settle: (meta: store.Meta, verdict: Verdict) => Promise<void>
}

const options = { namespace: "tank-arena", permission: "tank-arena", codemode: true } as const

const SimulateInput = Schema.Struct({
  opponents: optional(Schema.Number).annotate({
    description: "演示对手数量，1 到 7，默认 7。角色固定占 0 号位。",
  }),
  seconds: optional(Schema.Number).annotate({
    description: "只跑这么多秒（引擎时间）并返回当时的进度；不传就跑完整届。",
  }),
  seed: optional(Schema.Number).annotate({
    description: "随机种子。同一份脚本同一个种子，结果完全一致。",
  }),
})

const EmptyInput = Schema.Struct({})

export function register(editor: ToolEditor, runtime: Runtime) {
  editor.namespace({
    name: "tank-arena",
    description: "TankArena 参赛工具：用真实引擎模拟当前角色的 script.js，并把它提交进名单。",
  })

  editor.add({
    name: "simulate",
    description:
      "用真实引擎把当前角色的 script.js 放进淘汰赛跑一遍：默认跑满整届，传 seconds 只跑限时并返回当时进度。返回每场用时、是否存活、命中、被命中、自伤、撞车、脚本错误和最终名次；脚本报错会立刻中止并给出原因。",
    input: SimulateInput,
    options,
    execute: async (input, context) => {
      const meta = await requireCharacter(runtime, context.sessionID)
      const source = await store.readSource(runtime.data, meta.id)
      if (source === undefined) {
        throw new Tool.Error({ message: "还没有 script.js：先把脚本写进角色目录。" })
      }
      const result = simulate({
        source,
        opponents: input.opponents,
        seconds: input.seconds,
        seed: input.seed,
      })
      return { content: describeSimulation(result), metadata: { ok: result.ok } }
    },
  })

  editor.add({
    name: "publish",
    description:
      "提交当前角色的 script.js：先做语法检查和 30 帧空跑，通过后角色进入竞技场名单；不通过会返回具体原因，角色保持未就绪。",
    input: EmptyInput,
    options,
    execute: async (_input, context) => {
      const meta = await requireCharacter(runtime, context.sessionID)
      const verdict = await check(await store.readSource(runtime.data, meta.id) ?? "")
      await runtime.settle(meta, verdict)
      if (!verdict.ok) {
        const reason = verdict.detail || "脚本不符合要求"
        throw new Tool.Error({ message: `脚本没有通过检查（${verdict.kind}）：${reason}` })
      }
      return { content: `已发布：${meta.name} 进入竞技场名单。`, metadata: { ok: true } }
    },
  })
}

async function requireCharacter(runtime: Runtime, sessionID: string) {
  const meta = await runtime.character(sessionID)
  if (meta) return meta
  throw new Tool.Error({
    message: "这个会话不是角色会话，tank-arena 工具只在创建角色时打开的会话里可用。",
  })
}
