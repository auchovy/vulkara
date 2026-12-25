// PMT ISSUE [261225]: the 2D plot engine compiles LaTeX statements into curves, vertical lines, points and adjustable
// variables/points. The evaluator resolves numbers and points lazily, so dragging a point can invert one coordinate
// back to the variable it depends on (`x = 1; p = (x, 1)`), and the math is pure so it runs without a DOM.
import {
  CONSTANTS,
  FUNCTIONS,
  GREEK_COMMANDS,
  POINT_FUNCTIONS,
  evaluate,
  evaluateValue,
  freeVariables,
  isPointValue,
  pointValue,
  type Expr,
  type ExpressionError,
  type PointValue,
  type UserFunction,
  type Value,
} from "../core/expr"
import { latexName, parseExpression, serializeExpr } from "../core/latex"
import { solveInRange } from "../core/solve"

export { evaluate, evaluateValue, freeVariables, isPointValue, latexName, parseExpression, pointValue, serializeExpr }
export type { Expr, ExpressionError, PointValue, UserFunction, Value }

const DIMENSION = 2

export type PlotError =
  | ({ readonly line: number } & ExpressionError)
  | { readonly line: number; readonly kind: "assignment" }
  | { readonly line: number; readonly kind: "reserved"; readonly name: string }
  | { readonly line: number; readonly kind: "range" }
  | { readonly line: number; readonly kind: "cycle"; readonly name: string }
  | { readonly line: number; readonly kind: "value" }
  // PMT ISSUE [261225]: points have exactly two coordinates and only appear where a point is expected.
  | { readonly line: number; readonly kind: "point" }

export type Range = { readonly min: number; readonly max: number; readonly step: number }

export type PlotParam = Range & {
  readonly name: string
  readonly value: number
  readonly line: number
}

export type PlotCurve = {
  readonly label: string
  readonly argument: string
  readonly expr: Expr
  /** Index into the series palette. */
  readonly color: number
  readonly line: number
}

export type PlotVertical = {
  readonly label: string
  readonly expr: Expr
  readonly color: number
  readonly line: number
}

export type PlotPoint = {
  readonly name?: string
  /** The original left-hand side when the point came from `name = (...)`, so dragging can keep the name's LaTeX. */
  readonly lhs?: string
  readonly label: string
  readonly expr: Expr
  readonly color: number
  readonly line: number
}

export type ParamDefinition = {
  readonly ast: Expr
  readonly line: number
  readonly variables: readonly string[]
}

export type Plot = {
  readonly curves: readonly PlotCurve[]
  readonly verticals: readonly PlotVertical[]
  readonly points: readonly PlotPoint[]
  /** Adjustable variables, in the order they first appear in the source. */
  readonly parameters: readonly PlotParam[]
  /** Every scalar variable definition, including derived ones that are not shown as sliders. */
  readonly definitions: ReadonlyMap<string, ParamDefinition>
  /** Named points that other expressions can reference by name. */
  readonly pointDefinitions: ReadonlyMap<string, Expr>
  /** Named single-argument functions, by the name a call uses. A later definition of a name wins. */
  readonly userFunctions: ReadonlyMap<string, UserFunction>
  readonly errors: readonly PlotError[]
}

export type Viewport = { readonly cx: number; readonly cy: number; readonly scale: number }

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

/** Value readout for derived variables, with floating-point noise removed. */
export function formatValue(value: number): string {
  if (!Number.isFinite(value)) return "—"
  const rounded = Number(value.toPrecision(6))

  return rounded === 0 ? "0" : String(rounded)
}

function defaultRange(value: number): Range {
  const magnitude = Number.isFinite(value) ? Math.abs(value) : 1
  const span = Math.max(10, Math.ceil((magnitude * 2) / 10) * 10)

  return { min: -span, max: span, step: niceStep((span * 2) / 200) }
}

const NUMBER_PATTERN = "[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?"

const RANGE = new RegExp(
  `^(.*?)\\s*\\[\\s*(${NUMBER_PATTERN})\\s*,\\s*(${NUMBER_PATTERN})\\s*(?:,\\s*(${NUMBER_PATTERN})\\s*)?\\]\\s*$`,
)

function extractRange(source: string):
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

const NAME = /^[\p{L}_][\p{L}0-9_]*$/u

const CALL = /^([\p{L}_][\p{L}0-9_]*)\s*\(\s*([\p{L}_][\p{L}0-9_]*)\s*\)$/u

const isReserved = (name: string) =>
  CONSTANTS.has(name) || FUNCTIONS.has(name) || POINT_FUNCTIONS.has(name)

const isReservedFunctionName = (name: string) => isReserved(name) || name === "x" || name === "y"

const isReservedArgument = (name: string) => isReserved(name)

function stripComment(line: string): string {
  // PMT ISSUE [261225]: `%` is the LaTeX comment marker; an escaped `\%` stays in the line.
  for (let index = 0; index < line.length; index++) {
    if (line[index] === "%" && line[index - 1] !== "\\") return line.slice(0, index)
  }

  return line
}

function findTopLevel(text: string, target: string): number {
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

function splitTopLevel(text: string, target: string): readonly string[] {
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

export type StatementLine = { readonly line: number; readonly text: string }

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

function normalizeLhs(text: string): string {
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

type Kind = "number" | "point"

type TypeContext = {
  readonly types: ReadonlyMap<string, Kind>
  readonly functionTypes: ReadonlyMap<string, Kind>
  readonly userFunctions: ReadonlyMap<string, UserFunction>
  readonly invalidFunctions: ReadonlySet<string>
}

function inferType(expr: Expr, context: TypeContext, local?: ReadonlyMap<string, Kind>): Kind {
  if (expr.type === "number") return "number"

  if (expr.type === "variable") return local?.get(expr.name) ?? context.types.get(expr.name) ?? "number"

  if (expr.type === "point") return "point"

  if (expr.type === "unary") return inferType(expr.operand, context, local)

  if (expr.type === "binary") {
    if (expr.op === "^" || expr.op === "%") return "number"
    const left = inferType(expr.left, context, local)
    const right = inferType(expr.right, context, local)

    return left === "point" || right === "point" ? "point" : "number"
  }

  const pointFunction = POINT_FUNCTIONS.get(expr.name)

  if (pointFunction) return pointFunction.returns

  if (FUNCTIONS.has(expr.name)) return "number"

  return context.functionTypes.get(expr.name) ?? "number"
}

function isValid(expr: Expr, context: TypeContext, local?: ReadonlyMap<string, Kind>): boolean {
  if (expr.type === "number" || expr.type === "variable") return true

  if (expr.type === "unary") return isValid(expr.operand, context, local)

  if (expr.type === "point") {
    if (expr.coords.length !== DIMENSION) return false

    return expr.coords.every(
      (coord) => inferType(coord, context, local) === "number" && isValid(coord, context, local),
    )
  }

  if (expr.type === "binary") {
    if (!isValid(expr.left, context, local) || !isValid(expr.right, context, local)) return false
    const left = inferType(expr.left, context, local)
    const right = inferType(expr.right, context, local)

    if (expr.op === "+" || expr.op === "-") return left === right

    if (expr.op === "*") return !(left === "point" && right === "point")

    if (expr.op === "/") return right === "number"

    return left === "number" && right === "number"
  }

  const args = expr.args

  if (FUNCTIONS.has(expr.name)) {
    return args.every((arg) => inferType(arg, context, local) === "number" && isValid(arg, context, local))
  }

  if (POINT_FUNCTIONS.has(expr.name)) {
    return args.every((arg) => inferType(arg, context, local) === "point" && isValid(arg, context, local))
  }

  if (!context.userFunctions.has(expr.name)) return true
  const first = args[0]

  if (!first || args.length !== 1) return false

  if (inferType(first, context, local) !== "number" || !isValid(first, context, local)) return false

  return !context.invalidFunctions.has(expr.name)
}

type ParsedExpression = { readonly kind: "expression"; readonly text: string; readonly expr: Expr; readonly line: number }

type ParsedCurve = { readonly kind: "curve"; readonly text: string; readonly expr: Expr; readonly line: number }

type ParsedVertical = {
  readonly kind: "vertical"
  readonly text: string
  readonly expr: Expr
  readonly line: number
  readonly range?: Range
}

type ParsedAssignment = {
  readonly kind: "assignment"
  readonly name: string
  readonly lhs: string
  readonly text: string
  readonly expr: Expr
  readonly line: number
  readonly range?: Range
}

type ParsedFunction = {
  readonly kind: "function"
  readonly name: string
  readonly argument: string
  readonly text: string
  readonly expr: Expr
  readonly line: number
}

type ParsedStatement = ParsedExpression | ParsedCurve | ParsedVertical | ParsedAssignment | ParsedFunction

type AcceptedCurve = {
  readonly kind: "curve"
  readonly label: string
  readonly argument: string
  readonly expr: Expr
  readonly line: number
  readonly variables: readonly string[]
}

type AcceptedVertical = {
  readonly kind: "vertical"
  readonly label: string
  readonly expr: Expr
  readonly line: number
  readonly variables: readonly string[]
  readonly range?: Range
}

type AcceptedAssignment = {
  readonly kind: "assignment"
  readonly name: string
  readonly label: string
  readonly expr: Expr
  readonly line: number
  readonly variables: readonly string[]
  readonly range?: Range
}

type AcceptedPoint = {
  readonly kind: "point"
  readonly name?: string
  readonly lhs?: string
  readonly label: string
  readonly expr: Expr
  readonly line: number
  readonly variables: readonly string[]
}

type Accepted = AcceptedCurve | AcceptedVertical | AcceptedAssignment | AcceptedPoint

export function parsePlot(source: string): Plot {
  const entries = splitStatements(source)
  const errors: PlotError[] = []

  // Named functions are collected first so a call may precede the line that defines the function.
  const knownFunctions = new Set<string>()
  const declaredNames = new Set<string>()

  for (const entry of entries) {
    const equals = findTopLevel(entry.text, "=")

    if (equals === -1) continue
    const lhs = normalizeLhs(entry.text.slice(0, equals))
    const call = CALL.exec(lhs)

    if (call) {
      const name = call[1] ?? ""
      const argument = call[2] ?? ""

      if (!isReservedFunctionName(name) && !isReservedArgument(argument)) knownFunctions.add(name)

      continue
    }

    if (lhs === "x") {
      declaredNames.add("x")

      continue
    }

    if (NAME.test(lhs) && lhs !== "y" && !isReserved(lhs)) declaredNames.add(lhs)
  }

  const parsed: ParsedStatement[] = []

  const parse = (text: string, line: number): Expr | undefined => {
    const result = parseExpression(text, knownFunctions)

    if ("error" in result) {
      errors.push({ line, ...result.error })

      return undefined
    }

    return result.expr
  }

  for (const entry of entries) {
    const { line, text } = entry
    const equals = findTopLevel(text, "=")

    if (equals === -1) {
      const expr = parse(text, line)

      if (expr) parsed.push({ kind: "expression", text, expr, line })

      continue
    }

    const lhsRaw = text.slice(0, equals).trim()
    const rhsRaw = text.slice(equals + 1).trim()
    const lhs = normalizeLhs(lhsRaw)

    if (!lhs || !rhsRaw) {
      errors.push({ line, kind: "assignment" })

      continue
    }

    if (lhs === "y") {
      const expr = parse(rhsRaw, line)

      if (expr) parsed.push({ kind: "curve", text, expr, line })

      continue
    }

    if (lhs === "x") {
      const range = extractRange(rhsRaw)

      if (range.kind === "invalid") {
        errors.push({ line, kind: "range" })

        continue
      }

      const expr = parse(range.kind === "range" ? range.source : rhsRaw, line)

      if (!expr) continue
      parsed.push({
        kind: "vertical",
        text,
        expr,
        line,
        range: range.kind === "range" ? range.range : undefined,
      })

      continue
    }

    const call = CALL.exec(lhs)

    if (call) {
      const name = call[1] ?? ""
      const argument = call[2] ?? ""

      if (isReservedFunctionName(name)) {
        errors.push({ line, kind: "reserved", name })

        continue
      }

      if (isReservedArgument(argument)) {
        errors.push({ line, kind: "reserved", name: argument })

        continue
      }

      if (extractRange(rhsRaw).kind !== "none") {
        errors.push({ line, kind: "range" })

        continue
      }

      const expr = parse(rhsRaw, line)

      if (expr) parsed.push({ kind: "function", name, argument, text, expr, line })

      continue
    }

    if (NAME.test(lhs)) {
      if (isReserved(lhs)) {
        errors.push({ line, kind: "reserved", name: lhs })

        continue
      }

      const range = extractRange(rhsRaw)

      if (range.kind === "invalid") {
        errors.push({ line, kind: "range" })

        continue
      }

      const expr = parse(range.kind === "range" ? range.source : rhsRaw, line)

      if (!expr) continue
      parsed.push({
        kind: "assignment",
        name: lhs,
        lhs: lhsRaw,
        text,
        expr,
        line,
        range: range.kind === "range" ? range.range : undefined,
      })

      continue
    }

    errors.push({ line, kind: "assignment" })
  }

  const effectiveFunction = new Map<string, ParsedFunction>()
  const userFunctions = new Map<string, UserFunction>()

  for (const statement of parsed) {
    if (statement.kind !== "function") continue

    effectiveFunction.set(statement.name, statement)
    userFunctions.set(statement.name, { argument: statement.argument, expr: statement.expr })
  }

  const lastByName = new Map<string, ParsedAssignment | ParsedVertical>()

  for (const statement of parsed) {
    if (statement.kind === "assignment") lastByName.set(statement.name, statement)

    if (statement.kind === "vertical") lastByName.set("x", statement)
  }

  const types = new Map<string, Kind>()
  const functionTypes = new Map<string, Kind>()

  if (lastByName.has("x")) types.set("x", "number")

  const invalidFunctions = new Set<string>()
  const context: TypeContext = { types, functionTypes, userFunctions, invalidFunctions }

  for (let iteration = 0; iteration < 32; iteration++) {
    let changed = false

    for (const [name, statement] of lastByName) {
      const inferred = statement.kind === "vertical" ? "number" : inferType(statement.expr, context)

      if (types.get(name) !== inferred) {
        types.set(name, inferred)
        changed = true
      }
    }

    for (const [name, statement] of effectiveFunction) {
      const local = new Map<string, Kind>([[statement.argument, "number"]])
      const inferred = inferType(statement.expr, context, local)

      if (functionTypes.get(name) !== inferred) {
        functionTypes.set(name, inferred)
        changed = true
      }
    }

    if (!changed) break
  }

  const firstReservation = (names: readonly string[]): string | undefined => {
    if (names.includes("y")) return "y"

    if (names.includes("x") && !declaredNames.has("x")) return "x"

    return undefined
  }

  const functionFree = new Map<string, readonly string[]>()

  for (const [name, statement] of effectiveFunction) {
    const free = freeVariables(statement.expr, [statement.argument], userFunctions)

    functionFree.set(name, free)
    const reserved = firstReservation(free)

    if (reserved) {
      errors.push({ line: statement.line, kind: "reserved", name: reserved })
      invalidFunctions.add(name)
    }
  }

  // Point misuse inside a function body also invalidates calls to it, so re-check until nothing new fails.
  for (let round = 0; round < 16; round++) {
    let changed = false

    for (const [name, statement] of effectiveFunction) {
      if (invalidFunctions.has(name)) continue

      const local = new Map<string, Kind>([[statement.argument, "number"]])

      if (isValid(statement.expr, context, local)) continue
      invalidFunctions.add(name)
      errors.push({ line: statement.line, kind: "point" })
      changed = true
    }

    if (!changed) break
  }

  const accepted: Accepted[] = []
  const functionPendings: { readonly statement: ParsedFunction; readonly variables: readonly string[] }[] = []

  for (const statement of parsed) {
    if (statement.kind === "function") {
      if (effectiveFunction.get(statement.name) !== statement || invalidFunctions.has(statement.name)) continue
      functionPendings.push({ statement, variables: functionFree.get(statement.name) ?? [] })

      continue
    }

    if (statement.kind === "curve") {
      if (!isValid(statement.expr, context) || inferType(statement.expr, context) !== "number") {
        errors.push({ line: statement.line, kind: "point" })

        continue
      }

      const free = freeVariables(statement.expr, ["x"], userFunctions)
      const reserved = firstReservation(free)

      if (reserved) {
        errors.push({ line: statement.line, kind: "reserved", name: reserved })

        continue
      }

      accepted.push({
        kind: "curve",
        label: statement.text,
        argument: "x",
        expr: statement.expr,
        line: statement.line,
        variables: free,
      })

      continue
    }

    if (statement.kind === "vertical") {
      if (!isValid(statement.expr, context) || inferType(statement.expr, context) !== "number") {
        errors.push({ line: statement.line, kind: "point" })

        continue
      }

      const free = freeVariables(statement.expr)
      const reserved = firstReservation(free)

      if (reserved) {
        errors.push({ line: statement.line, kind: "reserved", name: reserved })

        continue
      }

      if (lastByName.get("x") !== statement) continue
      accepted.push({
        kind: "vertical",
        label: statement.text,
        expr: statement.expr,
        line: statement.line,
        variables: free,
        range: statement.range,
      })

      continue
    }

    if (statement.kind === "assignment") {
      if (!isValid(statement.expr, context)) {
        errors.push({ line: statement.line, kind: "point" })

        continue
      }

      const free = freeVariables(statement.expr)
      const reserved = firstReservation(free)

      if (reserved) {
        errors.push({ line: statement.line, kind: "reserved", name: reserved })

        continue
      }

      const inferred = inferType(statement.expr, context)

      if (inferred === "point") {
        if (statement.range) {
          errors.push({ line: statement.line, kind: "range" })

          continue
        }

        if (lastByName.get(statement.name) !== statement) continue
        accepted.push({
          kind: "point",
          name: statement.name,
          lhs: statement.lhs,
          label: statement.text,
          expr: statement.expr,
          line: statement.line,
          variables: free,
        })

        continue
      }

      if (lastByName.get(statement.name) !== statement) continue
      accepted.push({
        kind: "assignment",
        name: statement.name,
        label: statement.text,
        expr: statement.expr,
        line: statement.line,
        variables: free,
        range: statement.range,
      })

      continue
    }

    if (!isValid(statement.expr, context)) {
      errors.push({ line: statement.line, kind: "point" })

      continue
    }

    if (inferType(statement.expr, context) === "point") {
      const free = freeVariables(statement.expr)
      const reserved = firstReservation(free)

      if (reserved) {
        errors.push({ line: statement.line, kind: "reserved", name: reserved })

        continue
      }

      accepted.push({
        kind: "point",
        label: statement.text,
        expr: statement.expr,
        line: statement.line,
        variables: free,
      })

      continue
    }

    const free = freeVariables(statement.expr, ["x"], userFunctions)
    const reserved = firstReservation(free)

    if (reserved) {
      errors.push({ line: statement.line, kind: "reserved", name: reserved })

      continue
    }

    accepted.push({
      kind: "curve",
      label: statement.text,
      argument: "x",
      expr: statement.expr,
      line: statement.line,
      variables: free,
    })
  }

  const definitions = new Map<string, ParamDefinition>()
  const pointDefinitions = new Map<string, Expr>()
  const pointLines = new Map<string, number>()
  const curves: PlotCurve[] = []
  const verticals: PlotVertical[] = []
  const points: PlotPoint[] = []
  let color = 0

  for (const entry of accepted) {
    if (entry.kind === "assignment") {
      definitions.set(entry.name, { ast: entry.expr, line: entry.line, variables: entry.variables })

      continue
    }

    if (entry.kind === "vertical") {
      definitions.set("x", { ast: entry.expr, line: entry.line, variables: entry.variables })
      verticals.push({
        label: entry.label,
        expr: { type: "variable", name: "x" },
        color: color++,
        line: entry.line,
      })

      continue
    }

    if (entry.kind === "point") {
      if (entry.name) {
        pointDefinitions.set(entry.name, entry.expr)
        pointLines.set(entry.name, entry.line)
      }

      points.push({
        name: entry.name,
        lhs: entry.lhs,
        label: entry.label,
        expr: entry.expr,
        color: color++,
        line: entry.line,
      })

      continue
    }

    curves.push({
      label: entry.label,
      argument: entry.argument,
      expr: entry.expr,
      color: color++,
      line: entry.line,
    })
  }

  // Report cycles across both scalar variables and named points.
  const visiting = new Set<string>()
  const settled = new Set<string>()
  const cyclicNames = new Set<string>()

  const variablesOf = (name: string): readonly string[] => {
    const definition = definitions.get(name)

    if (definition) return definition.variables
    const expr = pointDefinitions.get(name)

    return expr ? freeVariables(expr, [], userFunctions) : []
  }

  const lineOf = (name: string): number => definitions.get(name)?.line ?? pointLines.get(name) ?? 0

  const reportCycles = (name: string): void => {
    if (settled.has(name)) return

    if (visiting.has(name)) {
      errors.push({ line: lineOf(name), kind: "cycle", name })
      cyclicNames.add(name)

      return
    }

    visiting.add(name)
    variablesOf(name).forEach((variable) => {
      if (definitions.has(variable) || pointDefinitions.has(variable)) reportCycles(variable)
    })
    visiting.delete(name)
    settled.add(name)
  }

  definitions.forEach((_definition, name) => reportCycles(name))
  pointDefinitions.forEach((_expr, name) => reportCycles(name))

  // PMT ISSUE [261225]: a cyclic definition is invalid; drop it, everything that depends on it, and its vertical line.
  if (cyclicNames.size > 0) {
    let grew = true

    while (grew) {
      grew = false

      for (const [name, definition] of definitions) {
        if (cyclicNames.has(name)) continue

        if (definition.variables.some((variable) => cyclicNames.has(variable))) {
          cyclicNames.add(name)
          grew = true
        }
      }

      for (const [name, expr] of pointDefinitions) {
        if (cyclicNames.has(name)) continue

        if (freeVariables(expr, [], userFunctions).some((variable) => cyclicNames.has(variable))) {
          cyclicNames.add(name)
          grew = true
        }
      }
    }

    cyclicNames.forEach((name) => {
      definitions.delete(name)
      pointDefinitions.delete(name)
    })

    if (cyclicNames.has("x")) verticals.length = 0

    for (let index = points.length - 1; index >= 0; index--) {
      const name = points[index]?.name

      if (name && cyclicNames.has(name)) points.splice(index, 1)
    }
  }

  const parameterMap = new Map<string, PlotParam>()
  const parameterEntries: { readonly param: PlotParam; readonly order: number }[] = []
  let parameterOrder = 0

  const addParameter = (param: PlotParam) => {
    if (parameterMap.has(param.name)) return
    parameterMap.set(param.name, param)
    parameterEntries.push({ param, order: parameterOrder++ })
  }

  const addAuto = (names: readonly string[], line: number) => {
    for (const name of names) {
      if (declaredNames.has(name) || parameterMap.has(name)) continue
      if (isReserved(name) || name === "x" || name === "y") continue
      addParameter({ name, value: 1, ...defaultRange(1), line })
    }
  }

  const addConstant = (name: string, expr: Expr, line: number, range?: Range) => {
    const value = evaluate(expr, () => Number.NaN, userFunctions)

    if (!Number.isFinite(value)) {
      errors.push({ line, kind: "value" })

      return
    }

    const bounds = range ?? defaultRange(value)
    const initial = Math.min(bounds.max, Math.max(bounds.min, value))

    addParameter({ name, value: initial, ...bounds, line })
  }

  for (const entry of accepted) {
    if (entry.kind === "curve" || entry.kind === "point") {
      addAuto(entry.variables, entry.line)

      continue
    }

    addAuto(entry.variables, entry.line)

    if (entry.variables.length > 0) continue

    if (entry.kind === "vertical") addConstant("x", entry.expr, entry.line, entry.range)

    if (entry.kind === "assignment") addConstant(entry.name, entry.expr, entry.line, entry.range)
  }

  for (const pending of functionPendings) addAuto(pending.variables, pending.statement.line)

  const parameters = parameterEntries
    .sort((a, b) => a.param.line - b.param.line || a.order - b.order)
    .map((entry) => entry.param)

  errors.sort((a, b) => a.line - b.line)

  return {
    curves,
    verticals,
    points,
    parameters,
    definitions,
    pointDefinitions,
    userFunctions,
    errors,
  }
}

/** A lazy resolver for every variable and point in a plot, shared by sliders, curves and point drags. */
export type PlotEnvironment = {
  readonly value: (expr: Expr) => Value
  readonly evaluateAt: (expr: Expr, argument: string, at: number) => number
  readonly number: (name: string) => number
  readonly point: (name: string) => PointValue | undefined
}

export function createEnvironment(plot: Plot, overrides: ReadonlyMap<string, number>): PlotEnvironment {
  const adjustable = new Map(plot.parameters.map((param) => [param.name, param] as const))
  const numbers = new Map<string, number>()
  const points = new Map<string, PointValue>()
  const visitingNumbers = new Set<string>()
  const visitingPoints = new Set<string>()

  const resolveNumber = (name: string): number => {
    const cached = numbers.get(name)

    if (cached !== undefined) return cached
    const param = adjustable.get(name)

    if (param) {
      const value = overrides.get(name) ?? param.value

      numbers.set(name, value)

      return value
    }

    const definition = plot.definitions.get(name)

    if (!definition) return Number.NaN

    if (visitingNumbers.has(name)) return Number.NaN
    visitingNumbers.add(name)
    const result = evaluateValue(definition.ast, {
      lookup: resolveNumber,
      userFunctions: plot.userFunctions,
      pointLookup: resolvePoint,
    })
    visitingNumbers.delete(name)

    const value = isPointValue(result) ? Number.NaN : result

    numbers.set(name, value)

    return value
  }

  const resolvePoint = (name: string): PointValue | undefined => {
    const cached = points.get(name)

    if (cached) return cached
    const expr = plot.pointDefinitions.get(name)

    if (!expr) return undefined

    if (visitingPoints.has(name)) return undefined
    visitingPoints.add(name)
    const result = evaluateValue(expr, {
      lookup: resolveNumber,
      userFunctions: plot.userFunctions,
      pointLookup: resolvePoint,
    })
    visitingPoints.delete(name)

    if (!isPointValue(result) || result.coords.length !== DIMENSION) return undefined
    points.set(name, result)

    return result
  }

  const context = {
    lookup: resolveNumber,
    userFunctions: plot.userFunctions,
    pointLookup: resolvePoint,
  }

  return {
    value: (expr) => evaluateValue(expr, context),
    evaluateAt: (expr, argument, at) => {
      const result = evaluateValue(expr, {
        lookup: resolveNumber,
        locals: new Map([[argument, at]]),
        userFunctions: plot.userFunctions,
        pointLookup: (name) => (name === argument ? undefined : resolvePoint(name)),
      })

      return isPointValue(result) ? Number.NaN : result
    },
    number: resolveNumber,
    point: resolvePoint,
  }
}

/**
 * Resolve every parameter, adjustable or derived. Slider values win over a definition's initial value; derived
 * definitions are evaluated on demand, and a cyclic definition yields NaN instead of looping.
 */
export function resolveParameters(plot: Plot, values: ReadonlyMap<string, number>): ReadonlyMap<string, number> {
  const environment = createEnvironment(plot, values)
  const resolved = new Map<string, number>()

  for (const param of plot.parameters) resolved.set(param.name, environment.number(param.name))

  for (const name of plot.definitions.keys()) {
    if (!resolved.has(name)) resolved.set(name, environment.number(name))
  }

  return resolved
}

/**
 * Sample one function over the viewport into an SVG path. Non-finite values and jumps that cross the whole visible
 * height from beyond the opposite edge (asymptotes such as `\tan(x)` and `\dfrac{1}{x}`) start a new subpath instead
 * of a stray near-vertical chord.
 */
export function sampleCurve(
  evaluateAt: (x: number) => number,
  viewport: Viewport,
  width: number,
  height: number,
): string {
  const { cx, cy, scale } = viewport
  const yMin = cy - height / 2 / scale
  const yMax = cy + height / 2 / scale
  const limit = height * 2
  let path = ""
  let drawing = false
  let previous: number | undefined

  for (let px = 0; px <= width; px++) {
    const x = cx + (px - width / 2) / scale
    const y = evaluateAt(x)

    if (!Number.isFinite(y)) {
      drawing = false
      previous = undefined

      continue
    }

    if (previous !== undefined && ((previous > yMax && y < yMin) || (previous < yMin && y > yMax))) drawing = false
    const py = height / 2 - (y - cy) * scale

    if (py < -limit || py > height + limit) {
      drawing = false
      previous = y

      continue
    }

    path += `${drawing ? "L" : "M"}${px},${py.toFixed(1)}`
    drawing = true
    previous = y
  }

  return path
}

export type PointDragResult = {
  /** Complete slider overrides after the drag, holding the dragged coordinate's variable updates. */
  readonly values: ReadonlyMap<string, number>
  /** Updated point expression when a constant coordinate was rewritten directly. */
  readonly expr?: Expr
}

function adjustableDependencies(plot: Plot, expr: Expr): readonly string[] {
  const adjustable = new Map(plot.parameters.map((param) => [param.name, param] as const))
  const found: string[] = []
  const seen = new Set<string>()

  const visit = (node: Expr): void => {
    for (const name of freeVariables(node, [], plot.userFunctions)) {
      if (seen.has(name)) continue
      seen.add(name)

      if (adjustable.has(name)) {
        found.push(name)

        continue
      }

      const definition = plot.definitions.get(name)

      if (definition) visit(definition.ast)
      const pointExpr = plot.pointDefinitions.get(name)

      if (pointExpr) visit(pointExpr)
    }
  }

  visit(expr)

  return found
}

const roundCoordinate = (value: number) => Math.round(value * 10_000) / 10_000

const clampToRange = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

/**
 * Compute the result of dragging one point to `target`. A coordinate that is directly an adjustable variable moves
 * that variable (clamped to its slider range); a coordinate with adjustable dependencies is inverted numerically
 * within their ranges; a constant coordinate is rewritten as a number in the returned expression.
 */
export function dragPoint(
  plot: Plot,
  overrides: ReadonlyMap<string, number>,
  point: PlotPoint,
  target: PointValue,
): PointDragResult | undefined {
  if (point.expr.type !== "point" || point.expr.coords.length !== DIMENSION) return undefined

  const environment = createEnvironment(plot, overrides)
  const current = environment.value(point.expr)

  if (!isPointValue(current) || current.coords.length !== DIMENSION) return undefined
  const baseCoords = point.expr.coords
  const adjustable = new Map(plot.parameters.map((param) => [param.name, param] as const))
  const nextValues = new Map(overrides)
  const nextCoords: Expr[] = [...baseCoords]
  let exprChanged = false

  for (let axis = 0; axis < DIMENSION; axis++) {
    const targetAxis = target.coords[axis] ?? Number.NaN
    const currentAxis = current.coords[axis] ?? Number.NaN

    if (!Number.isFinite(targetAxis) || Math.abs(targetAxis - currentAxis) < 1e-9) continue
    const coordinate = baseCoords[axis] ?? { type: "number", value: Number.NaN } as const
    const directName = coordinate.type === "variable" ? coordinate.name : undefined
    const directParam = directName ? adjustable.get(directName) : undefined

    if (directParam) {
      nextValues.set(directParam.name, clampToRange(roundCoordinate(targetAxis), directParam.min, directParam.max))

      continue
    }

    const dependencies = adjustableDependencies(plot, coordinate)

    if (dependencies.length > 0) {
      for (const name of dependencies) {
        const param = adjustable.get(name)

        if (!param) continue
        const solution = solveInRange({
          evaluate: (value) => {
            const trial = new Map(nextValues)

            trial.set(name, value)
            const valueAt = createEnvironment(plot, trial).value(coordinate)

            return isPointValue(valueAt) ? Number.NaN : valueAt
          },
          current: nextValues.get(name) ?? param.value,
          target: targetAxis,
          min: param.min,
          max: param.max,
        })

        if (solution === undefined) continue
        nextValues.set(name, solution)

        break
      }

      continue
    }

    nextCoords[axis] = { type: "number", value: roundCoordinate(targetAxis) }
    exprChanged = true
  }

  const valuesChanged = [...nextValues.entries()].some(([name, value]) => overrides.get(name) !== value)

  if (!valuesChanged && !exprChanged) return undefined

  if (!exprChanged) return { values: nextValues }

  return { values: nextValues, expr: { type: "point", coords: nextCoords } }
}
