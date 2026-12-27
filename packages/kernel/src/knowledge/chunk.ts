/**
 * Splits a converted document into retrieval-sized pieces. A fixed character window cuts through
 * tables and drops the heading a passage belongs to, which costs recall: a row split away from its
 * header has no column names to match. This splitter cuts on block boundaries, repeats a table's
 * header row on every piece, and prefixes each piece with the headings enclosing it.
 */

const HEADING = /^(#{1,6}) /

const levelOf = (line: string) => HEADING.exec(line)?.[1]?.length ?? 0

/** Cuts a block that is longer than the budget anyway, preferring a newline near the cut. */
function hardSplit(text: string, limit: number) {
  const pieces: string[] = []
  let start = 0

  while (start < text.length) {
    let end = Math.min(start + limit, text.length)
    if (end < text.length) {
      const newline = text.lastIndexOf("\n", end)
      if (newline > start + limit / 2) end = newline
    }
    pieces.push(text.slice(start, end))
    start = end
  }

  return pieces
}

/** Keeps the heading chain: a heading replaces every heading at the same or a deeper level. */
function mergeSection(section: ReadonlyArray<string>, lines: ReadonlyArray<string>) {
  const next = Math.min(...lines.map(levelOf))

  return [...section.filter((line) => levelOf(line) < next), ...lines]
}

function isTableStart(lines: ReadonlyArray<string>) {
  return (lines[0] ?? "").trimStart().startsWith("|") && (lines[1] ?? "").includes("---")
}

/** Splits a table by rows, repeating its header so every piece can be read on its own. */
function splitTable(lines: ReadonlyArray<string>, budget: number) {
  const header = lines.slice(0, 2).join("\n")
  const room = Math.max(120, budget - header.length - 1)
  const pieces: string[] = []
  let rows: string[] = []
  let size = 0

  const flush = () => {
    if (rows.length) pieces.push([header, ...rows].join("\n"))
    rows = []
    size = 0
  }

  for (const row of lines.slice(2)) {
    // A single row can exceed the budget on its own; keeping it whole would make an unembeddable
    // piece, so it is cut and every part still carries the header.
    if (row.length > room) {
      flush()
      for (const piece of hardSplit(row, room)) pieces.push([header, piece].join("\n"))
      continue
    }
    if (rows.length && size + row.length + 1 > room) flush()
    rows.push(row)
    size += row.length + 1
  }
  flush()

  return pieces
}

export function splitMarkdown(markdown: string, budget = 400) {
  const chunks: string[] = []
  let section: Array<string> = []
  let prose = ""

  const prefix = () => (section.length ? `${section.join("\n")}\n\n` : "")

  const push = (text: string) => {
    const head = prefix()
    for (const piece of hardSplit(text, Math.max(120, budget - head.length))) chunks.push(head + piece)
  }

  const flush = () => {
    if (prose.trim()) push(prose.trim())
    prose = ""
  }

  for (const block of markdown.split(/\n{2,}/)) {
    const lines = block.split("\n")

    if (lines.every(levelOf)) {
      section = mergeSection(section, lines)
      continue
    }

    if (isTableStart(lines)) {
      flush()
      const head = prefix()
      for (const piece of splitTable(lines, Math.max(160, budget - head.length))) chunks.push(head + piece)
      continue
    }

    if (prose && prose.length + block.length + 2 > budget - prefix().length) flush()
    prose = prose ? `${prose}\n\n${block}` : block
  }

  flush()
  // A document that is headings only still needs to reach the index.
  if (!chunks.length && section.length) chunks.push(section.join("\n"))

  return chunks
}
