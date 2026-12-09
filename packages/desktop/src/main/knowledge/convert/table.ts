/**
 * Markdown tables cannot carry row or column spans, so a spanned cell is expanded into every grid
 * position it covers. Losing the span is a display compromise; dropping the value would lose data.
 */

/** One table cell with the span it declares in HTML. */
type Cell = { text: string; colspan: number; rowspan: number }

/** Escapes the cell separator, which would otherwise start a new column. */
function escapeCell(value: string) {
  return value.replace(/\|/g, "\\|")
}

/** Turns a rectangular block of rows into a pipe table, dropping rows and columns left empty. */
export function rowsToMarkdown(rows: ReadonlyArray<ReadonlyArray<string>>) {
  const filled = rows
    .map((row) => row.map((cell) => cell.replace(/\s+/g, " ").trim()))
    .filter((row) => row.some((cell) => cell.length > 0))
  if (!filled.length) return ""

  const width = Math.max(...filled.map((row) => row.length))
  const columns = Array.from({ length: width }, (_, index) => index).filter((index) =>
    filled.some((row) => (row[index] ?? "").length > 0),
  )
  if (!columns.length) return ""

  const lines = filled.map((row) => `| ${columns.map((index) => escapeCell(row[index] ?? "")).join(" | ")} |`)
  lines.splice(1, 0, `| ${columns.map(() => "---").join(" | ")} |`)

  return lines.join("\n")
}

const stripHtml = (html: string) =>
  html
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim()

function tableToMarkdown(table: string) {
  const rows: Cell[][] = [...table.matchAll(/<tr[\s\S]*?<\/tr>/gi)].map((row) =>
    [...row[0].matchAll(/<t([dh])\b([^>]*)>([\s\S]*?)<\/t\1>/gi)].map((cell) => ({
      text: stripHtml(cell[3]!),
      colspan: Number(/colspan\s*=\s*"(\d+)"/i.exec(cell[2]!)?.[1] ?? 1),
      rowspan: Number(/rowspan\s*=\s*"(\d+)"/i.exec(cell[2]!)?.[1] ?? 1),
    })),
  )
  if (!rows.length) return ""

  const width = Math.max(...rows.map((row) => row.reduce((sum, cell) => sum + cell.colspan, 0)))
  // A lone full-width first cell is a caption, not a header: keeping it as one would leave the
  // header row with the wrong number of columns and shift every value.
  const caption =
    rows[0]!.length === 1 && rows[0]![0]!.colspan >= width && rows.length > 1 ? rows.shift()![0]!.text : undefined

  const grid: string[][] = []
  rows.forEach((cells, r) => {
    const line = (grid[r] ??= [])
    let column = 0
    for (const cell of cells) {
      while (line[column] !== undefined) column++
      for (let dr = 0; dr < cell.rowspan; dr++)
        for (let dc = 0; dc < cell.colspan; dc++) (grid[r + dr] ??= [])[column + dc] = cell.text
      column += cell.colspan
    }
  })

  const markdown = rowsToMarkdown(grid.map((row) => Array.from({ length: width }, (_, index) => row[index] ?? "")))
  if (!markdown) return ""

  return caption ? `**${caption}**\n\n${markdown}` : markdown
}

/**
 * Pulls tables out of the HTML before Markdown conversion. Turndown flattens the line breaks inside
 * a table, which collapses every row into one line, so each table is serialized here and restored
 * after the rest of the HTML has been converted.
 */
export function extractTables(html: string) {
  const tables: string[] = []
  const replaced = html.replace(/<table[\s\S]*?<\/table>/gi, (table) => {
    tables.push(tableToMarkdown(table))
    return `\n\nTBLTOKEN${tables.length - 1}END\n\n`
  })

  return {
    html: replaced,
    restore: (markdown: string) =>
      markdown.replace(/TBLTOKEN(\d+)END/g, (_, index: string) => tables[Number(index)] ?? ""),
  }
}
