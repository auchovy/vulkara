// PMT ISSUE [261225]: statement splitting, ranges, axis ticks and value formatting are shared by the 2D and 3D
// plot engines, so both read the same LaTeX statement syntax.
import { CONSTANTS, FUNCTIONS, GREEK_COMMANDS, POINT_FUNCTIONS } from "./expr"

export type Range = { readonly min: number; readonly max: number; readonly step: number }

export type StatementLine = { readonly line: number; readonly text: string }

export function niceStep(raw: number): number {
  if (!(raw > 0) || !Number.isFinite(raw)) return 1
  const power = 10 ** Math.floor(Math.log10(raw))
  const fraction = raw / power

  return (fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10) * power
}

/** Tick values for one axis: at most `target` intervals, at the nearest 1/2/5 × 10^n step. */
export function axisTicks(min: number, max: number, target: number): readonly number[] {
  const step = niceStep((max - min) / Math.max(1, target))
  const first = Math.ceil(min / step - 1e-9)
  const last = Math.floor(max / step + 1e-9)

  if (last < first) return []

  return Array.from({ length: last - first + 1 }, (_, index) => {
    const value = Number(((first + index) * step).toPrecision(12))

    return value === 0 ? 0 : value
  })
}

/** Tick label with floating-point noise removed; `-0` reads as `0`. */
export function formatTick(value: number): string {
  const rounded = Number(value.toPrecision(10))

  return rounded === 0 ? "0" : String(rounded)
}

/** Value readout for derived variables and point coordinates, with at most two decimal places. */
export function formatValue(value: number): string {
  if (!Number.isFinite(value)) return "—"
  // PMT ISSUE [261225]: readouts showed six significant digits; cap them at two decimals as the user asked.
  const rounded = Number(value.toFixed(2))

  return rounded === 0 ? "0" : String(rounded)
}

export function defaultRange(value: number): Range {
  const magnitude = Number.isFinite(value) ? Math.abs(value) : 1
  const span = Math.max(10, Math.ceil((magnitude * 2) / 10) * 10)

  return { min: -span, max: span, step: niceStep((span * 2) / 200) }
}

const NUMBER_PATTERN = "[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?"

const RANGE = new RegExp(
  `^(.*?)\\s*\\[\\s*(${NUMBER_PATTERN})\\s*,\\s*(${NUMBER_PATTERN})\\s*(?:,\\s*(${NUMBER_PATTERN})\\s*)?\\]\\s*$`,
)

export function extractRange(source: string):
  | { readonly kind: "none" }
  | { readonly kind: "invalid" }
  | { readonly kind: "range"; readonly source: string; readonly range: Range } {
  if (!source.trimEnd().endsWith("]")) return { kind: "none" }
  const match = RANGE.exec(source)

  if (!match) return { kind: "invalid" }
  const min = Number(match[2])
  const max = Number(match[3])
  const step = match[4] === undefined ? niceStep((max - min) / 200) : Number(match[4])

  if (!Number.isFinite(min) || !Number.isFinite(max) || !Number.isFinite(step) || min >= max || step <= 0)
    return { kind: "invalid" }
  const expression = (match[1] ?? "").trim()

  if (!expression) return { kind: "invalid" }

  return { kind: "range", source: expression, range: { min, max, step } }
}

// PMT ISSUE [261225]: match the expression lexer's names: a letter start, letters and digits, then at most one `_`
// subscript. A leading `_` is not a name in LaTeX input, so assignments and calls reject it here too.
export const NAME_SOURCE = "[\\p{L}][\\p{L}0-9]*(?:_[\\p{L}0-9]+)?"

export const NAME = new RegExp(`^${NAME_SOURCE}$`, "u")

export const isReserved = (name: string) =>
  CONSTANTS.has(name) || FUNCTIONS.has(name) || POINT_FUNCTIONS.has(name)

export function stripComment(line: string): string {
  // PMT ISSUE [261225]: `%` is the LaTeX comment marker; an escaped `\%` stays in the line.
  for (let index = 0; index < line.length; index++) {
    if (line[index] === "%" && line[index - 1] !== "\\") return line.slice(0, index)
  }

  return line
}

export function findTopLevel(text: string, target: string): number {
  let braces = 0
  let parens = 0

  for (let index = 0; index < text.length; index++) {
    const char = text[index] ?? ""

    if (char === "\\") {
      index++

      if (/[A-Za-z]/.test(text[index] ?? "")) {
        while (index + 1 < text.length && /[A-Za-z]/.test(text[index + 1] ?? "")) index++
      }

      continue
    }

    if (char === "{") {
      braces++

      continue
    }

    if (char === "}") {
      braces = Math.max(0, braces - 1)

      continue
    }

    if (char === "(") {
      parens++

      continue
    }

    if (char === ")") {
      parens = Math.max(0, parens - 1)

      continue
    }

    if (char === target && braces === 0 && parens === 0) return index
  }

  return -1
}

export function splitTopLevel(text: string, target: string): readonly string[] {
  const pieces: string[] = []
  let start = 0

  while (true) {
    const offset = findTopLevel(text.slice(start), target)

    if (offset === -1) break
    pieces.push(text.slice(start, start + offset))
    start += offset + 1
  }

  pieces.push(text.slice(start))

  return pieces
}

/** Splits a source into statements: one per line, and top-level `;` separates statements on the same line. */
export function splitStatements(source: string): readonly StatementLine[] {
  const result: StatementLine[] = []
  const lines = source.split(/\r?\n/)

  lines.forEach((raw, index) => {
    const stripped = stripComment(raw).trim()

    if (!stripped) return

    for (const piece of splitTopLevel(stripped, ";")) {
      const text = piece.trim()

      if (text) result.push({ line: index + 1, text })
    }
  })

  return result
}

export function normalizeLhs(text: string): string {
  return text
    .replace(/\\(?:left|right|bigl?|bigr?|Bigl?|Bigr?|biggl?|biggr?)/g, "")
    .replace(/\\operatorname\s*\{([^{}]+)\}/g, "$1")
    .replace(/\\([A-Za-z]+)/g, (match: string, name: string) =>
      GREEK_COMMANDS.has(name) ? name : match,
    )
    .replace(/([\p{L}][\p{L}0-9]*)_\{([\p{L}0-9]+)\}/gu, "$1_$2")
    .replace(/\s+/g, " ")
    .trim()
}
