/**
 * 数据源、查询限制与加密口令都保存在插件自己的存储与凭据里。
 * 这里提供给设置页的读写接口，返回给工具的只有名称与默认项，任何结构都不含口令原文。
 */
import { Option, Schema } from "effect"
import {
  DEFAULT_PASSWORD,
  DEFAULT_PORT,
  DEFAULT_USER,
  LABEL,
  PASSWORD_ENV,
  VALUES,
  supportsTls,
  type Dialect,
} from "./dialect.js"
import { probe, type Target } from "./query.js"
import type { Dbro } from "./rpc.js"

export const DEFAULT_TIMEOUT = 30
export const DEFAULT_MAX_ROWS = 200

const SETTINGS_KEY = "settings"
const optional = Schema.optionalKey

export interface ReadRuntime {
  readonly storage: { get(key: string): Promise<Schema.Json | undefined> }
  readonly secrets: { get(key: string): Promise<string | undefined> }
}

export interface Runtime {
  readonly storage: {
    get(key: string): Promise<Schema.Json | undefined>
    set(key: string, value: Schema.Json): Promise<void>
    remove(key: string): Promise<void>
  }
  readonly secrets: {
    get(key: string): Promise<string | undefined>
    set(key: string, value: string): Promise<void>
    delete(key: string): Promise<void>
  }
}

export interface Source {
  readonly name: string
  readonly dialect: Dialect
  readonly host: string
  readonly port: number
  readonly user: string
  readonly database?: string
  readonly secure?: boolean
}

export interface Settings {
  readonly sources: readonly Source[]
  readonly defaultSource?: string
  readonly timeout: number
  readonly maxRows: number
}

export type Outcome = { readonly snapshot: Dbro.Snapshot } | { readonly error: string }

const StoredSourceSchema = Schema.Struct({
  name: Schema.String,
  dialect: Schema.Literals(VALUES),
  host: Schema.String,
  port: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).check(Schema.isLessThanOrEqualTo(65_535)),
  user: Schema.String,
  database: optional(Schema.String),
  secure: optional(Schema.Boolean),
})

const StoredSettingsSchema = Schema.Struct({
  sources: Schema.Array(StoredSourceSchema),
  defaultSource: optional(Schema.String),
  timeout: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).check(Schema.isLessThanOrEqualTo(120)),
  maxRows: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).check(Schema.isLessThanOrEqualTo(10_000)),
})

const decodeStored = Schema.decodeUnknownOption(StoredSettingsSchema)
const encodeStored = Schema.encodeSync(StoredSettingsSchema)

export function passwordKey(name: string) {
  return `source.${name}.password`
}

function passwordEnv(name: string) {
  return `DBRO_${name.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_PASSWORD`
}

export async function load(runtime: ReadRuntime): Promise<Settings> {
  const stored = Option.getOrUndefined(decodeStored(await runtime.storage.get(SETTINGS_KEY)))
  if (stored === undefined)
    return { sources: [], timeout: DEFAULT_TIMEOUT, maxRows: DEFAULT_MAX_ROWS }
  const defaultSource =
    stored.defaultSource !== undefined && stored.sources.some((source) => source.name === stored.defaultSource)
      ? stored.defaultSource
      : undefined
  return {
    sources: stored.sources,
    ...(defaultSource === undefined ? {} : { defaultSource }),
    timeout: stored.timeout,
    maxRows: stored.maxRows,
  }
}

async function persist(runtime: Runtime, settings: Settings) {
  await runtime.storage.set(SETTINGS_KEY, encodeStored(settings))
}

/** A missing or unreadable secret must not turn a working source into a failure. */
export async function readSecret(runtime: ReadRuntime, key: string) {
  try {
    return await runtime.secrets.get(key)
  } catch {
    return undefined
  }
}

export async function passwordFor(runtime: ReadRuntime, source: { readonly name: string; readonly dialect: Dialect }) {
  const secret = await readSecret(runtime, passwordKey(source.name))
  if (secret !== undefined) return secret
  return fallbackPassword(source)
}

function fallbackPassword(source: { readonly name: string; readonly dialect: Dialect }) {
  const named = process.env[passwordEnv(source.name)]
  if (named !== undefined) return named
  const engine = process.env[PASSWORD_ENV[source.dialect]]
  if (engine !== undefined) return engine
  return DEFAULT_PASSWORD[source.dialect]
}

export async function snapshot(runtime: ReadRuntime): Promise<Dbro.Snapshot> {
  const current = await load(runtime)
  const sources = await Promise.all(
    current.sources.map(async (source): Promise<Dbro.SourceView> => {
      const secret = await readSecret(runtime, passwordKey(source.name))
      return {
        name: source.name,
        dialect: source.dialect,
        host: source.host,
        port: source.port,
        user: source.user,
        ...(source.database === undefined ? {} : { database: source.database }),
        ...(source.secure === undefined ? {} : { secure: source.secure }),
        hasPassword: secret !== undefined,
        default: source.name === current.defaultSource,
      }
    }),
  )
  return {
    sources,
    ...(current.defaultSource === undefined ? {} : { defaultSource: current.defaultSource }),
    timeout: current.timeout,
    maxRows: current.maxRows,
  }
}

export async function saveSource(runtime: Runtime, input: Dbro.SourceInput): Promise<Outcome> {
  const source = normalizeSource(input)
  if (typeof source === "string") return { error: source }
  if (input.clearPassword === true && input.password !== undefined && input.password.length > 0)
    return { error: "不能同时填写新口令并清除已保存的口令。" }

  const current = await load(runtime)
  const exists = current.sources.some((entry) => entry.name === source.name)
  const sources = exists
    ? current.sources.map((entry) => (entry.name === source.name ? source : entry))
    : [...current.sources, source]

  let defaultSource = current.defaultSource
  if (input.makeDefault === true) defaultSource = source.name
  else if (input.makeDefault === false && defaultSource === source.name) defaultSource = undefined

  if (input.clearPassword === true) await runtime.secrets.delete(passwordKey(source.name))
  else if (input.password !== undefined && input.password.length > 0)
    await runtime.secrets.set(passwordKey(source.name), input.password)

  await persist(runtime, withSources(current, sources, defaultSource))
  return { snapshot: await snapshot(runtime) }
}

export async function deleteSource(runtime: Runtime, name: string): Promise<Outcome> {
  const current = await load(runtime)
  if (!current.sources.some((source) => source.name === name))
    return { error: `没有名为 "${name}" 的数据源。` }

  const sources = current.sources.filter((source) => source.name !== name)
  const defaultSource = current.defaultSource === name ? undefined : current.defaultSource
  await runtime.secrets.delete(passwordKey(name))
  await persist(runtime, withSources(current, sources, defaultSource))
  return { snapshot: await snapshot(runtime) }
}

export async function setDefault(runtime: Runtime, name: string | undefined): Promise<Outcome> {
  const current = await load(runtime)
  const next = name === undefined || name === "" ? undefined : name.trim()
  if (next !== undefined && !current.sources.some((source) => source.name === next))
    return { error: `没有名为 "${next}" 的数据源。` }

  await persist(runtime, withSources(current, current.sources, next))
  return { snapshot: await snapshot(runtime) }
}

export async function saveOptions(runtime: Runtime, input: Dbro.OptionsInput): Promise<Outcome> {
  if (!Number.isInteger(input.timeout) || input.timeout < 1 || input.timeout > 120)
    return { error: "查询超时必须是 1 到 120 之间的整数。" }
  if (!Number.isInteger(input.maxRows) || input.maxRows < 1 || input.maxRows > 10_000)
    return { error: "最大行数必须是 1 到 10000 之间的整数。" }

  const current = await load(runtime)
  await persist(runtime, { ...current, timeout: input.timeout, maxRows: input.maxRows })
  return { snapshot: await snapshot(runtime) }
}

export async function testSource(runtime: ReadRuntime, input: Dbro.SourceInput): Promise<Dbro.TestResult> {
  const source = normalizeSource(input)
  if (typeof source === "string") return { ok: false, message: source }
  if (input.clearPassword === true && input.password !== undefined && input.password.length > 0)
    return { ok: false, message: "不能同时填写新口令并清除已保存的口令。" }

  const current = await load(runtime)
  const password =
    input.password !== undefined && input.password.length > 0
      ? input.password
      : input.clearPassword === true
        ? fallbackPassword(source)
        : await passwordFor(runtime, source)
  const database = source.database ?? (source.dialect === "pg" ? "postgres" : undefined)
  const target: Target = {
    dialect: source.dialect,
    host: source.host,
    port: source.port,
    user: source.user,
    ...(password === undefined ? {} : { password }),
    ...(database === undefined ? {} : { database }),
    ...(source.secure === undefined ? {} : { secure: source.secure }),
    timeout: Math.min(current.timeout, 10),
    maxRows: Math.min(current.maxRows, 10),
  }

  try {
    await probe(target)
    return { ok: true, message: "连接成功。" }
  } catch (cause) {
    return { ok: false, message: cause instanceof Error ? cause.message : String(cause) }
  }
}

function withSources(
  current: Settings,
  sources: readonly Source[],
  defaultSource: string | undefined,
): Settings {
  return {
    sources,
    ...(defaultSource === undefined ? {} : { defaultSource }),
    timeout: current.timeout,
    maxRows: current.maxRows,
  }
}

function normalizeSource(input: Dbro.SourceInput): Source | string {
  const name = input.name.trim()
  if (!name) return "数据源名称不能为空。"
  if (name.length > 64) return "数据源名称不能超过 64 个字符。"
  if (/[\p{Cc}]/u.test(name)) return "数据源名称不能包含控制字符。"

  const host = input.host.trim()
  if (!host) return "主机地址不能为空。"
  if (host.length > 255) return "主机地址不能超过 255 个字符。"
  if (/[\p{Cc}\s]/u.test(host)) return "主机地址不能包含空白或控制字符。"

  const port = input.port ?? DEFAULT_PORT[input.dialect]
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return "端口必须在 1–65535 之间。"

  const user = (input.user ?? "").trim() || DEFAULT_USER[input.dialect]
  if (user.length > 128) return "用户名不能超过 128 个字符。"
  if (/[\p{Cc}]/u.test(user)) return "用户名不能包含控制字符。"

  const database = (input.database ?? "").trim() || undefined
  if (database !== undefined && database.length > 128) return "数据库名不能超过 128 个字符。"
  if (database === undefined && (input.dialect === "mysql" || input.dialect === "oracle"))
    return `${LABEL[input.dialect]} 需要${input.dialect === "oracle" ? "服务名" : "库名"}。`
  if (input.dialect === "redis" && database !== undefined && !/^\d+$/.test(database))
    return "Redis 逻辑库编号必须是非负整数。"

  const secure = supportsTls(input.dialect) && input.secure === true ? true : undefined
  return {
    name,
    dialect: input.dialect,
    host,
    port,
    user,
    ...(database === undefined ? {} : { database }),
    ...(secure === undefined ? {} : { secure }),
  }
}
