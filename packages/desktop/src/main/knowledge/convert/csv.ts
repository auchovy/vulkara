import { cleanMarkdown } from "./clean"
import { rowsToMarkdown } from "./table"

/** A delimited export longer than this is cut rather than read into memory in full. */
const MAX_SOURCE_LENGTH = 2_000_000

/** Converts a CSV or TSV file to a Markdown table, honouring quoted fields and embedded newlines. */
export function csvToMarkdown(text: string, delimiter: "," | "\t") {
  return cleanMarkdown(rowsToMarkdown(splitDelimited(text.slice(0, MAX_SOURCE_LENGTH), delimiter)))
}

function splitDelimited(text: string, delimiter: string) {
  const rows: Array<Array<string>> = []
  let row: Array<string> = []
  let cell = ""
  let quoted = false

  for (let index = 0; index < text.length; index++) {
    const character = text[index]!

    if (quoted) {
      if (character !== '"') {
        cell += character
        continue
      }
      // Two quotes inside a quoted field mean one literal quote.
      if (text[index + 1] === '"') {
        cell += '"'
        index++
        continue
      }
      quoted = false
      continue
    }

    if (character === '"') {
      quoted = true
      continue
    }
    if (character === delimiter) {
      row.push(cell)
      cell = ""
      continue
    }
    if (character === "\n") {
      row.push(cell)
      rows.push(row)
      row = []
      cell = ""
      continue
    }
    if (character === "\r") continue
    cell += character
  }

  if (cell.length > 0 || row.length > 0) {
    row.push(cell)
    rows.push(row)
  }

  return rows
}
