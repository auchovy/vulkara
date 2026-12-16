/**
 * 给模型用的三个工具：列项目、读项目说明、在项目节点上执行命令。
 * 地址与令牌由设置页写入服务端配置/加密凭据，工具参数里永远没有令牌。
 */
import { optional } from "@vulkara/schema/schema"
import { Tool } from "@vulkara/schema/tool"
import type { ToolEditor } from "@vulkara/vkx/promise/tool"
import { Schema } from "effect"
import { exec, listProjects, projectPrompts, type ExecResponse, type Project } from "./client.js"
import { connectionOf, type Runtime } from "./settings.js"

const text = (description: string) => Schema.String.annotate({ description })

const ProjectId = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
  description: "项目 id，来自 ptyctl.projects。",
})

const ProjectsInput = Schema.Struct({})
const PromptsInput = Schema.Struct({ project: ProjectId })
const ExecInput = Schema.Struct({
  project: ProjectId,
  service: optional(Schema.String.check(Schema.isMaxLength(64))).annotate({
    description: "只在该服务的节点上执行；省略时覆盖项目全部节点。服务名见 ptyctl.prompts。",
  }),
  keys: optional(Schema.Array(Schema.String.check(Schema.isMaxLength(255))).check(Schema.isMaxLength(256))).annotate({
    description:
      "只在这些节点键上执行（形如 web01@10.0.0.7，必须属于该项目）。同时给出 service 时以 keys 为准。",
  }),
  command: text(
    "一行命令，最多 64 KiB，原样交给节点上的 pty，不拆分。例如 `df -h`、`ps -ef | grep java`、`tail -n 100 /var/log/app.log`。",
  ).check(Schema.isMaxLength(65_536)),
  timeout: optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).check(Schema.isLessThanOrEqualTo(3600)),
  ).annotate({
    description: "每台节点的超时秒数，1–3600，默认 300。超时只取消该节点上的命令，连接不断。",
  }),
})

const ProjectSchema = Schema.Struct({ id: Schema.Number, name: Schema.String })
const ProjectsOutput = Schema.Struct({ projects: Schema.Array(ProjectSchema) })
const PromptsOutput = Schema.Struct({ project: Schema.Number, markdown: Schema.String })
const ExecResultSchema = Schema.Struct({
  key: Schema.String,
  code: Schema.Number,
  output: Schema.String,
  truncated: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
})
const ExecOutput = Schema.Struct({
  project: Schema.Number,
  results: Schema.Array(ExecResultSchema),
})

export function register(editor: ToolEditor, runtime: Runtime) {
  editor.namespace({
    name: "ptyctl",
    description: "在已授权的服务器项目节点上执行命令。",
  })

  const options = { namespace: "ptyctl", permission: "ptyctl", codemode: true } as const

  editor.add({
    name: "projects",
    description: "列出当前令牌可访问的 ptyctl 项目（id 与名字）。",
    input: ProjectsInput,
    output: ProjectsOutput,
    options,
    execute: async (_input, context) =>
      invoke(async () => {
        const projects = await listProjects(await connectionOf(runtime), context.signal)
        return { output: { projects }, content: describeProjects(projects) }
      }),
  })

  editor.add({
    name: "prompts",
    description: "读取项目的 Markdown 说明：服务职责、服务名与各服务的节点键。",
    input: PromptsInput,
    output: PromptsOutput,
    options,
    execute: async (input, context) =>
      invoke(async () => {
        const markdown = await projectPrompts(await connectionOf(runtime), input.project, context.signal)
        return {
          output: { project: input.project, markdown },
          content: markdown.trim() ? markdown : `项目 #${input.project} 没有填写说明。`,
        }
      }),
  })

  editor.add({
    name: "exec",
    description: "在项目节点上执行一行命令。省略 service 和 keys 时覆盖项目全部节点；单节点失败写在 error 里。",
    input: ExecInput,
    output: ExecOutput,
    options,
    execute: async (input, context) =>
      invoke(async () => {
        const response = await exec(
          await connectionOf(runtime),
          {
            project: input.project,
            command: input.command,
            ...(input.service === undefined ? {} : { service: input.service }),
            ...(input.keys === undefined ? {} : { keys: input.keys }),
            ...(input.timeout === undefined ? {} : { timeout: input.timeout }),
          },
          context.signal,
        )
        return { output: response, content: describeExec(response) }
      }),
  })
}

async function invoke<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (cause) {
    if (cause instanceof Tool.Error) throw cause
    throw new Tool.Error({ message: cause instanceof Error ? cause.message : String(cause) })
  }
}

function describeProjects(projects: readonly Project[]) {
  if (projects.length === 0) return "当前令牌看不到任何项目。请确认 ptyctl 里的账号授权。"
  return [`共 ${projects.length} 个项目：`, ...projects.map((project) => `- #${project.id} ${project.name}`)].join("\n")
}

function describeExec(response: ExecResponse) {
  if (response.results.length === 0) return `项目 #${response.project} 没有可执行的节点。`
  const blocks = response.results.map((result) => {
    if (result.error !== null) return `${result.key} · 失败：${result.error}`
    const status = result.truncated ? `exit ${result.code}（输出已截断）` : `exit ${result.code}`
    const output = result.output.trimEnd()
    return output ? `${result.key} · ${status}\n${output}` : `${result.key} · ${status}`
  })
  return [`项目 #${response.project}，共 ${response.results.length} 个节点`, ...blocks].join("\n\n")
}
