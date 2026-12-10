export * as HttpClient from "./http.js"

import * as Dialects from "./dialects.js"
import * as Errors from "./errors.js"
import { MAX_OUTPUT } from "./output.js"

/** Raised when a request is not a read. */
export class Rejected extends Error {}

/** A response outside 2xx. The status is kept so a probe can tell "wrong path" from "wrong credentials". */
export class Status extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

export interface Run {
  readonly dialect: Dialects.HttpDialect
  readonly host: string
  readonly port: number
  readonly user?: string
  readonly password?: string
  readonly secure?: boolean
  readonly timeout: number
  readonly method?: string
  readonly path: string
  /** A JSON document; only POST accepts one. */
  readonly body?: string
  readonly maxRows?: number
  readonly signal?: AbortSignal
}

export interface Outcome {
  readonly text: string
  readonly durationMs: number
  readonly truncated: boolean
}

/**
 * Elasticsearch documents these as read endpoints and uses POST for them, so a body-bearing search stays possible while
 * `_bulk`, `_update_by_query`, `_delete_by_query`, `_reindex`, `_refresh` and the rest stay out. Every other read answers
 * GET, which is why GET needs no path whitelist.
 */
const ES_READ_POST = [
  "_search",
  "_msearch",
  "_count",
  "_field_caps",
  "_analyze",
  "_explain",
  "_validate",
  "_rank_eval",
  "_search_shards",
  "_sql",
  "_async_search",
  "_eql",
  "_mget",
  "_resolve",
] as const

/**
 * Jolokia separates reading from acting by operation: `read`, `list`, `search` and `version` inspect MBeans, while
 * `exec`, `write` and `create` change the broker. ActiveMQ's own message REST API is left out entirely because a message
 * GET consumes it.
 */
const JOLOKIA_READ = new Set(["version", "read", "list", "search"])

/** One cheap read per engine, used by the doctor probe. The second path covers Artemis's console mount. */
export const PROBE: Record<Dialects.HttpDialect, readonly string[]> = {
  elasticsearch: ["/_cluster/health"],
  rabbitmq: ["/api/overview"],
  activemq: ["/api/jolokia/version", "/console/jolokia/version"],
}

/** Validates the request and returns the path to send. */
export function check(dialect: Dialects.HttpDialect, method: string, path: string, body?: string) {
  const verb = method.trim().toUpperCase()
  const withBody = dialect === "elasticsearch" ? "; POST is accepted only for its documented read endpoints" : ""
  if (verb !== "GET" && verb !== "HEAD" && verb !== "POST")
    throw new Rejected(`${verb || "An empty method"} is not allowed. Only GET and HEAD are reads here${withBody}.`)

  const trimmed = path.trim()
  // A leading `//` would make the path protocol-relative and retarget the request at another host.
  if (!trimmed.startsWith("/") || trimmed.startsWith("//"))
    throw new Rejected(`The path must be absolute on the configured host, such as "/_search"; got "${path}".`)

  if (body !== undefined && verb !== "POST")
    throw new Rejected(
      'A request body needs POST. Elasticsearch reads that take a body are documented as POST endpoints, such as "_search".',
    )

  if (dialect === "elasticsearch") return elastic(verb, trimmed)
  if (dialect === "rabbitmq") {
    if (verb !== "GET" && verb !== "HEAD")
      throw new Rejected("The RabbitMQ management API reads over GET; publishing and purging use other tools.")
    return withApi(trimmed)
  }
  return activemq(verb, trimmed)
}

function elastic(verb: string, path: string) {
  if (verb !== "POST") return path
  const operation = new URL(path, "http://host").pathname
    .split("/")
    .filter(Boolean)
    .find((segment) => segment.startsWith("_"))
    ?.toLowerCase()
  if (!operation || !(ES_READ_POST as readonly string[]).includes(operation))
    throw new Rejected(
      `POST "${path}" is not a read endpoint. Use GET to read, or POST one of ${ES_READ_POST.join(" / ")}.`,
    )
  return path
}

function activemq(verb: string, path: string) {
  if (verb !== "GET" && verb !== "HEAD")
    throw new Rejected("ActiveMQ reads over Jolokia use GET only; exec and write change broker state.")
  const match = /^\/(?:api|console)\/jolokia(?:$|[?#]|\/([^/?#]+))/.exec(path)
  if (!match)
    throw new Rejected(
      "ActiveMQ reads go through Jolokia: /api/jolokia/read/<mbean> (Artemis serves the same under /console/jolokia).",
    )
  const operation = match[1]
  if (operation !== undefined && !JOLOKIA_READ.has(operation.toLowerCase()))
    throw new Rejected(`Jolokia "${operation}" is not a read. Only version / list / search / read are allowed.`)
  return path
}

/** The management plugin mounts everything under /api, so `/queues` and `/api/queues` mean the same endpoint. */
function withApi(path: string) {
  const index = path.search(/[?#]/)
  const base = index < 0 ? path : path.slice(0, index)
  const query = index < 0 ? "" : path.slice(index)
  const normalized = base === "/api" || base.startsWith("/api/") ? base : `/api${base === "/" ? "" : base}`
  return `${normalized}${query}`
}

export async function run(input: Run): Promise<Outcome> {
  const started = Date.now()
  const verb = (input.method ?? "GET").trim().toUpperCase()
  const path = check(input.dialect, verb, input.path, input.body)

  const headers: Record<string, string> = { accept: "application/json, text/plain; q=0.9, */*; q=0.8" }
  if (input.user) headers.authorization = `Basic ${Buffer.from(`${input.user}:${input.password ?? ""}`).toString("base64")}`
  if (input.body !== undefined) headers["content-type"] = "application/json"

  const target = new URL(path, `${input.secure ? "https" : "http"}://${input.host}:${input.port}`)
  const signal = input.signal
    ? AbortSignal.any([input.signal, AbortSignal.timeout(Math.max(1, input.timeout) * 1000)])
    : AbortSignal.timeout(Math.max(1, input.timeout) * 1000)

  const response = await fetch(target, {
    method: verb,
    headers,
    body: input.body,
    signal,
    redirect: "follow",
  }).catch((error: unknown) => {
    throw translate(error)
  })

  if (verb === "HEAD") {
    const label = `HTTP ${response.status} ${response.statusText}`.trim()
    if (!response.ok) throw new Status(response.status, label)
    return { text: label, durationMs: Date.now() - started, truncated: false }
  }

  const raw = await readCapped(response)
  const formatted = raw.truncated ? raw.text : format(raw.text)
  if (!response.ok)
    throw new Status(
      response.status,
      `HTTP ${response.status} ${response.statusText}${formatted ? `: ${formatted.slice(0, 2_000)}` : ""}`.trim(),
    )

  const truncated = raw.truncated || formatted.length > MAX_OUTPUT
  return {
    text: truncated ? formatted.slice(0, MAX_OUTPUT) : formatted || "(empty response)",
    durationMs: Date.now() - started,
    truncated,
  }
}

/** Streams the body so a huge response cannot be fully allocated before the cap applies. */
async function readCapped(response: Response) {
  if (!response.body) return { text: "", truncated: false }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ""
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return { text: text + decoder.decode(), truncated: false }
      text += decoder.decode(value, { stream: true })
      if (text.length >= MAX_OUTPUT) {
        await reader.cancel().catch(() => {})
        return { text: text.slice(0, MAX_OUTPUT), truncated: true }
      }
    }
  } finally {
    reader.releaseLock()
  }
}

/** Pretty-print JSON so a result reads like a document; leave anything else as the server sent it. */
function format(text: string) {
  const trimmed = text.trim()
  if (!trimmed) return ""
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2)
  } catch {
    return text.trimEnd()
  }
}

function translate(error: unknown) {
  const name = error instanceof Error ? error.name : ""
  if (name === "TimeoutError") return new Errors.Timeout()
  if (name === "AbortError") return new Errors.Cancelled()
  return error
}
