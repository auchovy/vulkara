import type { Dialect } from "./dialect.js"

/** Cap on the rendered text a tool hands back to the model. */
export const MAX_OUTPUT = 200_000

/** The statement could change state; the driver refuses it before touching the network. */
export class Rejected extends Error {
  override readonly name = "Rejected"
}

/** The statement did not finish inside the connection's timeout. */
export class Timeout extends Error {
  override readonly name = "Timeout"
}

/** The caller aborted the statement. */
export class Cancelled extends Error {
  override readonly name = "Cancelled"
}

/** Everything needed to reach an engine, and nothing about what to run on it. */
export interface Connection {
  readonly host: string
  readonly port: number
  readonly user: string
  readonly password?: string
  /** Database, schema, service name or Redis index, depending on the dialect. */
  readonly database?: string
  readonly secure?: boolean
  readonly timeout: number
}

export interface Request {
  readonly connection: Connection
  /** Written in the engine's own language: SQL, a Redis command, or an HTTP request line. */
  readonly statement: string
  /** JSON body for an HTTP read that takes one; only the HTTP drivers use it. */
  readonly body?: string
  readonly maxRows: number
  readonly signal?: AbortSignal
}

export interface Result {
  /** The statement as it was sent, after the driver normalized it. */
  readonly statement: string
  readonly text: string
  readonly durationMs: number
  readonly truncated: boolean
  /** Something to report next to the result, such as hitting the row cap. */
  readonly note?: string
}

/**
 * The one interface the tools use. A driver owns its engine's statement language, its read-only rules and its
 * transport; nothing outside `drivers/` knows which engine is behind a call.
 */
export interface Driver {
  readonly dialect: Dialect
  /** Statements a health check runs, cheapest first. */
  readonly probe: readonly string[]
  /** Validates the statement, then runs it read-only. Throws `Rejected` for anything that could write. */
  run(request: Request): Promise<Result>
}

/** Ends every driver's `run`: the same truncation and timing for all eight engines. */
export function finish(started: number, statement: string, text: string, note?: string): Result {
  const truncated = text.length > MAX_OUTPUT
  return {
    statement,
    text: truncated ? text.slice(0, MAX_OUTPUT) : text,
    durationMs: Date.now() - started,
    truncated,
    ...(note === undefined ? {} : { note }),
  }
}

/**
 * Enforces the connection's timeout and the caller's abort signal. The deadline is exactly the timeout the caller
 * asked for; each driver also sets its own protocol timeout where the client supports one, so the server usually
 * cancels first and this race only catches a wedged socket. An abort rejects here even if the driver ignores `close`.
 */
export async function budget<T>(request: Request, close: () => void, work: () => Promise<T>): Promise<T> {
  if (request.signal?.aborted) throw new Cancelled()

  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => {
        close()
        reject(new Timeout())
      },
      Math.max(0, request.connection.timeout * 1000),
    )
  })
  const cancelled = new Promise<never>((_, reject) => {
    if (!request.signal) return
    onAbort = () => {
      close()
      reject(new Cancelled())
    }
    request.signal.addEventListener("abort", onAbort, { once: true })
  })

  try {
    return await Promise.race([work(), deadline, cancelled])
  } finally {
    clearTimeout(timer)
    if (onAbort) request.signal?.removeEventListener("abort", onAbort)
  }
}
