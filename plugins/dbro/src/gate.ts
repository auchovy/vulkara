export * as Gate from "./gate.js"

import type { Sql } from "./dialect.js"

/**
 * The read-only gate: the first of three defences, together with the read-only transaction in `executor.ts` and the
 * database itself. Only a single select-shaped statement gets past it.
 *
 * The scanner walks the SQL once and keeps two views of each statement: `raw` is what runs, `code` has every string,
 * quoted identifier and comment blanked out. Keyword checks run on `code`, so `select 'into'` is not a false positive
 * while `select 1 into t` is still caught.
 */

/**
 * The first keyword each engine admits. `explain` is left out for 达梦 and Oracle: their EXPLAIN statements can write to
 * a plan table, which would make a "read-only" call mutate the database.
 */
const ALLOWED_FIRST: Record<Sql, ReadonlySet<string>> = {
  dm: new Set(["select", "show", "desc", "describe"]),
  mysql: new Set(["select", "show", "desc", "describe", "explain"]),
  pg: new Set(["select", "show", "desc", "describe", "explain"]),
  oracle: new Set(["select"]),
}

const FORBIDDEN =
  /\binto\b|\bfor\s+update\b|\bfor\s+share\b|\block\s+in\s+share\s+mode\b|\bnextval\s*\(|\bsetval\s*\(|\bpg_(?:terminate|cancel)_backend\b|\bdblink_exec\b|\blo_(?:import|export|unlink|create)\b/i

/** Raised when the statement is not one the read-only entry point admits. */
export class Rejected extends Error {}

interface Statement {
  /** The text to execute, comments included, trailing semicolon removed. */
  readonly raw: string
  /** The same statement with literals, quoted identifiers and comments removed, for keyword checks. */
  readonly code: string
}

/** Validates the statement and returns the text to execute. */
export function check(sql: string, dialect: Sql) {
  const statements = split(sql, dialect)
  if (statements.length === 0) throw new Rejected("There is no SQL to run.")
  if (statements.length > 1) throw new Rejected(`Exactly one statement is allowed; found ${statements.length}.`)

  const statement = statements[0]!
  const allowed = ALLOWED_FIRST[dialect]
  const first = /^[A-Za-z]+/.exec(statement.code.trim())
  if (!first || !allowed.has(first[0].toLowerCase()))
    throw new Rejected(
      `Only ${[...allowed].join(" / ")} is allowed on ${dialect}; got: ${statement.code.trim().slice(0, 40)}`,
    )

  const forbidden = FORBIDDEN.exec(statement.code)
  if (forbidden) throw new Rejected(`The statement contains a write-shaped form: ${forbidden[0]}`)

  return statement.raw.trim()
}

function split(sql: string, dialect: Sql) {
  const statements: Statement[] = []
  let raw = ""
  let code = ""
  let index = 0

  const push = () => {
    if (code.trim()) statements.push({ raw, code })
    raw = ""
    code = ""
  }

  while (index < sql.length) {
    const char = sql[index]!
    const next = sql[index + 1]

    if ((char === "-" && next === "-") || (dialect === "mysql" && char === "#")) {
      const end = sql.indexOf("\n", index)
      const stop = end < 0 ? sql.length : end
      raw += sql.slice(index, stop)
      index = stop
      continue
    }

    if (char === "/" && next === "*") {
      const end = sql.indexOf("*/", index + 2)
      const stop = end < 0 ? sql.length : end + 2
      raw += sql.slice(index, stop)
      // MySQL executes `/*! ... */` as code. Scanning its body keeps a statement separator or a write-shaped form
      // hidden inside it from slipping past the gate.
      if (dialect === "mysql" && sql[index + 2] === "!") {
        const parts = split(sql.slice(index + 3, end < 0 ? sql.length : end), dialect)
        if (parts.length > 1) throw new Rejected("An executable comment contains a statement separator.")
        if (parts[0]) code += ` ${parts[0].code}`
      }
      index = stop
      continue
    }

    if (startsAlternativeQuote(sql, index, dialect)) {
      const stop = alternativeQuoteEnd(sql, index)
      raw += sql.slice(index, stop)
      code += " "
      index = stop
      continue
    }

    if (char === "'" || char === '"' || (dialect === "mysql" && char === "`")) {
      const stop = skipQuoted(sql, index, char, dialect)
      raw += sql.slice(index, stop)
      code += " "
      index = stop
      continue
    }

    if (dialect === "pg" && char === "$") {
      const tag = /^\$[A-Za-z_0-9]*\$/.exec(sql.slice(index))?.[0]
      if (tag) {
        const end = sql.indexOf(tag, index + tag.length)
        const stop = end < 0 ? sql.length : end + tag.length
        raw += sql.slice(index, stop)
        code += " "
        index = stop
        continue
      }
    }

    if (char === ";") {
      push()
      index += 1
      continue
    }

    raw += char
    code += char
    index += 1
  }

  push()
  return statements
}

/**
 * Oracle and 达梦 accept `q'[...]'` alternative quoting, where the delimiter decides the end and inner quotes are
 * literal. Without this the scanner would close the string at the first inner quote and read the rest as code — the
 * direction that turns a string into something that looks executable.
 */
function startsAlternativeQuote(sql: string, index: number, dialect: Sql) {
  if (dialect !== "oracle" && dialect !== "dm") return false
  const char = sql[index]
  if (char !== "q" && char !== "Q") return false
  if (sql[index + 1] !== "'") return false
  if (/[A-Za-z0-9_$#]/.test(sql[index - 1] ?? " ")) return false
  const open = sql[index + 2]
  return open !== undefined && !/['\s]/.test(open)
}

function alternativeQuoteEnd(sql: string, start: number) {
  const open = sql[start + 2]!
  const close = open === "[" ? "]" : open === "{" ? "}" : open === "(" ? ")" : open === "<" ? ">" : open
  const end = sql.indexOf(`${close}'`, start + 3)
  return end < 0 ? sql.length : end + 2
}

/** Returns the index just past the closing quote, honouring both doubled quotes and backslash escapes. */
function skipQuoted(sql: string, start: number, quote: string, dialect: Sql) {
  // MySQL strings and PostgreSQL E'' strings treat a backslash as an escape; standard PostgreSQL strings do not.
  const backslash =
    dialect === "mysql" || (quote === "'" && /[Ee]$/.test(sql.slice(0, start)) && !/[A-Za-z0-9_$]/.test(sql[start - 2] ?? ""))
  let index = start + 1
  while (index < sql.length) {
    const char = sql[index]!
    if (backslash && char === "\\") {
      index += 2
      continue
    }
    if (char === quote) {
      if (sql[index + 1] === quote) {
        index += 2
        continue
      }
      return index + 1
    }
    index += 1
  }
  return sql.length
}
