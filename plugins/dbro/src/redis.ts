export * as RedisClient from "./redis.js"

import * as Errors from "./errors.js"
import { MAX_OUTPUT } from "./output.js"
import Redis from "ioredis"

/** Raised when a command is not on the read-only list. */
export class Rejected extends Error {}

export interface Run {
  readonly host: string
  readonly port: number
  readonly user?: string
  readonly password?: string
  /** Redis logical database, 0 by default. */
  readonly database?: string
  readonly secure?: boolean
  readonly timeout: number
  readonly command: string
  readonly args: readonly string[]
  readonly signal?: AbortSignal
}

export interface Outcome {
  readonly text: string
  readonly durationMs: number
  readonly truncated: boolean
}

/**
 * Commands that only read. Everything absent is refused, including the plausible-but-stateful ones: `KEYS` blocks the
 * server, `SORT` can STORE, `GETEX`/`GETDEL` write, and `EVAL`/`SCRIPT`/`FUNCTION` run arbitrary code. Commands that
 * reveal server internals (`CONFIG`, `CLIENT`, `DEBUG`, `SLOWLOG`, `ACL`, `COMMAND`) stay out as well.
 */
const WHOLE = new Set([
  "get",
  "mget",
  "strlen",
  "getrange",
  "substr",
  "lcs",
  "exists",
  "type",
  "ttl",
  "pttl",
  "expiretime",
  "pexpiretime",
  "randomkey",
  "dbsize",
  "sort_ro",
  "hget",
  "hmget",
  "hgetall",
  "hlen",
  "hexists",
  "hkeys",
  "hvals",
  "hstrlen",
  "hrandfield",
  "smembers",
  "sismember",
  "smismember",
  "scard",
  "srandmember",
  "sinter",
  "sintercard",
  "sunion",
  "sdiff",
  "zrange",
  "zrangebyscore",
  "zrevrange",
  "zrevrangebyscore",
  "zrangebylex",
  "zrevrangebylex",
  "zcard",
  "zscore",
  "zmscore",
  "zrank",
  "zrevrank",
  "zcount",
  "zlexcount",
  "zrandmember",
  "zinter",
  "zunion",
  "zdiff",
  "zintercard",
  "lrange",
  "llen",
  "lindex",
  "lpos",
  "xrange",
  "xrevrange",
  "xlen",
  "info",
  "ping",
  "echo",
  "time",
  "pfcount",
  "geopos",
  "geodist",
  "geohash",
  "geosearch",
  "georadius_ro",
  "georadiusbymember_ro",
  "bitcount",
  "bitpos",
  "getbit",
  "scan",
  "hscan",
  "sscan",
  "zscan",
  "ft.search",
  "ft.aggregate",
  "ft.info",
  "ft.explain",
  "ft._list",
  "ts.range",
  "ts.revrange",
  "ts.mrange",
  "ts.mrevrange",
  "ts.info",
  "ts.queryindex",
])

/** Commands whose first argument selects the operation, with the subcommands that only read. */
const SUBCOMMAND: Record<string, readonly string[]> = {
  object: ["encoding", "refcount", "idletime", "freq"],
  memory: ["usage"],
  xinfo: ["stream", "groups", "consumers"],
  json: ["get", "mget", "type", "arrlen", "objlen", "objkeys", "strlen", "arrindex", "arrslice"],
}

/** Validates the command and returns it lowercased; throws `Rejected` for anything that is not a read. */
export function check(command: string, args: readonly string[]) {
  const name = command.trim().toLowerCase()
  if (!name) throw new Rejected("There is no Redis command to run.")

  const allowed = SUBCOMMAND[name]
  if (allowed) {
    const sub = (args[0] ?? "").toLowerCase()
    if (!allowed.includes(sub))
      throw new Rejected(`${name.toUpperCase()} only allows ${allowed.map((each) => each.toUpperCase()).join(" / ")}.`)
    return name
  }

  if (!WHOLE.has(name))
    throw new Rejected(
      `"${name.toUpperCase()}" is not a read-only Redis command. This tool has no write path; use SCAN instead of KEYS, and read commands such as GET, HGETALL, LRANGE, ZRANGE, SMEMBERS, XRANGE or FT.SEARCH.`,
    )
  return name
}

export async function run(input: Run): Promise<Outcome> {
  const started = Date.now()
  const command = check(input.command, input.args)
  const database = databaseIndex(input.database)

  const client = new Redis({
    host: input.host,
    port: input.port,
    username: input.user || undefined,
    password: input.password || undefined,
    db: database,
    lazyConnect: true,
    connectTimeout: Math.max(1, input.timeout) * 1000,
    commandTimeout: Math.max(1, input.timeout) * 1000,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    retryStrategy: () => null,
    ...(input.secure ? { tls: {} } : {}),
  })

  // ioredis reports connection failures as an `error` event as well as a rejection; without a listener Bun prints an
  // "Unhandled error event" line even though `run` handles the failure.
  client.on("error", () => {})

  const abort = () => client.disconnect()
  if (input.signal?.aborted) {
    client.disconnect()
    throw new Errors.Cancelled()
  }
  input.signal?.addEventListener("abort", abort, { once: true })

  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      client.disconnect()
      reject(new Errors.Timeout())
    }, Math.max(1, input.timeout) * 1000)
  })

  try {
    const reply = await Promise.race([
      (async () => {
        await client.connect()
        return client.call(command, ...input.args)
      })(),
      deadline,
    ])
    const text = render(reply, command)
    const truncated = text.length > MAX_OUTPUT
    return { text: truncated ? text.slice(0, MAX_OUTPUT) : text, durationMs: Date.now() - started, truncated }
  } finally {
    clearTimeout(timer)
    input.signal?.removeEventListener("abort", abort)
    client.disconnect()
  }
}

function databaseIndex(value: string | undefined) {
  if (value === undefined || value === "") return 0
  const index = Number(value)
  if (!Number.isInteger(index) || index < 0)
    throw new Rejected(`The Redis database must be a non-negative integer, got "${value}".`)
  return index
}

/** Replies are data: scalar replies print as-is, containers as JSON so key order and nesting stay readable. */
function render(reply: unknown, command: string) {
  if (reply === null || reply === undefined) return "(nil)"
  if (typeof reply === "string") return reply
  if (typeof reply === "number" || typeof reply === "bigint") return String(reply)
  if (Buffer.isBuffer(reply)) return `[Buffer ${reply.byteLength} bytes]`
  if (command === "hgetall" && Array.isArray(reply)) return JSON.stringify(pairs(reply), null, 2)
  return JSON.stringify(reply, (_key, value) => (typeof value === "bigint" ? value.toString() : value), 2)
}

/** `HGETALL` through `call` returns a flat [field, value, ...] array; present it as an object. */
function pairs(values: readonly unknown[]) {
  const result: Record<string, unknown> = {}
  for (let index = 0; index < values.length; index += 2) result[String(values[index])] = values[index + 1]
  return result
}
