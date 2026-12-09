import { Effect } from "effect"
import ExcelJS from "exceljs"
import { cleanMarkdown } from "./clean"
import { rowsToMarkdown } from "./table"

/**
 * Reads a workbook with ExcelJS so merged cells keep their value. A merge stores its content in the
 * top-left cell only, so every other covered cell reads as empty unless it is resolved through
 * `cell.master`; a hand-written XML reader silently drops those values.
 */
export function xlsxToMarkdown(bytes: Uint8Array) {
  return Effect.tryPromise(async () => {
    if (!bytes.length) return ""
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(Buffer.from(bytes) as unknown as ExcelJS.Buffer)

    const sections = workbook.worksheets.flatMap((sheet) => {
      const table = rowsToMarkdown(sheetRows(sheet))

      return table ? [`# ${sheet.name}\n\n${table}`] : []
    })

    return cleanMarkdown(sections.join("\n\n"))
  }).pipe(Effect.orElseSucceed(() => ""))
}

function sheetRows(sheet: ExcelJS.Worksheet) {
  const grid: string[][] = []

  for (let row = 1; row <= sheet.rowCount; row++) {
    const cells: string[] = []
    for (let column = 1; column <= sheet.columnCount; column++) {
      const cell = sheet.getCell(row, column)
      const text = cell.isMerged ? cell.master.text : cell.text
      // A hyperlink cell returns its value model from `text` when its label is rich text, so the
      // raw value is the only place the visible characters survive.
      cells.push(typeof text === "string" ? text : plainText(cell.master.value))
    }
    grid.push(cells)
  }

  return withGroupHeader(grid)
}

/**
 * ExcelJS reads rich text, hyperlinks and formulas as objects. The table only carries the visible
 * characters, so a value that is not already text is unwrapped down to the string it shows.
 */
function plainText(value: ExcelJS.CellValue): string {
  if (typeof value === "string") return value
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  if (value instanceof Date) return value.toISOString()
  if (value === null || value === undefined) return ""
  if ("richText" in value) return value.richText.map((run) => run.text).join("")
  if ("text" in value) return plainText(value.text ?? null)
  if ("result" in value) return plainText(value.result ?? null)

  return ""
}

/**
 * A sheet may carry a grouping row above its real header: the top row holds a label spanning several
 * columns and the row below names each one. Treating the grouping row as the header would label every
 * column with the group and lose the column names, so the two rows become one composite header.
 */
function withGroupHeader(grid: string[][]) {
  const group = grid[0]
  const header = grid[1]
  if (!group || !header || grid.length < 3) return grid
  // A label covering three or more columns is a grouping row. Requiring a run that long keeps an
  // ordinary header with two identically named neighbours from being merged into the first row of
  // data, which would lose it.
  if (longestRun(group) < 3) return grid
  // A half-empty second row is data, not a header.
  if (header.some((cell) => cell.trim() === "")) return grid

  const merged = group.map((cell, index) =>
    [...new Set([cell.trim(), header[index]!.trim()].filter(Boolean))].join(" / "),
  )

  return [merged, ...grid.slice(2)]
}

/** Length of the longest stretch of adjacent columns carrying the same label. */
function longestRun(row: ReadonlyArray<string>) {
  let longest = 0
  let run = 1

  for (let index = 1; index <= row.length; index++) {
    if (index < row.length && row[index] === row[index - 1] && row[index]!.trim() !== "") {
      run++
      continue
    }
    longest = Math.max(longest, run)
    run = 1
  }

  return longest
}
