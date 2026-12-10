export * as Executor from "./executor.js"

import * as Dialects from "./dialects.js"
import { Cancelled, Timeout } from "./errors.js"
import { MAX_OUTPUT } from "./output.js"
import dmdb from "dmdb"
import { createConnection, type Connection as MysqlConnection } from "mysql2/promise"
import oracledb from "oracledb"
import { Client } from "pg"

export interface Run {
  readonly dialect: Dialects.SqlDialect
  readonly sql: string
  readonly host: string
  readonly port: number
  readonly user: string
  readonly database?: string
  readonly timeout: number
  readonly maxRows: number
  readonly password?: string
  readonly signal?: AbortSignal
}

export interface Outcome {
  readonly text: string
  readonly durationMs: number
  readonly truncated: boolean
  /** Something the caller should report next to the result, such as hitting the row cap. */
  readonly note?: string
}
/**
 * Runs one already-validated statement. The gate in `gate.ts` decides whether the statement may run at all; this module
 * adds the second defence, a read-only transaction that is always rolled back, and renders the rows as a text table.
 */
export async function run(input: Run): Promise<Outcome> {
  const started = Date.now()
  const result =
    input.dialect === "dm"
      ? await queryDm(input)
      : input.dialect === "mysql"
        ? await queryMysql(input)
        : input.dialect === "pg"
          ? await queryPg(input)
          : await queryOracle(input)
  const truncated = result.text.length > MAX_OUTPUT
  return {
    text: truncated ? result.text.slice(0, MAX_OUTPUT) : result.text,
    durationMs: Date.now() - started,
    truncated,
    ...(result.note === undefined ? {} : { note: result.note }),
  }
}

async function queryDm(input: Run) {
  let connection: dmdb.Connection | undefined
  return perform(input, () => void connection?.close().catch(() => {}), async () => {
    connection = await dmdb.getConnection({
      user: input.user,
      password: input.password ?? "",
      connectString: `${input.host}:${input.port}`,
      autoCommit: false,
    })

    // Session setup runs first; the read-only transaction then guards the statement itself.
    if (input.database) await connection.execute(schemaStatement(input.database))

    const notes: string[] = []
    try {
      await connection.execute("SET TRANSACTION READ ONLY")
    } catch (error) {
      notes.push(`A read-only transaction could not be opened (${message(error)}); the statement check is then the only guard.`)
    }

    const result = await connection.execute<unknown[]>(input.sql, {}, { maxRows: input.maxRows })
    const rows = result.rows ?? []
    const headers = metadataNames(result.metaData)
    const shaped = rows.length > 0 && !Array.isArray(rows[0]) ? toObjectRows(headers, rows) : { headers, rows }
    const note = rows.length >= input.maxRows ? noteFor(input.maxRows) : undefined

    await connection.rollback().catch(() => {})
    return { text: render(shaped.headers, shaped.rows), note: joinNotes(...notes, note) }
  })
}

async function queryMysql(input: Run) {
  let connection: MysqlConnection | undefined
  return perform(input, () => connection?.destroy(), async () => {
    connection = await createConnection({
      host: input.host,
      port: input.port,
      user: input.user,
      password: input.password ?? "",
      database: input.database,
      connectTimeout: Math.round(input.timeout * 1000),
      multipleStatements: false,
      dateStrings: true,
    })

    const notes: string[] = []
    try {
      await connection.query("START TRANSACTION READ ONLY")
    } catch (error) {
      notes.push(`A read-only transaction could not be opened (${message(error)}); the statement check is then the only guard.`)
    }

    const [raw, fields] = await connection.query(input.sql)
    const headers = (fields ?? []).map((field) => field.name)
    const all = Array.isArray(raw) ? raw : []
    const rows = all.slice(0, input.maxRows).map((row) => (Array.isArray(row) ? row : headers.map((name) => (row as Record<string, unknown>)[name])))
    const note = all.length > input.maxRows ? noteFor(input.maxRows) : undefined

    await connection.rollback().catch(() => {})
    return { text: render(headers, rows), note: joinNotes(...notes, note) }
  })
}

async function queryPg(input: Run) {
  const client = new Client({
    host: input.host,
    port: input.port,
    user: input.user,
    password: input.password ?? "",
    database: input.database,
    connectionTimeoutMillis: Math.round(input.timeout * 1000),
  })
  return perform(input, () => void client.end().catch(() => {}), async () => {
    await client.connect()

    const notes: string[] = []
    try {
      await client.query("BEGIN")
      await client.query("SET TRANSACTION READ ONLY")
      await client.query(`SET LOCAL statement_timeout = ${Math.round(input.timeout * 1000)}`)
    } catch (error) {
      notes.push(`A read-only transaction could not be opened (${message(error)}); the statement check is then the only guard.`)
    }

    const result = await client.query(input.sql)
    const headers = result.fields.map((field) => field.name)
    const rows = result.rows.slice(0, input.maxRows).map((row) => headers.map((name) => row[name]))
    const note = result.rows.length > input.maxRows ? noteFor(input.maxRows) : undefined

    await client.query("ROLLBACK").catch(() => {})
    return { text: render(headers, rows), note: joinNotes(...notes, note) }
  })
}

async function queryOracle(input: Run) {
  let connection: oracledb.Connection | undefined
  return perform(input, () => void connection?.break().catch(() => {}), async () => {
    connection = await oracledb.getConnection({
      user: input.user,
      password: input.password ?? "",
      connectString: `${input.host}:${input.port}/${input.database ?? ""}`,
    })
    connection.callTimeout = Math.max(1, input.timeout) * 1000

    const notes: string[] = []
    try {
      await connection.execute("SET TRANSACTION READ ONLY")
    } catch (error) {
      notes.push(`A read-only transaction could not be opened (${message(error)}); the statement check is then the only guard.`)
    }

    const result = await connection.execute<unknown[]>(input.sql, {}, {
      maxRows: input.maxRows + 1,
      outFormat: oracledb.OUT_FORMAT_ARRAY,
    })
    const rows = (result.rows ?? []).slice(0, input.maxRows)
    const headers = (result.metaData ?? []).map((column) => column.name)
    const note = (result.rows?.length ?? 0) > input.maxRows ? noteFor(input.maxRows) : undefined

    await connection.rollback().catch(() => {})
    return { text: render(headers, rows), note: joinNotes(...notes, note) }
  })
}

/**
 * Enforces the overall budget and the caller's abort signal. Each driver also gets its own timeout where the protocol
 * supports one; this race is the backstop, and closing the connection is what unblocks a wedged driver.
 */
async function perform<T>(input: Run, close: () => void, work: () => Promise<T>): Promise<T> {
  if (input.signal?.aborted) throw new Cancelled()
  const abort = () => close()
  input.signal?.addEventListener("abort", abort, { once: true })
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => {
        close()
        reject(new Timeout())
      },
      input.timeout * 1000 + 5_000,
    )
  })

  try {
    const result = await Promise.race([work(), deadline])
    if (input.signal?.aborted) throw new Cancelled()
    return result
  } finally {
    clearTimeout(timer)
    input.signal?.removeEventListener("abort", abort)
  }
}

/** A fixed-width text table, so prompts and skills read results the same way on every SQL engine. */
function render(headers: readonly string[], rows: readonly (readonly unknown[])[]) {
  if (headers.length === 0) return "OK"
  const names = headers.map((header) => (header === undefined || header === null ? "NULL" : String(header)))
  const cells = rows.map((row) => names.map((_, index) => cell(row[index])))
  const widths = names.map((name) => name.length)
  for (const row of cells) row.forEach((value, index) => (widths[index] = Math.max(widths[index]!, value.length)))

  const line = `+${widths.map((width) => "-".repeat(width + 2)).join("+")}+`
  return [
    line,
    `| ${names.map((name, index) => name.padEnd(widths[index]!)).join(" | ")} |`,
    line,
    ...cells.map((row) => `| ${row.map((value, index) => value.padEnd(widths[index]!)).join(" | ")} |`),
    line,
    `(${rows.length} rows)`,
  ].join("\n")
}

function cell(value: unknown) {
  if (value === undefined || value === null) return ""
  if (Buffer.isBuffer(value)) return `[Buffer ${value.byteLength} bytes]`
  if (value instanceof Date) return value.toISOString()
  if (typeof value === "object") {
    try {
      return JSON.stringify(value)
    } catch {
      return String(value)
    }
  }
  return String(value)
}

/** 达梦 returns column names through `metaData`, which may be flat or one array per result set. */
function metadataNames(metaData: unknown) {
  if (!Array.isArray(metaData)) return []
  return metaData.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return []
    if (Array.isArray(entry)) return entry.flatMap((item) => (item && typeof item === "object" && "name" in item ? [String(item.name)] : []))
    return "name" in entry ? [String(entry.name)] : []
  })
}

/** 达梦 returns row objects unless `outFormat` asks for arrays. */
function toObjectRows(headers: readonly string[], rows: readonly unknown[]) {
  const names = headers.length > 0 ? headers : Object.keys((rows[0] ?? {}) as object)
  return {
    headers: names,
    rows: rows.map((row) => names.map((name) => (row as Record<string, unknown>)[name])),
  }
}

function schemaStatement(schema: string) {
  return /^[A-Za-z_][A-Za-z0-9_$#]*$/.test(schema)
    ? `SET SCHEMA ${schema}`
    : `SET SCHEMA "${schema.replaceAll('"', '""')}"`
}

function noteFor(maxRows: number) {
  return `The result reached the row limit (${maxRows} rows); there may be more. Add LIMIT, filters, or aggregation.`
}

function joinNotes(...notes: (string | undefined)[]) {
  const list = notes.filter((note): note is string => Boolean(note))
  return list.length === 0 ? undefined : list.join("\n")
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}
