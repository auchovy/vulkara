/** What the four SQL drivers share: a text table, the notes beside it, and the read-only transaction guard. */

export function table(headers: readonly string[], rows: readonly (readonly unknown[])[]) {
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

export function rowLimitNote(maxRows: number) {
  return `The result reached the row limit (${maxRows} rows); there may be more. Add LIMIT, filters, or aggregation.`
}

/**
 * The read-only transaction is the second defence and it is not optional. If the engine refuses one, the statement
 * does not run: a query that silently degrades to "the statement check is the only guard" is not a read-only tool.
 */
export async function requireReadOnly(work: () => Promise<unknown>) {
  try {
    await work()
  } catch (error) {
    throw new Error(
      `The engine refused a read-only transaction (${describe(error)}); dbro does not run a statement without one.`,
    )
  }
}

export function joinNotes(...notes: (string | undefined)[]) {
  const list = notes.filter((note): note is string => Boolean(note))
  return list.length === 0 ? undefined : list.join("\n")
}

export function describe(error: unknown) {
  return error instanceof Error ? error.message : String(error)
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
