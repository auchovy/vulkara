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
import { describeEvaluation, evaluate } from "./simulate.js"
import { check } from "./validate.js"

export interface Runtime {
  /** 插件自己的数据目录。 */
  readonly data: string
  /** 按会话反查角色；不是角色会话时返回 undefined。 */
  readonly character: (sessionID: string) => Promise<store.Meta | undefined>
  /** 验收通过时把角色发布进名单并通知页面；没通过什么也不做。 */
  readonly accept: (meta: store.Meta, verdict: Verdict) => Promise<void>
}

const options = { namespace: "tank-arena", permission: "tank-arena", codemode: true } as const

const SimulateInput = Schema.Struct({
  scenarios: optional(Schema.Array(Schema.Literals(["duel", "squad", "full"]))).annotate({
    description: "评测场景：duel 决斗（1 名对手）、squad 小组（3 名）、full 整届（7 名）。不传就三个全跑。",
  }),
  seeds: optional(Schema.Number).annotate({
    description: "用前几组固定种子，1 到 8，默认 4。所有模型用同一组种子，结果才可比。",
  }),
  seconds: optional(Schema.Number).annotate({
    description: "每个种子只跑这么多秒（引擎时间）并返回当时的进度；不传就跑完整届。",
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
      "用真实引擎按固定种子评测当前角色的 script.js：每个场景（决斗、小组、整届）跑前几组种子，返回夺冠数、平均名次、晋级、命中率、自伤率、每场被命中与撞车、脚本错误。脚本报错会立刻中止该种子并给出原因。",
    input: SimulateInput,
    options,
    execute: async (input, context) => {
      const meta = await requireCharacter(runtime, context.sessionID)
      const source = await store.readSource(runtime.data, meta.id)
      if (source === undefined) {
        throw new Tool.Error({ message: "当前角色没有可运行的脚本。" })
      }
      const evaluations = evaluate({
        source,
        scenarios: input.scenarios ?? ["duel", "squad", "full"],
        seeds: input.seeds,
        seconds: input.seconds,
      })
      const failed = evaluations.some((evaluation) => evaluation.runs.some((run) => !run.result.ok))
      return { content: describeEvaluation(evaluations), metadata: { ok: !failed } }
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
      await runtime.accept(meta, verdict)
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
