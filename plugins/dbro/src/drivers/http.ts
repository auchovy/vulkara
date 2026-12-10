import type { Http as HttpDialect } from "../dialect.js"
import { Cancelled, MAX_OUTPUT, Rejected, Timeout, type Driver, type Request } from "../driver.js"

/** A response outside 2xx. The status is kept so a probe can tell "wrong path" from "wrong credentials". */
export class Status extends Error {
  override readonly name = "Status"

  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

export interface Sent {
  readonly method: string
  readonly path: string
  readonly body?: string
}

const METHODS = new Set(["GET", "HEAD", "POST"])

/**
 * One driver shape for the three HTTP engines: they differ only in which paths and methods count as reads. Sharing the
 * transport here is what keeps the three from drifting apart.
 */
export function httpDriver(
  dialect: HttpDialect,
  options: {
    readonly probe: readonly string[]
    /** Returns the path to send, normalized, or throws `Rejected`. */
    rule(sent: Sent): string
  },
): Driver {
  return {
    dialect,
    probe: options.probe,
    async run(request) {
      const sent = parse(request.statement, request.body)
      const path = options.rule(sent)
      const outcome = await send(request, { ...sent, path })
      return { statement: `${sent.method} ${path}`, ...outcome }
    },
  }
}

/**
 * Reads one request line: an optional method and a path. A bare path means GET; a body is a separate field, never part
 * of the line, so a JSON document can contain anything.
 */
export function parse(statement: string, body?: string): Sent {
  const line = statement.trim()
  if (!line) throw new Rejected("There is no request to send.")
  if (line.includes("\n"))
    throw new Rejected('statement is one line ("METHOD /path"); put a JSON body in the body field.')

  const sent = line.startsWith("/") ? { method: "GET", path: line } : split(line)
  if (!METHODS.has(sent.method))
    throw new Rejected(
      `${sent.method} is not allowed. A request is GET or HEAD, and POST only for Elasticsearch's read endpoints.`,
    )
  // Early, readable refusals. `send` re-checks the resolved origin, which is what actually stops a retarget.
  if (!sent.path.startsWith("/") || sent.path.startsWith("//") || sent.path.includes("\\"))
    throw new Rejected(`The path must be absolute on the configured host, such as "/_search"; got "${sent.path}".`)

  if (body !== undefined && sent.method !== "POST")
    throw new Rejected(
      'A body needs POST. Elasticsearch reads that take a body are documented as POST endpoints, such as "_search".',
    )
  return body === undefined ? sent : { ...sent, body }
}

function split(line: string) {
  const match = /^([A-Za-z]+)\s+(\S.*)$/.exec(line)
  if (!match) throw new Rejected(`The request must be "METHOD /path" or "/path"; got "${line}".`)
  return { method: match[1]!.toUpperCase(), path: match[2]!.trim() }
}

export async function send(request: Request, sent: Sent) {
  const started = Date.now()
  const { connection } = request

  const origin = new URL(`${connection.secure ? "https" : "http"}://${connection.host}:${connection.port}`)
  const url = new URL(sent.path, origin)
  // The authority: whatever the path string looked like, the request may not leave the configured origin.
  if (url.origin !== origin.origin)
    throw new Rejected(`"${sent.path}" resolves to ${url.origin}, not the configured host ${origin.origin}.`)

  const headers: Record<string, string> = { accept: "application/json, text/plain; q=0.9, */*; q=0.8" }
  if (connection.user)
    headers.authorization = `Basic ${Buffer.from(`${connection.user}:${connection.password ?? ""}`).toString("base64")}`
  if (sent.body !== undefined) headers["content-type"] = "application/json"

  const timeout = AbortSignal.timeout(Math.max(1, connection.timeout) * 1000)
  const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout

  const response = await fetch(url, {
    method: sent.method,
    headers,
    body: sent.body,
    signal,
    // The server does not get to pick a different destination for a request that carries credentials.
    redirect: "manual",
  }).catch((error: unknown) => {
    throw translate(error)
  })

  if (response.status >= 300 && response.status < 400)
    throw new Status(
      response.status,
      `HTTP ${response.status} redirects to ${response.headers.get("location") ?? "(no location)"}. Use the final path, or set secure for https.`,
    )

  if (sent.method === "HEAD") {
    const label = `HTTP ${response.status} ${response.statusText}`.trim()
    if (!response.ok) throw new Status(response.status, label)
    return { text: label, truncated: false, durationMs: Date.now() - started }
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
    truncated,
    durationMs: Date.now() - started,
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
  if (name === "TimeoutError") return new Timeout()
  if (name === "AbortError") return new Cancelled()
  return error
}
