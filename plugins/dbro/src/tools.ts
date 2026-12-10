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
    'One read-only statement in the engine\'s own language: SQL for dm / mysql / pg / oracle, a command such as "HGETALL orders:42" for redis, or an HTTP request line such as "GET /orders/_search" for elasticsearch / rabbitmq / activemq.',
})

const connection = {
  dialect: optional(Schema.Literals(VALUES)).annotate({
    description: "Engine kind. Omit it when source is given; passing both with different values is an error.",
  }),
  source: optional(Schema.String.check(Schema.isMaxLength(64))).annotate({
    description: "A data source name configured in the plugin settings. Defaults to defaultSource when omitted.",
  }),
  database: optional(Schema.String.check(Schema.isMaxLength(128))).annotate({
    description:
      "Meaning differs by engine: the schema on 达梦, the database on MySQL (required) and PostgreSQL (postgres when omitted), the service name on Oracle (required), and the logical database number on Redis (0 when omitted). The HTTP engines do not use it.",
  }),
  host: optional(Schema.String.check(Schema.isMaxLength(255))).annotate({
    description: "Override the host from the data source or the environment.",
  }),
  port: optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).check(Schema.isLessThanOrEqualTo(65_535)),
  ).annotate({
    description:
      "Override the port. Defaults: 达梦 5236, MySQL 3306, PostgreSQL 5432, Oracle 1521, Redis 6379, Elasticsearch 9200, RabbitMQ 15672, ActiveMQ 8161.",
  }),
  user: optional(Schema.String.check(Schema.isMaxLength(128))).annotate({
    description:
      "Override the user name. The HTTP engines send it as HTTP basic auth; RabbitMQ (guest), ActiveMQ (admin) and 达梦 (SYSDBA) have engine defaults.",
  }),
  secure: optional(Schema.Boolean).annotate({
    description: "Use TLS: HTTPS for elasticsearch / rabbitmq / activemq, rediss for redis. Ignored by the SQL engines.",
  }),
  timeout: optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).check(Schema.isLessThanOrEqualTo(120)),
  ).annotate({
    description: "Connection and statement timeout in seconds, 1–120. Defaults to the plugin setting.",
  }),
  maxRows: optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).check(Schema.isLessThanOrEqualTo(10_000)),
  ).annotate({
    description:
      "Row limit for a SQL result, defaults to the plugin setting. Redis and the HTTP engines are capped by output size instead.",
  }),
}

const body = optional(Schema.String.check(Schema.isMaxLength(1_000_000))).annotate({
  description:
    'JSON body for an HTTP read that takes one, such as an Elasticsearch "_search" document. It requires statement to be a POST; the other engines ignore it.',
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
      "Read-only queries over 达梦 8, MySQL, PostgreSQL, Oracle, Redis, Elasticsearch, RabbitMQ and ActiveMQ. One statement per call, written in the engine's own language; anything that could write is rejected before it is sent.",
  })

  editor.add({
    name: "query",
    description:
      "Run one read-only statement against any configured backend: SQL, a Redis command, or an HTTP request. The statement is validated for that engine before anything is sent.",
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
      "List the configured data sources: engine, address, database, default mark and where the password comes from. Plaintext passwords are never returned.",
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
      "Open one cheap read per configured data source and report the ones that cannot be reached. Run it before reporting a connection failure.",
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
      const runtime = `Bun ${Bun.version} with mysql2 / pg / dmdb / oracledb, ioredis, and fetch for the HTTP engines`
      const content = [
        `Runtime: ${runtime}`,
        ...(checks.length === 0
          ? ["(no data sources configured; pass dialect directly to query an engine)"]
          : checks.map((check) =>
              check.ok
                ? `- ${check.name} (${LABEL[check.dialect as Dialect] ?? check.dialect}): reachable`
                : `- ${check.name} (${LABEL[check.dialect as Dialect] ?? check.dialect}): failed: ${check.detail}`,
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
    const known = config.sources.map((entry) => entry.name).join(", ") || "(none)"
    throw new Tool.Error({ message: `No data source named "${name}". Configured: ${known}.` })
  }
  if (!source && !input.dialect)
    throw new Tool.Error({
      message: `Missing dialect. Configure sources and defaultSource in the plugin settings, or pass dialect (${VALUES.join(" / ")}) directly.`,
    })

  const dialect = source?.dialect ?? input.dialect!
  if (source && input.dialect && input.dialect !== source.dialect)
    throw new Tool.Error({
      message: `Data source "${source.name}" is ${source.dialect}, which conflicts with dialect=${input.dialect}.`,
    })

  const credential = await passwordFor(ctx, source, dialect)
  const database = input.database ?? source?.database ?? (dialect === "pg" ? "postgres" : undefined)
  if (!database && (dialect === "mysql" || dialect === "oracle"))
    throw new Tool.Error({
      message: `${LABEL[dialect]} needs ${dialect === "oracle" ? "a service name" : "a database"}: set database on the data source, or pass it with the call.`,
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
    if (secret !== undefined) return { password: secret, from: "plugin encrypted secret" }
    if (source.password !== undefined)
      return { password: source.password, from: "plaintext password in the plugin configuration" }
    const env = passwordEnv(source)
    const value = process.env[env]
    if (value !== undefined) return { password: value, from: `environment variable ${env}` }
  }
  const env = PASSWORD_ENV[dialect]
  const value = process.env[env]
  if (value !== undefined) return { password: value, from: `environment variable ${env}` }
  const fallback = DEFAULT_PASSWORD[dialect]
  return {
    password: undefined,
    from:
      fallback === undefined ? "not set; the driver default applies" : `not set; the engine default (${fallback}) applies`,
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
      throw new Tool.Error({ message: `The read-only gate rejected this statement: ${error.message}` })
    if (error instanceof Timeout)
      throw new Tool.Error({
        message: `The statement was stopped after ${target.timeout}s. Narrow the result, add filters, or raise timeout (max 120).`,
      })
    if (error instanceof Cancelled) throw new Tool.Error({ message: "The statement was cancelled." })
    throw new Tool.Error({ message: `The statement failed: ${error instanceof Error ? error.message : String(error)}` })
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
      ? `--- output truncated (limit ${MAX_OUTPUT} characters); narrow the query or aggregate before retrying ---`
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
      `- ${source.default ? "* " : "  "}${source.name} (${LABEL[source.dialect as Dialect] ?? source.dialect}) ${source.secure ? "tls:" : ""}${source.host}:${source.port}/${source.database ?? "(default)"} user ${source.user || "(none)"} | password: ${source.passwordFrom}`,
  )
  if (lines.length === 0)
    lines.push(
      "(no data sources configured. Add them under the plugin's options in vulkara.json or in the plugin settings.)",
    )
  if (output.errors.length > 0) lines.push("", "Configuration errors:", ...output.errors.map((error) => `- ${error}`))
  return lines.join("\n")
}
