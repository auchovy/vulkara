/**
 * ptyctl HTTP agent API 客户端：`GET /projects/list`、`GET /prompts`、`POST /exec`。
 * 令牌只放在 Authorization 头里，不出现在 URL、返回值或错误文案中。
 */
import { Option, Schema } from "effect"

export interface Connection {
  readonly host: string
  readonly token: string
}

export interface Project {
  readonly id: number
  readonly name: string
}

export interface ExecInput {
  readonly project: number
  readonly service?: string
  readonly keys?: readonly string[]
  readonly command: string
  readonly timeout?: number
}

export interface ExecResult {
  readonly key: string
  readonly code: number
  readonly output: string
  readonly truncated: boolean
  readonly error: string | null
}

export interface ExecResponse {
  readonly project: number
  readonly results: readonly ExecResult[]
}

const Project = Schema.Struct({ id: Schema.Number, name: Schema.String })
const ProjectList = Schema.Struct({ projects: Schema.Array(Project) })
const ExecResultSchema = Schema.Struct({
  key: Schema.String,
  code: Schema.Number,
  output: Schema.String,
  truncated: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
})
const ExecResponseSchema = Schema.Struct({
  project: Schema.Number,
  results: Schema.Array(ExecResultSchema),
})
const ErrorBody = Schema.Struct({ error: Schema.String })

const decodeProjects = Schema.decodeUnknownOption(Schema.fromJsonString(ProjectList))
const decodeExec = Schema.decodeUnknownOption(Schema.fromJsonString(ExecResponseSchema))
const decodeErrorBody = Schema.decodeUnknownOption(Schema.fromJsonString(ErrorBody))

export async function listProjects(connection: Connection, signal?: AbortSignal): Promise<readonly Project[]> {
  const response = await request(connection, "/projects/list", { method: "GET" }, signal)
  const text = await readText(response, connection, signal)
  const decoded = decodeProjects(text)
  if (Option.isNone(decoded)) throw new Error("ptyctl 返回了无法解析的项目列表。")
  return decoded.value.projects
}

export async function projectPrompts(connection: Connection, project: number, signal?: AbortSignal): Promise<string> {
  const response = await request(connection, `/prompts?id=${encodeURIComponent(String(project))}`, { method: "GET" }, signal)
  return await readText(response, connection, signal)
}

export async function exec(connection: Connection, input: ExecInput, signal?: AbortSignal): Promise<ExecResponse> {
  const body: Record<string, unknown> = {
    project: input.project,
    command: input.command,
  }
  if (input.service !== undefined) body.service = input.service
  if (input.keys !== undefined) body.keys = input.keys
  if (input.timeout !== undefined) body.timeout = input.timeout

  const response = await request(
    connection,
    "/exec",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
    signal,
  )
  const text = await readText(response, connection, signal)
  const decoded = decodeExec(text)
  if (Option.isNone(decoded)) throw new Error("ptyctl 返回了无法解析的执行结果。")
  return decoded.value
}

interface RequestOptions {
  readonly method: string
  readonly headers?: Record<string, string>
  readonly body?: string
}

async function request(connection: Connection, path: string, options: RequestOptions, signal?: AbortSignal): Promise<Response> {
  try {
    return await fetch(`${connection.host}${path}`, {
      ...options,
      headers: {
        accept: "application/json, text/markdown; q=0.9, */*; q=0.8",
        ...options.headers,
        authorization: `Bearer ${connection.token}`,
      },
      signal,
      // 带着凭据的请求不跟随重定向，避免被送到别的主机。
      redirect: "manual",
    })
  } catch (cause) {
    if (signal?.aborted) throw new Error("请求已取消。")
    throw new Error(`无法连接 ptyctl（${connection.host}）：${networkMessage(cause)}`)
  }
}

async function readText(response: Response, connection: Connection, signal?: AbortSignal): Promise<string> {
  if (response.status >= 300 && response.status < 400) {
    const location = response.headers.get("location") ?? "(无 Location)"
    throw new Error(`ptyctl 返回了重定向（HTTP ${response.status} → ${location}）。请填写最终地址。`)
  }
  const text = await response.text().catch((cause: unknown) => {
    if (signal?.aborted) throw new Error("请求已取消。")
    throw new Error(`读取 ptyctl 响应失败（${connection.host}）：${networkMessage(cause)}`)
  })
  if (response.ok) return text
  throw new Error(describeFailure(response.status, text))
}

function describeFailure(status: number, text: string): string {
  let detail = ""
  if (text) {
    const decoded = decodeErrorBody(text)
    detail = Option.isSome(decoded) ? decoded.value.error : text.slice(0, 200).trim()
  }
  const suffix = detail ? `：${detail}` : ""
  if (status === 400) return `ptyctl 拒绝了这次请求（HTTP 400${suffix}）。`
  if (status === 401) return `ptyctl 拒绝了访问令牌（HTTP 401${suffix}）。请到 设置 → PTY控制台 检查访问令牌。`
  if (status === 403) return `当前令牌无权执行这次操作（HTTP 403${suffix}）。`
  if (status === 404) return `ptyctl 找不到相关资源（HTTP 404${suffix}）。`
  if (status >= 500) return `ptyctl 服务端出错（HTTP ${status}${suffix}）。`
  return `ptyctl 请求失败（HTTP ${status}${suffix}）。`
}

function networkMessage(cause: unknown): string {
  if (cause instanceof Error) return cause.message || cause.name
  return String(cause)
}
