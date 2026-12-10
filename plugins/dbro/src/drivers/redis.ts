import Redis from "ioredis"
import { budget, finish, Rejected, type Driver } from "../driver.js"

/**
 * Commands that only read. Everything absent is refused, including the plausible-but-stateful ones: `KEYS` blocks the
 * server, `SORT` can STORE, `GETEX`/`GETDEL` write, and `EVAL`/`SCRIPT`/`FUNCTION` run arbitrary code. Commands that
 * reveal server internals (`CONFIG`, `CLIENT`, `DEBUG`, `SLOWLOG`, `ACL`, `COMMAND`) stay out as well.
 */
const WHOLE = new Set([
  "get", "mget", "strlen", "getrange", "substr", "lcs", "exists", "type", "ttl", "pttl",
  "expiretime", "pexpiretime", "randomkey", "dbsize", "sort_ro",
  "hget", "hmget", "hgetall", "hlen", "hexists", "hkeys", "hvals", "hstrlen", "hrandfield",
  "smembers", "sismember", "smismember", "scard", "srandmember", "sinter", "sintercard", "sunion", "sdiff",
  "zrange", "zrangebyscore", "zrevrange", "zrevrangebyscore", "zrangebylex", "zrevrangebylex", "zcard",
  "zscore", "zmscore", "zrank", "zrevrank", "zcount", "zlexcount", "zrandmember", "zinter", "zunion",
  "zdiff", "zintercard",
  "lrange", "llen", "lindex", "lpos",
  "xrange", "xrevrange", "xlen",
  "info", "ping", "echo", "time",
  "pfcount", "geopos", "geodist", "geohash", "geosearch", "georadius_ro", "georadiusbymember_ro",
  "bitcount", "bitpos", "getbit",
  "scan", "hscan", "sscan", "zscan",
  "ft.search", "ft.aggregate", "ft.info", "ft.explain", "ft._list",
  "ts.range", "ts.revrange", "ts.mrange", "ts.mrevrange", "ts.info", "ts.queryindex",
])

/** Commands whose first argument selects the operation, with the subcommands that only read. */
const SUBCOMMAND: Record<string, readonly string[]> = {
  object: ["encoding", "refcount", "idletime", "freq"],
  memory: ["usage"],
  xinfo: ["stream", "groups", "consumers"],
}

/** The JSON module puts the operation in the command name itself: `JSON.GET`, `JSON.SET`. */
const JSON_READ = new Set(["get", "mget", "type", "arrlen", "objlen", "objkeys", "strlen", "arrindex", "arrslice"])

/** Splits `HGETALL "orders:42"` into a command and its arguments, honouring quotes and backslash escapes. */
export function tokenize(statement: string) {
  const tokens: string[] = []
  let current = ""
  let started = false
  let quote: string | undefined
  let index = 0

  const push = () => {
    if (!started) return
    tokens.push(current)
    current = ""
    started = false
  }

  while (index < statement.length) {
    const char = statement[index]!
    if (quote) {
      if (char === "\\" && index + 1 < statement.length) {
        current += statement[index + 1]
        index += 2
        continue
      }
      if (char === quote) {
        quote = undefined
        index += 1
        continue
      }
      current += char
      index += 1
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      started = true
      index += 1
      continue
    }
    if (/\s/.test(char)) {
      push()
      index += 1
      continue
    }
    current += char
    started = true
    index += 1
  }
  push()
  return tokens
}

/** Validates a statement and returns the command and arguments to send; throws `Rejected` for anything that is not a read. */
export function check(statement: string) {
  const [command = "", ...args] = tokenize(statement)
  const name = command.toLowerCase()
  if (!name) throw new Rejected("There is no Redis command to run.")

  if (name.startsWith("json.")) {
    const sub = name.slice("json.".length)
    if (!JSON_READ.has(sub)) throw new Rejected(`JSON.${sub.toUpperCase()} is not a read; only ${[...JSON_READ].map((each) => `JSON.${each.toUpperCase()}`).join(" / ")} are allowed.`)
    return { command: name, args }
  }

  const allowed = SUBCOMMAND[name]
  if (allowed) {
    const sub = (args[0] ?? "").toLowerCase()
    if (!allowed.includes(sub))
      throw new Rejected(`${name.toUpperCase()} only allows ${allowed.map((each) => each.toUpperCase()).join(" / ")}.`)
    return { command: name, args }
  }

  if (!WHOLE.has(name))
    throw new Rejected(
      `"${name.toUpperCase()}" is not a read-only Redis command. Use SCAN instead of KEYS, and read commands such as GET, HGETALL, LRANGE, ZRANGE, SMEMBERS, XRANGE or FT.SEARCH.`,
    )
  return { command: name, args }
}

export const redis: Driver = {
  dialect: "redis",
  probe: ["PING"],
  async run(request) {
    const started = Date.now()
    const { command, args } = check(request.statement)
    const { connection } = request

    const client = new Redis({
      host: connection.host,
      port: connection.port,
      username: connection.user || undefined,
      password: connection.password || undefined,
      db: databaseIndex(connection.database),
      lazyConnect: true,
      connectTimeout: Math.max(1, connection.timeout) * 1000,
      // The request budget is the only deadline: a protocol timeout would reject with a driver message instead.
      commandTimeout: 0,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      retryStrategy: () => null,
      ...(connection.secure ? { tls: {} } : {}),
    })
    // ioredis reports connection failures as an `error` event as well as a rejection; without a listener Bun prints
    // an "Unhandled error event" line even though `run` handles the failure.
    client.on("error", () => {})

    try {
      const reply = await budget(request, () => client.disconnect(), async () => {
        await client.connect()
        return client.call(command, ...args)
      })
      return finish(started, request.statement.trim(), render(reply, command))
    } finally {
      client.disconnect()
    }
  },
}

function databaseIndex(value: string | undefined) {
  if (value === undefined || value === "") return 0
  const index = Number(value)
  // A bad index is a configuration mistake, not a write attempt; saying "rejected" would send the model down the
  // wrong path.
  if (!Number.isInteger(index) || index < 0)
    throw new Error(`The Redis database must be a non-negative integer, got "${value}".`)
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

/** `HGETALL` returns a flat [field, value, ...] array; present it as an object. */
function pairs(values: readonly unknown[]) {
  const result: Record<string, unknown> = {}
  for (let index = 0; index < values.length; index += 2) result[String(values[index])] = values[index + 1]
  return result
}
