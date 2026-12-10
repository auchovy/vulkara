import { optional } from "@vulkara/schema/schema"
import { Tool } from "@vulkara/schema/tool"
import type { ToolEditor } from "@vulkara/vix/promise/tool"
import { Schema } from "effect"
import {
  DEFAULT_PASSWORD,
  DEFAULT_PORT,
  DEFAULT_USER,
  LABEL,
  PASSWORD_ENV,
  VALUES,
  type Dialect,
} from "./dialect.js"
import { Cancelled, MAX_OUTPUT, Rejected, Timeout, type Driver, type Request } from "./driver.js"
import { Status } from "./drivers/http.js"
import { DRIVERS } from "./registry.js"
import { find, passwordEnv, settings, type Settings, type Source } from "./sources.js"

/** The slice of the plugin context these tools use; keeping it narrow makes the tools testable without a host. */
export interface Runtime {
  readonly options: Readonly<Record<string, unknown>>
  readonly config: { get(): Promise<Record<string, unknown>> }
  readonly secrets: { get(key: string): Promise<string | undefined> }
}

const statement = Schema.String.check(Schema.isMaxLength(100_000)).annotate({
  description:
    '一条只读语句，用引擎自己的语言写：达梦 / MySQL / PostgreSQL / Oracle 用 SQL，Redis 用命令（如 "HGETALL orders:42"），Elasticsearch / RabbitMQ / ActiveMQ 用 HTTP 请求行（如 "GET /orders/_search"）。',
})

const connection = {
  dialect: optional(Schema.Literals(VALUES)).annotate({
    description: "引擎类型。给了 source 就省略它；两个都传且不一致会报错。",
  }),
  source: optional(Schema.String.check(Schema.isMaxLength(64))).annotate({
    description: "插件设置里配置过的数据源名字。省略时用 defaultSource。",
  }),
  database: optional(Schema.String.check(Schema.isMaxLength(128))).annotate({
    description:
      "含义随引擎变化：达梦是 schema，MySQL 是库名（必填），PostgreSQL 是连接库（省略时 postgres），Oracle 是服务名（必填），Redis 是逻辑库编号（省略时 0）。三个 HTTP 引擎不用这一栏。",
  }),
  host: optional(Schema.String.check(Schema.isMaxLength(255))).annotate({
    description: "覆盖数据源或环境里的主机。",
  }),
  port: optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).check(Schema.isLessThanOrEqualTo(65_535)),
  ).annotate({
    description:
      "覆盖端口。默认值：达梦 5236，MySQL 3306，PostgreSQL 5432，Oracle 1521，Redis 6379，Elasticsearch 9200，RabbitMQ 15672，ActiveMQ 8161。",
  }),
  user: optional(Schema.String.check(Schema.isMaxLength(128))).annotate({
    description:
      "覆盖用户名。三个 HTTP 引擎用它做 HTTP Basic 认证；RabbitMQ（guest）、ActiveMQ（admin）、达梦（SYSDBA）有引擎默认值。",
  }),
  secure: optional(Schema.Boolean).annotate({
    description: "走 TLS：elasticsearch / rabbitmq / activemq 用 HTTPS，redis 用 rediss。SQL 引擎忽略这一项。",
  }),
  timeout: optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).check(Schema.isLessThanOrEqualTo(120)),
  ).annotate({
    description: "连接与语句超时，单位秒，1–120。默认取插件设置。",
  }),
  maxRows: optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).check(Schema.isLessThanOrEqualTo(10_000)),
  ).annotate({
    description: "SQL 结果的行数上限，默认取插件设置。Redis 和 HTTP 引擎改按输出大小限制。",
  }),
}

const body = optional(Schema.String.check(Schema.isMaxLength(1_000_000))).annotate({
  description:
    'HTTP 读需要正文时传的 JSON，比如 Elasticsearch 的 "_search" 文档。要求 statement 是 POST；其他引擎忽略它。',
})

const QueryInput = Schema.Struct({ statement, body, ...connection })
const SourcesInput = Schema.Struct({})
const DoctorInput = Schema.Struct({})

const Result = Schema.Struct({
  dialect: Schema.String,
  source: optional(Schema.String),
  database: optional(Schema.String),
  statement: Schema.String,
  text: Schema.String,
  durationMs: Schema.Number,
  truncated: Schema.Boolean,
})

const SourceInfo = Schema.Struct({
  name: Schema.String,
  dialect: Schema.String,
  host: Schema.String,
  port: Schema.Int,
  user: Schema.String,
  database: optional(Schema.String),
  secure: Schema.Boolean,
  passwordFrom: Schema.String,
  default: Schema.Boolean,
})

const SourcesResult = Schema.Struct({
  sources: Schema.Array(SourceInfo),
  errors: Schema.Array(Schema.String),
  defaultSource: optional(Schema.String),
})

const DoctorResult = Schema.Struct({
  runtime: Schema.String,
  checks: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      dialect: Schema.String,
      ok: Schema.Boolean,
      detail: optional(Schema.String),
    }),
  ),
})

interface Target {
  readonly dialect: Dialect
  readonly source?: string
  readonly database?: string
  readonly host?: string
  readonly port?: number
  readonly user?: string
  readonly password?: string
  readonly secure?: boolean
  readonly timeout: number
  readonly maxRows: number
}

export function register(editor: ToolEditor, ctx: Runtime) {
  editor.namespace({
    name: "dbro",
    description:
      "对达梦 8、MySQL、PostgreSQL、Oracle、Redis、Elasticsearch、RabbitMQ、ActiveMQ 执行只读查询。一次调用只跑一条语句，用引擎自己的语言写；可能产生写入的语句在发出去之前就被拒掉。",
  })

  editor.add({
    name: "query",
    description:
      "对一个已配置的后端执行一条只读语句：SQL、Redis 命令或 HTTP 请求。语句先按引擎校验，通过之后才发出去。",
    input: QueryInput,
    output: Result,
    options: { namespace: "dbro", permission: "dbro", codemode: true },
    execute: async (input, context) => {
      const config = await settingsFor(ctx)
      const target = await resolve(ctx, config, input)
      const result = await run(DRIVERS[target.dialect], target, input.statement, input.body, context.signal)
      return {
        output: {
          dialect: target.dialect,
          source: target.source,
          database: target.database,
          statement: result.statement,
          text: result.text,
          durationMs: result.durationMs,
          truncated: result.truncated,
        },
        content: render(result),
      }
    },
  })

  editor.add({
    name: "sources",
    description:
      "列出已配置的数据源：引擎、地址、库、是否默认，以及口令从哪里来。不会返回口令原文。",
    input: SourcesInput,
    output: SourcesResult,
    options: { namespace: "dbro", permission: "dbro", codemode: true },
    execute: async () => {
      const config = await settingsFor(ctx)
      const sources = await Promise.all(
        config.sources.map(async (source) => ({
          name: source.name,
          dialect: source.dialect,
          host: source.host,
          port: source.port,
          user: source.user,
          database: source.database,
          secure: source.secure === true,
          passwordFrom: (await passwordFor(ctx, source, source.dialect)).from,
          default: source.name === config.defaultSource,
        })),
      )
      const output = { sources, errors: [...config.errors], defaultSource: config.defaultSource }
      return { output, content: describeSources(output) }
    },
  })

  editor.add({
    name: "doctor",
    description:
      "对每个已配置的数据源各做一次轻量读取，报出连不上的那些。报告连接失败之前先跑它。",
    input: DoctorInput,
    output: DoctorResult,
    options: { namespace: "dbro", permission: "dbro", codemode: true },
    execute: async () => {
      const config = await settingsFor(ctx)
      const checks = await Promise.all(
        config.sources.map(async (source) => {
          try {
            const target = await resolve(ctx, config, {
              source: source.name,
              timeout: Math.min(config.timeout, 10),
            })
            await probe(target)
            return { name: source.name, dialect: source.dialect, ok: true }
          } catch (error) {
            return {
              name: source.name,
              dialect: source.dialect,
              ok: false,
              detail: error instanceof Error ? error.message : String(error),
            }
          }
        }),
      )
      const runtime = `Bun ${Bun.version}，SQL 用 mysql2 / pg / dmdb / oracledb，Redis 用 ioredis，HTTP 引擎用 fetch`
      const content = [
        `运行环境：${runtime}`,
        ...(checks.length === 0
          ? ["(没有配置数据源；可以直接传 dialect 查询某个引擎)"]
          : checks.map((check) =>
              check.ok
                ? `- ${check.name} (${LABEL[check.dialect as Dialect] ?? check.dialect})：可连接`
                : `- ${check.name} (${LABEL[check.dialect as Dialect] ?? check.dialect})：连接失败：${check.detail}`,
            )),
      ].join("\n")
      return { output: { runtime, checks }, content }
    },
  })
}

async function settingsFor(ctx: Runtime) {
  return settings(ctx.options, await ctx.config.get())
}

async function resolve(
  ctx: Runtime,
  config: Settings,
  input: {
    dialect?: Dialect
    source?: string
    database?: string
    host?: string
    port?: number
    user?: string
    secure?: boolean
    timeout?: number
    maxRows?: number
  },
): Promise<Target> {
  // An explicit dialect means "this call is not the default source", otherwise a defaultSource would make it impossible
  // to reach another engine without naming a second source.
  const name = input.source ?? (input.dialect ? undefined : config.defaultSource)
  const source = name ? find(config, name) : undefined
  if (name && !source) {
    const known = config.sources.map((entry) => entry.name).join(", ") || "(无)"
    throw new Tool.Error({ message: `没有名为 "${name}" 的数据源。已配置：${known}。` })
  }
  if (!source && !input.dialect)
    throw new Tool.Error({
      message: `缺少 dialect。在插件设置里配置 sources 和 defaultSource，或者直接传 dialect（${VALUES.join(" / ")}）。`,
    })

  const dialect = source?.dialect ?? input.dialect!
  if (source && input.dialect && input.dialect !== source.dialect)
    throw new Tool.Error({
      message: `数据源 "${source.name}" 是 ${source.dialect}，与 dialect=${input.dialect} 冲突。`,
    })

  const credential = await passwordFor(ctx, source, dialect)
  const database = input.database ?? source?.database ?? (dialect === "pg" ? "postgres" : undefined)
  if (!database && (dialect === "mysql" || dialect === "oracle"))
    throw new Tool.Error({
      message: `${LABEL[dialect]} 需要${dialect === "oracle" ? "服务名" : "库名"}：在数据源上设置 database，或者调用时传它。`,
    })

  return {
    dialect,
    source: source?.name,
    database,
    host: input.host ?? source?.host,
    port: input.port ?? source?.port,
    user: input.user ?? source?.user,
    password: credential.password,
    secure: input.secure ?? source?.secure,
    timeout: input.timeout ?? config.timeout,
    maxRows: input.maxRows ?? config.maxRows,
  }
}

/** Encrypted plugin secret wins, then an explicit plaintext value, then the named env var, then the engine default. */
async function passwordFor(ctx: Runtime, source: Source | undefined, dialect: Dialect) {
  if (source) {
    const secret = await readSecret(ctx, `source.${source.name}.password`)
    if (secret !== undefined) return { password: secret, from: "插件加密凭据" }
    if (source.password !== undefined)
      return { password: source.password, from: "插件配置里的明文口令" }
    const env = passwordEnv(source)
    const value = process.env[env]
    if (value !== undefined) return { password: value, from: `环境变量 ${env}` }
  }
  const env = PASSWORD_ENV[dialect]
  const value = process.env[env]
  if (value !== undefined) return { password: value, from: `环境变量 ${env}` }
  const fallback = DEFAULT_PASSWORD[dialect]
  return {
    password: undefined,
    from:
      fallback === undefined ? "未设置，使用驱动默认值" : `未设置，使用引擎默认值（${fallback}）`,
  }
}

/** A missing or unreadable secrets key must not turn a working query into a failure. */
async function readSecret(ctx: Runtime, key: string) {
  try {
    return await ctx.secrets.get(key)
  } catch {
    return undefined
  }
}

/** One place maps the driver's failure classes onto the message a caller sees. */
async function run(
  driver: Driver,
  target: Target,
  statement: string,
  body: string | undefined,
  signal: AbortSignal | undefined,
) {
  try {
    return await driver.run(requestFor(target, statement, body, signal))
  } catch (error) {
    if (error instanceof Rejected)
      throw new Tool.Error({ message: `只读门禁拒绝了这条语句：${error.message}` })
    if (error instanceof Timeout)
      throw new Tool.Error({
        message: `语句在 ${target.timeout}s 后被中止。收窄结果、加过滤条件，或者调大 timeout（最大 120）。`,
      })
    if (error instanceof Cancelled) throw new Tool.Error({ message: "语句已取消。" })
    throw new Tool.Error({ message: `语句执行失败：${error instanceof Error ? error.message : String(error)}` })
  }
}

function requestFor(target: Target, statement: string, body?: string, signal?: AbortSignal): Request {
  return {
    connection: {
      host: target.host ?? "127.0.0.1",
      port: target.port ?? DEFAULT_PORT[target.dialect],
      user: target.user ?? DEFAULT_USER[target.dialect],
      password: target.password ?? DEFAULT_PASSWORD[target.dialect],
      database: target.database,
      secure: target.secure,
      timeout: target.timeout,
    },
    statement,
    body,
    maxRows: target.maxRows,
    signal,
  }
}

/** A source answers the first probe statement it accepts; ActiveMQ tries its two Jolokia mounts. */
async function probe(target: Target) {
  const driver = DRIVERS[target.dialect]
  let failure: unknown
  for (const statement of driver.probe) {
    try {
      await driver.run(requestFor(target, statement))
      return
    } catch (error) {
      failure = error
      if (!(error instanceof Status) || error.status !== 404) break
    }
  }
  throw failure
}

function render(result: { text: string; truncated: boolean; note?: string }) {
  return [
    result.text,
    result.note ? `--- note ---\n${result.note}` : "",
    result.truncated
      ? `--- 输出已截断（上限 ${MAX_OUTPUT} 字符）；收窄查询或先聚合再重试 ---`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n")
}

function describeSources(output: {
  sources: ReadonlyArray<{
    name: string
    dialect: string
    host: string
    port: number
    user: string
    database?: string
    secure: boolean
    passwordFrom: string
    default: boolean
  }>
  errors: readonly string[]
  defaultSource?: string
}) {
  const lines = output.sources.map(
    (source) =>
      `- ${source.default ? "* " : "  "}${source.name} (${LABEL[source.dialect as Dialect] ?? source.dialect}) ${source.secure ? "tls:" : ""}${source.host}:${source.port}/${source.database ?? "(默认)"} 用户 ${source.user || "(无)"} | 口令：${source.passwordFrom}`,
  )
  if (lines.length === 0)
    lines.push(
      "(没有配置数据源。在 vulkara.json 的插件 options 里，或者插件设置里添加。)",
    )
  if (output.errors.length > 0) lines.push("", "配置错误：", ...output.errors.map((error) => `- ${error}`))
  return lines.join("\n")
}
