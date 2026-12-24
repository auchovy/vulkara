import { Tool } from "@vulkara/schema/tool"
import { DEFAULT_PASSWORD, type Dialect } from "./dialect.js"
import { Cancelled, Rejected, Timeout, type Request, type Result } from "./driver.js"
import { Status } from "./drivers/http.js"
import { DRIVERS } from "./registry.js"

export interface Target {
  readonly dialect: Dialect
  /** Present when the query named a configured source; absent for direct credential queries. */
  readonly source?: string
  readonly host: string
  readonly port: number
  readonly user: string
  readonly password?: string
  readonly database?: string
  readonly secure?: boolean
  readonly timeout: number
  readonly maxRows: number
}

export type ErrorCategory = "timeout" | "auth" | "connection" | "rejected"

export function requestFor(target: Target, statement: string, body?: string, signal?: AbortSignal): Request {
  return {
    connection: {
      host: target.host,
      port: target.port,
      user: target.user,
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

/** One place maps the driver's failure classes onto the message a caller sees. */
export async function execute(
  target: Target,
  statement: string,
  body: string | undefined,
  signal: AbortSignal | undefined,
): Promise<Result> {
  try {
    return await DRIVERS[target.dialect].run(requestFor(target, statement, body, signal))
  } catch (error) {
    if (error instanceof Rejected)
      throw new Tool.Error({ message: `只读门禁拒绝了这条语句：${redact(error.message, target)}` })
    if (error instanceof Timeout)
      throw new Tool.Error({
        message: `语句在 ${target.timeout}s 后被中止。收窄结果、加过滤条件，或者调大 timeout（最大 120）。`,
      })
    if (error instanceof Cancelled) throw new Tool.Error({ message: "语句已取消。" })
    throw new Tool.Error({ message: `语句执行失败：${redact(messageOf(error), target)}` })
  }
}

/** A source answers the first probe statement it accepts; ActiveMQ tries its two Jolokia mounts. */
export async function probe(target: Target) {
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

export function categoryOf(error: unknown): ErrorCategory {
  if (error instanceof Timeout) return "timeout"
  if (error instanceof Rejected) return "rejected"
  if (error instanceof Status && (error.status === 401 || error.status === 403)) return "auth"
  const message = messageOf(error)
  if (/access denied|password authentication failed|authentication failed|wrongpass|noauth|invalid password|incorrect password|ora-01017|登录失败|用户名或口令/i.test(message))
    return "auth"
  if (/timed?\s*out|timeout/i.test(message)) return "timeout"
  return "connection"
}

/** Removes the connection details a driver may echo before a message reaches the model. */
export function redact(
  message: string,
  target: Pick<Target, "host" | "port" | "user" | "password" | "database">,
) {
  let text = message
  if (target.password !== undefined) text = replaceToken(text, target.password)
  text = text.split(`${target.host}:${target.port}`).join("***")
  text = text.split(target.host).join("***")
  text = replaceToken(text, String(target.port))
  if (target.user !== undefined) text = replaceToken(text, target.user)
  if (target.database !== undefined) text = replaceToken(text, target.database)
  return text
}

function replaceToken(text: string, needle: string) {
  if (!needle) return text
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return text.replace(new RegExp(`(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`, "g"), "***")
}

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}
