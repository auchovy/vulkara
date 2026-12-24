import { optional } from "@vulkara/schema/schema"
import { Tool } from "@vulkara/schema/tool"
import type { ToolEditor } from "@vulkara/vkx/promise/tool"
import { Schema } from "effect"
import { DEFAULT_PASSWORD, DEFAULT_PORT, DEFAULT_USER, LABEL, VALUES } from "./dialect.js"
import { MAX_OUTPUT } from "./driver.js"
import { categoryOf, execute, probe, type Target } from "./query.js"
import {
  DEFAULT_MAX_ROWS,
  DEFAULT_TIMEOUT,
  load,
  passwordFor,
  type ReadRuntime,
  type Settings,
  type Source,
} from "./sources.js"

const statement = Schema.String.check(Schema.isMaxLength(100_000)).annotate({
  description:
    '一条只读语句，用引擎自己的语言写：达梦 / MySQL / PostgreSQL / Oracle 用 SQL，Redis 用命令（如 "HGETALL orders:42"），Elasticsearch / RabbitMQ / ActiveMQ 用 HTTP 请求行（如 "GET /orders/_search"）。',
})

const body = optional(Schema.String.check(Schema.isMaxLength(1_000_000))).annotate({
  description:
    'HTTP 读需要正文时传的 JSON，比如 Elasticsearch 的 "_search" 文档。要求 statement 是 POST；其他引擎忽略它。',
})

const sourceName = optional(Schema.String.check(Schema.isMaxLength(64))).annotate({
  description: "数据源名称，来自 dbro.sources。省略时使用默认数据源。",
})

const timeout = optional(
  Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).check(Schema.isLessThanOrEqualTo(120)),
).annotate({
  description: "连接与语句超时，单位秒，1–120。省略时使用默认值。",
})

const maxRows = optional(
  Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).check(Schema.isLessThanOrEqualTo(10_000)),
).annotate({
  description: "SQL 结果的行数上限，省略时使用默认值。Redis 和 HTTP 引擎改按输出大小限制。",
})

const database = optional(Schema.String.check(Schema.isMaxLength(128))).annotate({
  description:
    "含义随引擎变化：达梦是 schema，MySQL 是库名（必填），PostgreSQL 是连接库（省略时 postgres），Oracle 是服务名（必填），Redis 是逻辑库编号（省略时 0）。三个 HTTP 引擎不用这一栏。",
})

const QueryInput = Schema.Struct({ statement, body, source: sourceName, timeout, maxRows })

const DirectInput = Schema.Struct({
  dialect: Schema.Literals(VALUES).annotate({ description: "引擎类型。" }),
  host: Schema.String.check(Schema.isMinLength(1))
    .check(Schema.isMaxLength(255))
    .annotate({ description: "用户提供的主机地址。" }),
  port: optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).check(Schema.isLessThanOrEqualTo(65_535)),
  ).annotate({
    description:
      "端口，省略时按引擎默认值：达梦 5236，MySQL 3306，PostgreSQL 5432，Oracle 1521，Redis 6379，Elasticsearch 9200，RabbitMQ 15672，ActiveMQ 8161。",
  }),
  user: optional(Schema.String.check(Schema.isMaxLength(128))).annotate({
    description:
      "用户名，省略时按引擎默认值：达梦 SYSDBA，MySQL root，PostgreSQL postgres，Oracle system，RabbitMQ guest，ActiveMQ admin。",
  }),
  password: optional(Schema.String.check(Schema.isMaxLength(1024))).annotate({
    description: "用户提供的口令，省略时使用引擎自带默认值。",
  }),
  database,
  secure: optional(Schema.Boolean).annotate({
    description: "走 TLS：elasticsearch / rabbitmq / activemq 用 HTTPS，redis 用 rediss。SQL 引擎忽略这一项。",
  }),
  statement,
  body,
  timeout,
  maxRows,
})

const SourcesInput = Schema.Struct({})
const DoctorInput = Schema.Struct({})

const Result = Schema.Struct({
  dialect: Schema.String,
  source: optional(Schema.String),
  statement: Schema.String,
  text: Schema.String,
  durationMs: Schema.Number,
  truncated: Schema.Boolean,
})

const SourcesResult = Schema.Struct({
  sources: Schema.Array(Schema.String),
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

export function register(editor: ToolEditor, ctx: ReadRuntime) {
  editor.namespace({
    name: "dbro",
    description:
      "对达梦 8、MySQL、PostgreSQL、Oracle、Redis、Elasticsearch、RabbitMQ、ActiveMQ 执行只读查询。一次调用只跑一条语句，用引擎自己的语言写；可能产生写入的语句在发出去之前就被拒掉。",
  })

  editor.add({
    name: "query",
    description:
      "按数据源名称执行一条只读语句：SQL、Redis 命令或 HTTP 请求。名称来自 dbro.sources，省略时使用默认数据源；语句先按引擎校验，通过之后才发出去。",
    input: QueryInput,
    output: Result,
    options: { namespace: "dbro", permission: "dbro", codemode: true },
    execute: async (input, context) => {
      const config = await settingsFor(ctx)
      const requested = input.source?.trim()
      const name = requested ? requested : config.defaultSource
      if (name === undefined)
        throw new Tool.Error({ message: "缺少 source。先调用 dbro.sources 查看可用的数据源名称。" })
      const source = config.sources.find((entry) => entry.name === name)
      if (!source) {
        const known = config.sources.map((entry) => entry.name).join(", ")
        throw new Tool.Error({
          message: `没有名为 "${name}" 的数据源。${known ? `可用：${known}。` : "当前没有可用的数据源。"}`,
        })
      }
      const target = targetFor(source, config, await passwordFor(ctx, source), {
        timeout: input.timeout,
        maxRows: input.maxRows,
      })
      const result = await execute(target, input.statement, input.body, context.signal)
      return { output: outputFor(target, result), content: render(result) }
    },
  })

  editor.add({
    name: "sources",
    description: "列出可用数据源的名称和默认数据源。不返回连接信息或口令。",
    input: SourcesInput,
    output: SourcesResult,
    options: { namespace: "dbro", permission: "dbro", codemode: true },
    execute: async () => {
      const config = await settingsFor(ctx)
      const output = {
        sources: config.sources.map((source) => source.name),
        ...(config.defaultSource === undefined ? {} : { defaultSource: config.defaultSource }),
      }
      const lines =
        output.sources.length === 0
          ? ["当前没有可用的数据源。"]
          : output.sources.map(
              (name) => `- ${name}${name === output.defaultSource ? "（默认）" : ""}`,
            )
      return { output, content: lines.join("\n") }
    },
  })

  editor.add({
    name: "doctor",
    description: "对每个可用数据源各做一次轻量读取，报告名称、引擎和错误类别。连接失败前先跑它。",
    input: DoctorInput,
    output: DoctorResult,
    options: { namespace: "dbro", permission: "dbro", codemode: true },
    execute: async () => {
      const config = await settingsFor(ctx)
      const checks = await Promise.all(
        config.sources.map(async (source) => {
          try {
            const target = targetFor(source, config, await passwordFor(ctx, source), {
              timeout: Math.min(config.timeout, 10),
              maxRows: Math.min(config.maxRows, 10),
            })
            await probe(target)
            return { name: source.name, dialect: source.dialect, ok: true }
          } catch (error) {
            return { name: source.name, dialect: source.dialect, ok: false, detail: categoryOf(error) }
          }
        }),
      )
      const runtime = `Bun ${Bun.version}，SQL 用 mysql2 / pg / dmdb / oracledb，Redis 用 ioredis，HTTP 引擎用 fetch`
      const content = [
        `运行环境：${runtime}`,
        ...(checks.length === 0
          ? ["当前没有可用的数据源。"]
          : checks.map((check) =>
              check.ok
                ? `- ${check.name} (${LABEL[check.dialect] ?? check.dialect})：可连接`
                : `- ${check.name} (${LABEL[check.dialect] ?? check.dialect})：连接失败（${check.detail}）`,
            )),
      ].join("\n")
      return { output: { runtime, checks }, content }
    },
  })

  editor.add({
    name: "direct",
    description:
      "仅当用户在本轮对话中明确给出账号、口令等连接信息时使用：用这组凭据直接执行一条只读语句。不要用它探测或读取任何现有数据源。",
    input: DirectInput,
    output: Result,
    options: { namespace: "dbro", permission: "dbro", codemode: true },
    execute: async (input, context) => {
      const target = directTarget(input)
      const result = await execute(target, input.statement, input.body, context.signal)
      return { output: outputFor(target, result), content: render(result) }
    },
  })
}

async function settingsFor(ctx: ReadRuntime) {
  return load(ctx).catch(() => {
    throw new Tool.Error({ message: "无法读取数据源。" })
  })
}

function targetFor(
  source: Source,
  settings: Settings,
  password: string | undefined,
  overrides: { readonly timeout?: number; readonly maxRows?: number },
): Target {
  const database = source.database ?? (source.dialect === "pg" ? "postgres" : undefined)
  if (database === undefined && (source.dialect === "mysql" || source.dialect === "oracle"))
    throw new Tool.Error({ message: `数据源 "${source.name}" 尚不可用，无法查询。` })
  return {
    dialect: source.dialect,
    source: source.name,
    host: source.host,
    port: source.port,
    user: source.user,
    ...(password === undefined ? {} : { password }),
    ...(database === undefined ? {} : { database }),
    ...(source.secure === undefined ? {} : { secure: source.secure }),
    timeout: overrides.timeout ?? settings.timeout,
    maxRows: overrides.maxRows ?? settings.maxRows,
  }
}

function directTarget(input: typeof DirectInput.Type): Target {
  const dialect = input.dialect
  const host = input.host.trim()
  if (!host) throw new Tool.Error({ message: "缺少 host。" })
  const port = input.port ?? DEFAULT_PORT[dialect]
  const user = (input.user ?? "").trim() || DEFAULT_USER[dialect]
  const database = (input.database ?? "").trim() || (dialect === "pg" ? "postgres" : undefined)
  if (database === undefined && (dialect === "mysql" || dialect === "oracle"))
    throw new Tool.Error({ message: `${LABEL[dialect]} 需要${dialect === "oracle" ? "服务名" : "库名"}。` })
  const password = input.password ?? DEFAULT_PASSWORD[dialect]
  return {
    dialect,
    host,
    port,
    user,
    ...(password === undefined ? {} : { password }),
    ...(database === undefined ? {} : { database }),
    ...(input.secure === true ? { secure: true } : {}),
    timeout: input.timeout ?? DEFAULT_TIMEOUT,
    maxRows: input.maxRows ?? DEFAULT_MAX_ROWS,
  }
}

function outputFor(target: Target, result: { statement: string; text: string; durationMs: number; truncated: boolean }) {
  return {
    dialect: target.dialect,
    ...(target.source === undefined ? {} : { source: target.source }),
    statement: result.statement,
    text: result.text,
    durationMs: result.durationMs,
    truncated: result.truncated,
  }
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
