export * as SubagentTool from "./subagent.js"

import { ToolFailure } from "@vulkara/ai/effect"
import type { Context } from "@vulkara/vkx/effect/plugin"
import type { SessionHooks } from "@vulkara/vkx/effect/session"
import { Effect, Predicate, Schema } from "effect"
import { Agent } from "../../agent.js"
import { Config } from "../../config.js"
import { Job } from "../../job.js"
import { Model } from "../../model.js"
import { Permission } from "../../permission.js"
import { Session } from "../../session.js"
import { SessionSchema } from "../../session/schema.js"
import { SubagentCompletion } from "../../session/subagent-completion.js"
import { SubagentJob } from "../../session/subagent-job.js"

export const name = "subagent"

const backgroundResult = (sessionID: SessionSchema.ID) => ({
  sessionID,
  status: "running" as const,
  output: [
    `子 agent 正在后台工作（sessionID：${sessionID}）。它完成时你会自动收到通知。`,
    "不要休眠、轮询进度、向子 agent 询问状态，或重复它的工作；避免处理它正在使用的文件和主题。",
    "处理不重叠的任务，或者简短告知用户你启动了子 agent，然后结束回复。",
    "它运行期间如需发送后续消息或更改指令，用此 sessionID 再次调用 subagent。",
  ].join("\n"),
})

export const Input = Schema.Struct({
  agent: Schema.String.annotate({
    description:
      "用于此任务的专用 agent 类型。如果用户要求的子 agent 名称不在可用子 agent 之列，他们多半指的是一个模型：选择一个合适的 agent，并通过 model 参数传入该模型名。",
  }),
  description: Schema.String.annotate({ description: "任务的简短标签（3-5 个词），显示给用户" }),
  prompt: Schema.String.annotate({ description: "子 agent 要执行的任务" }),
  model: Schema.optionalKey(Schema.String).annotate({
    description:
      '除非用户明确要求某个模型或 variant，否则绝不要设置此项。它必须是聊天模型；图片模型和决策模型无法运行子 agent。值的格式为 "providerID/modelID"，或 "providerID/modelID#variant" 以包含 variant。不要猜测 ID：用 models 工具查找，先过滤到你自己的 provider。',
  }),
  sessionID: Schema.optionalKey(SessionSchema.ID).annotate({
    description: "向现有子 agent 发送后续消息（运行中或已结束均可）。省略则启动一个新子 agent。",
  }),
  background: Schema.optionalKey(Schema.Boolean).annotate({
    description:
      "在后台运行子 agent 并立即返回。它完成时你会收到通知。不要休眠、轮询或主动检查进度。",
  }),
})

export const Output = Schema.Struct({
  sessionID: SessionSchema.ID,
  status: Schema.Literals(["completed", "running"]),
  output: Schema.String,
})
export const description = [
  "在子会话中启动一个 agent 来执行指定任务。",
  "输出包含一个 sessionID，你可以稍后传回以继续与该子 agent 的特定对话。",
  "新的子会话从全新上下文开始，因此不传 sessionID 时请包含所有相关上下文和指令。",
  "前台模式（默认）会运行子 agent 直到完成并返回其最终回复。",
  "后台模式（background=true）会异步启动并立即返回；完成时你会收到通知。",
  "只把后台模式用于独立工作，即你可以在别处继续时同时运行的工作。",
  "要纠正已经跑偏的子 agent，把它的 sessionID 传给 `send`；不要另起一个子 agent 替代它。",
].join("\n")

export const Plugin = {
  id: "vulkara.tool.subagent",
  effect: Effect.fn("SubagentTool.Plugin")(function* (ctx: Context) {
    const sessions = yield* Session.Service
    const jobs = yield* Job.Service
    const agents = yield* Agent.Service
    const config = yield* Config.Service
    const permission = yield* Permission.Service
    const models = yield* Model.Service
    const subagents = yield* SubagentJob.Service

    const resolveModel = Effect.fn("SubagentTool.resolveModel")(function* (input: string) {
      const ref = yield* Effect.try({
        try: () => Model.Ref.parse(input),
        catch: () =>
          new ToolFailure({
            message: `无效的模型 "${input}"。请使用 "providerID/modelID" 或 "providerID/modelID#variant"。`,
          }),
      })
      const model = (yield* models.available()).find(
        (model) => model.providerID === ref.providerID && model.id === ref.id,
      )
      if (model === undefined) {
        const other = (yield* models.available(["image", "decision"])).find(
          (model) => model.providerID === ref.providerID && model.id === ref.id,
        )
        return yield* new ToolFailure({
          message: other
            ? `模型 "${ref.providerID}/${ref.id}" 是${other.type === "image" ? "图片" : "决策"}模型；子 agent 需要聊天模型。请用 models 工具查找。`
            : `模型 "${ref.providerID}/${ref.id}" 不可用。请用 models 工具查看可用模型。`,
        })
      }
      if (ref.variant !== undefined && !model.variants.some((variant) => variant.id === ref.variant))
        return yield* new ToolFailure({
          message:
            model.variants.length === 0
              ? `模型 "${ref.providerID}/${ref.id}" 没有 variant。请省略 variant。`
              : `variant "${ref.variant}" 不适用于 "${ref.providerID}/${ref.id}"。可用：${model.variants.map((variant) => variant.id).join("、")}。`,
        })
      return ref
    })

    yield* ctx.tool
      .transform((editor) =>
        editor.add({
          name,
          icon: "tool-subagent",
          options: { codemode: false },
          description,
          input: Input,
          output: Output,
          execute: (input, context) =>
            Effect.gen(function* () {
              const parent = yield* sessions
                .get(context.sessionID)
                .pipe(
                  Effect.mapError(
                    (error) => new ToolFailure({ message: `父会话未找到：${context.sessionID}`, error }),
                  ),
                )
              let current = parent
              let depth = 0
              while (current.parentID) {
                depth++
                current = yield* sessions
                  .get(current.parentID)
                  .pipe(
                    Effect.mapError(
                      (error) => new ToolFailure({ message: `父会话未找到：${current.parentID}`, error }),
                    ),
                  )
              }
              const limit = Config.latest(yield* config.entries(), "experimental")?.subagent_depth ?? 1
              if (depth >= limit)
                return yield* new ToolFailure({
                  message: `已达到子 agent 深度上限（${limit}）。如需允许嵌套子 agent，请增大 "experimental.subagent_depth"。`,
                })
              const agent = yield* agents.resolve(input.agent)
              if (agent === undefined) return yield* new ToolFailure({ message: `未知 agent：${input.agent}` })
              if (agent.mode === "primary")
                return yield* new ToolFailure({ message: `agent ${input.agent} 不能作为子 agent 运行` })
              yield* permission
                .assert({
                  action: name,
                  resources: [agent.id],
                  save: [agent.id],
                  ...Permission.invocation(context),
                })
                .pipe(Effect.mapError((error) => new ToolFailure({ message: `子 agent 被拒绝：${agent.id}`, error })))

              const existing =
                input.sessionID === undefined
                  ? undefined
                  : yield* sessions
                      .get(input.sessionID)
                      .pipe(
                        Effect.mapError(
                          (error) =>
                            new ToolFailure({ message: `子 agent 会话未找到：${input.sessionID}`, error }),
                        ),
                      )
              if (existing !== undefined && (existing.parentID !== context.sessionID || !existing.subagent))
                return yield* new ToolFailure({
                  message: `会话 ${existing.id} 不是当前会话的子 agent`,
                })
              const override = input.model === undefined ? undefined : yield* resolveModel(input.model)
              // Continuing with a different agent switches the child, mirroring create semantics
              // where an explicit model wins over the agent's configured model, which wins over the inherited one.
              if (existing !== undefined) {
                const switched = existing.agent !== agent.id
                const model = override ?? (switched ? agent.model : undefined)
                yield* Effect.all([
                  switched ? sessions.switchAgent({ sessionID: existing.id, agent: agent.id }) : Effect.void,
                  model === undefined ? Effect.void : sessions.switchModel({ sessionID: existing.id, model }),
                ]).pipe(
                  Effect.mapError(
                    (error) => new ToolFailure({ message: `切换子 agent 会话失败：${existing.id}`, error }),
                  ),
                )
              }

              const model = override ?? agent.model ?? parent.model
              const child =
                existing ??
                (yield* sessions
                  .create({
                    parentID: context.sessionID,
                    subagent: true,
                    title: input.description,
                    agent: agent.id,
                    model,
                  })
                  .pipe(
                    Effect.mapError(
                      (error) => new ToolFailure({ message: `父会话未找到：${context.sessionID}`, error }),
                    ),
                  ))

              const background = input.background === true
              yield* context.progress({ sessionID: child.id, status: "running" })

              // Standard prompt admission outside the job: Job.start joining a running child skips
              // its run effect, and the default wake starts an idle child or steers a running one.
              yield* sessions
                .prompt({
                  sessionID: child.id,
                  text:
                    existing === undefined
                      ? ["你是由另一个会话创建的子 agent。", input.prompt].join("\n")
                      : input.prompt,
                  ...(background && existing === undefined ? { resume: false } : {}),
                })
                .pipe(
                  Effect.mapError(
                    (error) => new ToolFailure({ message: `向子 agent 发送提示失败：${child.id}`, error }),
                  ),
                )

              const recovery = {
                kind: "subagent" as const,
                parentSessionID: context.sessionID,
                childSessionID: child.id,
                agent: agent.name,
                description: input.description,
              }
              yield* subagents.start(recovery)

              if (background) {
                yield* subagents.background(recovery)
                return backgroundResult(child.id)
              }

              const result = yield* jobs.block({ id: child.id, sessionID: context.sessionID }).pipe(
                Effect.onInterrupt(() =>
                  Effect.all([sessions.interrupt(child.id), jobs.cancel(child.id)], {
                    discard: true,
                  }),
                ),
              )
              if (result?.type === "backgrounded") {
                yield* subagents.notify(recovery, result.info.started_at)
                return backgroundResult(child.id)
              }
              // Failure surfaces keep the sessionID visible so the model can continue the child.
              if (result?.info.status === "error")
                return yield* new ToolFailure({
                  message: `子 agent 失败（sessionID：${child.id}）：${result.info.error ?? "未知错误"}`,
                })
              if (result?.info.status === "cancelled")
                return yield* new ToolFailure({ message: `子 agent 已取消（sessionID：${child.id}）` })
              return {
                sessionID: child.id,
                status: "completed" as const,
                output: result?.info.output ?? SubagentCompletion.NO_TEXT,
              }
            }).pipe(
              Effect.map((output) => ({
                output,
                content:
                  output.status === "completed"
                    ? `<subagent sessionID="${output.sessionID}" state="completed">\n${output.output}\n</subagent>`
                    : output.output,
                metadata: { sessionID: output.sessionID, status: output.status },
              })),
            ),
        }),
      )
      .pipe(Effect.orDie)

    yield* ctx.tool.hook("execute.before", (event) =>
      Effect.sync(() => {
        if (event.tool !== name || !Predicate.isObject(event.input)) return
        if (event.input.model !== "" && event.input.sessionID !== "") return
        const input = { ...event.input }
        if (input.model === "") delete input.model
        if (input.sessionID === "") delete input.sessionID
        event.input = input
      }),
    )

    const hook = (event: SessionHooks["context"]) =>
      Effect.gen(function* () {
        const tool = event.tools[name]
        if (!tool) return
        const selected = yield* agents.resolve(event.agent)
        if (!selected) return
        const available = (yield* agents.list())
          .filter(
            (agent) =>
              agent.mode !== "primary" &&
              !agent.hidden &&
              Permission.evaluate(name, agent.id, selected.permissions).effect !== "deny",
          )
          .toSorted((a, b) => a.id.localeCompare(b.id))
        if (available.length === 0) return
        tool.description = [
          tool.description,
          "",
          "可用的子 agent：",
          ...available.map(
            (agent) =>
              `- ${agent.id}：${agent.description ?? "仅在明确要求时才应调用此子 agent。"}`,
          ),
        ].join("\n")
      })
    yield* ctx.session.hook("context", hook)
    yield* ctx.session.hook("compaction", hook)
    yield* ctx.session.hook("generate", hook)
  }),
}
