/**
 * 给模型用的三个工具。它们和页面共用同一个 Service，所以工具跑完的每一步，页面也看得到。
 * 工具只解释结果，不做判断：判断全在模板与档案里。
 */
export * as ItsmTools from "./tools.js"

import type { ToolEditor } from "@vulkara/vix/promise/tool"
import { Schema } from "effect"
import { Itsm } from "./rpc.js"
import type { Service } from "./service.js"

const text = (description: string) => Schema.String.annotate({ description })

const StartInput = Schema.Struct({
  template: text("流程模板的 id，来自 itsm.templates。"),
  profile: text("个人档案的 id。不同人各有一份，里面是账号、默认选项与资源关键词。"),
  title: text("这一单的工单标题，用用户这句话里的原话，不要改写。"),
  keywords: Schema.Array(text("资源名称要包含的关键词，多个之间是「或」。")).annotate({
    description: "本次要申请的堡垒机资源关键词。",
  }),
})

const TemplatesOutput = Schema.Struct({ templates: Schema.Array(Itsm.Template) })
const RunsOutput = Schema.Struct({ runs: Schema.Array(Itsm.Run) })

export function register(editor: ToolEditor, service: Service) {
  editor.namespace({
    name: "itsm",
    description:
      "Fill a 长虹 ITSM ticket from a process template, a personal profile and this request. The engine replays the template deterministically in the local Chrome; it never decides anything on its own. A run that finishes leaves the supplement stage filled in but not submitted.",
  })

  editor.add({
    name: "templates",
    description:
      "List the process templates and personal profiles on this machine. A template says which stages and steps the engine runs; a profile carries the person's account, default answers and resource keywords. Use this before itsm.run.",
    input: Schema.Struct({}),
    output: TemplatesOutput,
    options: { namespace: "itsm", permission: "itsm", codemode: true },
    execute: async () => {
      const snapshot = await service.snapshot()
      return {
        output: { templates: snapshot.templates },
        content: describeCatalog(snapshot.templates, snapshot.profiles),
      }
    },
  })

  editor.add({
    name: "run",
    description:
      "Start one ticket and wait for it to finish. It creates the ticket, submits it, then opens the supplement stage and fills the account table, stopping before submit. Returns the per-step record; a needs_human status stops the run and carries a message to relay to the user. Never retry a locator failure; a page failure can be retried once after the user checks Chrome.",
    input: StartInput,
    output: Itsm.Run,
    options: { namespace: "itsm", permission: "itsm", codemode: true },
    execute: async (input) => {
      // 工具没有界面可弹缺参数框：关键词空着就让模型补，别把整张资源表关联进来。
      if (input.keywords.every((keyword) => keyword.trim() === ""))
        throw new Error("itsm.run 需要至少一个资源关键词；先问用户要关联哪些资源。")
      const started = await service.start(input)
      const record = await service.wait(started.id)
      return { output: record, content: describeRun(record) }
    },
  })

  editor.add({
    name: "runs",
    description: "Read the most recent ticket runs: status, order id, timing and the step that stopped.",
    input: Schema.Struct({}),
    output: RunsOutput,
    options: { namespace: "itsm", permission: "itsm", codemode: true },
    execute: async () => {
      const snapshot = await service.snapshot()
      return { output: { runs: snapshot.runs.slice(0, 5) }, content: snapshot.runs.map(describeRun).join("\n\n") }
    },
  })
}

function describeCatalog(templates: readonly Itsm.Template[], profiles: readonly Itsm.Profile[]) {
  const lines = [
    `模板 ${templates.length} 个：`,
    ...templates.map(
      (template) => `- ${template.id}（${template.name}）：${template.stages.map((stage) => stage.name).join(" → ")}`,
    ),
    `档案 ${profiles.length} 个：`,
    ...profiles.map(
      (profile) =>
        `- ${profile.id}：${profile.name}（${profile.staffId}）资源关键词 ${profile.keywords.join("、") || "未设置"}`,
    ),
  ]
  return lines.join("\n")
}

function describeRun(record: Itsm.Run) {
  const status =
    record.status === "done"
      ? record.order === undefined
        ? "已完成，停在提交前"
        : `已完成，工单 ${record.order}，停在补充信息提交前`
      : record.status === "running"
        ? "进行中"
        : record.status === "needs_human"
          ? `需要人工介入：${record.needs?.message ?? record.needs?.code ?? ""}`
          : `失败：${record.error ?? "未知原因"}`
  const steps = record.steps.map((step) => {
    const time = step.ms === undefined ? "" : `（${(step.ms / 1000).toFixed(1)}s）`
    return `- ${step.name}${time} ${step.status}${detailOf(step.detail)}`
  })
  return [`${record.title ?? record.template} · ${status}`, ...steps].join("\n")
}

function detailOf(detail: unknown) {
  if (typeof detail !== "object" || detail === null) return ""
  const value = detail as Record<string, unknown>
  if (typeof value.filled === "number" && typeof value.total === "number") {
    const deleted = Array.isArray(value.deleted) ? value.deleted.length : 0
    return `：填 ${value.filled} / 共 ${value.total} 行，删掉 ${deleted} 行`
  }
  if (typeof value.filtered === "string" && typeof value.filled === "string") {
    return `：关联 ${value.filled} / 共 ${value.filtered} 条`
  }
  if (typeof value.order === "string") return `：${value.order}`
  if (typeof value.size === "string")
    return `：${value.size}${typeof value.total === "string" ? `，共 ${value.total} 条` : ""}`
  return ""
}
