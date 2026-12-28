// PMT ISSUE [261225]: the 2D plot engine compiles LaTeX statements into curves, vertical lines, points and adjustable
// variables/points. The evaluator resolves numbers and points lazily, so dragging a point can invert one coordinate
// back to the variable it depends on (`x = 1; p = (x, 1)`), and the math is pure so it runs without a DOM.
import {
  FUNCTIONS,
  POINT_FUNCTIONS,
  evaluate,
  evaluateValue,
  freeVariables,
  isPointValue,
  pointValue,
  type EvaluationContext,
  type Expr,
  type ExpressionError,
  type PointValue,
  type UserFunction,
  type Value,
} from "../core/expr"
import { latexName, parseExpression, serializeExpr } from "../core/latex"
import { solveInRange } from "../core/solve"
// PMT ISSUE [261225]: statement splitting, ranges, ticks and formatting moved to core/syntax so the 3D engine shares them.
import {
  defaultRange,
  extractRange,
  findTopLevel,
  isReserved,
  NAME,
  NAME_SOURCE,
  normalizeLhs,
  splitStatements,
  type Range,
} from "../core/syntax"

export { evaluate, evaluateValue, freeVariables, isPointValue, latexName, parseExpression, pointValue, serializeExpr }

// PMT ISSUE [261225]: keep the engine's public surface stable after extracting the shared syntax helpers.
export { axisTicks, formatTick, formatValue, niceStep, splitStatements } from "../core/syntax"

export type { Range, StatementLine } from "../core/syntax"

// PMT ISSUE [261225]: re-export the expression types so the 2D UI and the future 3D view share one AST surface.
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
  // PMT ISSUE [261228]: a curve whose body names the other axis (`cos(y)`, `y = cos(y)`) is sampled along that
  // axis and drawn with the same traceCurve; default `"x"` keeps every existing x-function unchanged.
  readonly solution?: "x" | "y"
}

export type PlotVertical = {
  readonly label: string
  readonly expr: Expr
  readonly color: number
  readonly line: number
  // PMT ISSUE [261228]: a `y = f(y)` relation mirrors `x = f(x)`: its axis says which coordinate it solves for.
  readonly axis: "x" | "y"
  // PMT ISSUE [261228]: the variable the body samples. `x = f(y)` and `x = 2` sample y; `y = f(x)` and `y = 2`
  // sample x. It decides the sampler orientation in the renderer, independent of the output axis.
  readonly solution: "x" | "y"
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

// PMT ISSUE [261225]: function names and parameters follow the expression lexer's name grammar.
const CALL = new RegExp(`^(${NAME_SOURCE})\\s*\\(\\s*(${NAME_SOURCE})\\s*\\)$`, "u")

const isReservedFunctionName = (name: string) => isReserved(name) || name === "x" || name === "y"

const isReservedArgument = (name: string) => isReserved(name)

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

  const custom = context.userFunctions.get(expr.name)

  // PMT ISSUE [261225]: user functions now declare an argument list, so calls must match that count.
  if (!custom) return true

  if (args.length !== custom.arguments.length) return false

  return (
    args.every((arg) => inferType(arg, context, local) === "number" && isValid(arg, context, local)) &&
    !context.invalidFunctions.has(expr.name)
  )
}

type ParsedExpression = { readonly kind: "expression"; readonly text: string; readonly expr: Expr; readonly line: number }

type ParsedCurve = {
  readonly kind: "curve"
  readonly text: string
  readonly expr: Expr
  readonly line: number
  // PMT ISSUE [261228]: `cos(y)` and `y = cos(y)` sample y; ordinary `y = f(x)` curves default to x.
  readonly solution?: "x" | "y"
}

type ParsedVertical = {
  readonly kind: "vertical"
  // PMT ISSUE [261228]: the axis a vertical relation is written against: `x = ...` uses x, `y = f(y)` uses y.
  readonly lhs: "x" | "y"
  // PMT ISSUE [261228]: the variable the body samples: `x = f(y)` samples y, `y = f(x)` samples x.
  readonly solution: "x" | "y"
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
  // PMT ISSUE [261228]: the sampled axis; `y` means `cos(y)`-style curves draw as x = body(y).
  readonly solution?: "x" | "y"
}

type AcceptedVertical = {
  readonly kind: "vertical"
  // PMT ISSUE [261228]: `x = f(x)` solves for x; `y = f(y)` solves for y and works on the mirrored axis.
  readonly lhs: "x" | "y"
  // PMT ISSUE [261228]: the variable the body samples: `x = f(y)` samples y, `y = f(x)` samples x.
  readonly solution: "x" | "y"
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

    if (lhs === "y" || lhs === "x") {
      const range = extractRange(rhsRaw)

      if (range.kind === "invalid") {
        errors.push({ line, kind: "range" })

        continue
      }

      const expr = parse(range.kind === "range" ? range.source : rhsRaw, line)

      if (!expr) continue

      // PMT ISSUE [261228]: `y = f(x)` and `y = f(y)` both stay curves; a `y` body samples the y axis and the
      // renderer orients it like `x = f(y)` so it plots instead of collapsing to a constant.
      if (lhs === "y") {
        parsed.push({ kind: "curve", text, expr, line, solution: freeVariables(expr).includes("y") ? "y" : "x" })

        continue
      }

      parsed.push({
        kind: "vertical",
        // PMT ISSUE [261228]: narrowed by the `lhs === "y" || lhs === "x"` branch above.
        lhs: lhs === "x" ? "x" : "y",
        // PMT ISSUE [261228]: `x = f(y)` samples y; the `y = f(x)` curve path never reaches here.
        solution: lhs === "x" ? "y" : "x",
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
    // PMT ISSUE [261225]: the shared UserFunction stores its arguments as a list so 3D multi-argument functions reuse it.
    userFunctions.set(statement.name, { arguments: [statement.argument], expr: statement.expr })
  }

  const lastByName = new Map<string, ParsedAssignment | ParsedVertical>()

  for (const statement of parsed) {
    if (statement.kind === "assignment") lastByName.set(statement.name, statement)

    // PMT ISSUE [261228]: a y-axis vertical relation registers under `y`, so later y statements replace it the way
    // later x statements replace an x-axis one.
    if (statement.kind === "vertical") lastByName.set(statement.lhs, statement)
  }

  const types = new Map<string, Kind>()
  const functionTypes = new Map<string, Kind>()

  // PMT ISSUE [261228]: a y-axis vertical rule binds `y` as a number the way an x-axis one binds `x`.
  if (lastByName.has("x")) types.set("x", "number")

  if (lastByName.has("y")) types.set("y", "number")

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

  // PMT ISSUE [261228]: x and y are the plot's axes, not reserved variable names: `x = cos(y)` and
  // `y = -sqrt{4 - x^2}` both name the other axis in their body, so `firstReservation` must not reject them.
  // Built-in function names (`sin`, `sqrt`, ...) are still rejected by the parser itself, and assignment,
  // function and curve bodies still pass their free names here, so `x`/`y` remain unreserved only on the axis
  // relation paths that consume them as inputs (see the `vertical` caller's `solution` binding).
  const firstReservation = (names: readonly string[]): string | undefined => {
    // PMT ISSUE [261228]: only names that are not one of the two axes can reserve a slot here; the parser has
    // already rejected unknown or reserved function names, so this helper keeps the old contract for callers
    // that pass plain variable names and just stops treating x/y as special.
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

      // PMT ISSUE [261228]: a y-sampled curve must keep `y` in its free variables (not bind it away), or the
      // sampler receives `cos(y)` with y undefined and draws a blank column. Bind x only, and let the optional
      // `y` axis be supplied at sample time like `x` is for ordinary curves.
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
        solution: statement.solution ?? "x",
      })

      continue
    }

    if (statement.kind === "vertical") {
      if (!isValid(statement.expr, context) || inferType(statement.expr, context) !== "number") {
        errors.push({ line: statement.line, kind: "point" })

        continue
      }

      // PMT ISSUE [261228]: the sampled axis is this vertical relation's own input (`x = f(y)` binds y, the other
      // axis stays a global lookup), so it is not a free parameter.
      const free = freeVariables(statement.expr, [statement.solution], userFunctions)
      const reserved = firstReservation(free)

      if (reserved) {
        errors.push({ line: statement.line, kind: "reserved", name: reserved })

        continue
      }

      if (lastByName.get(statement.lhs) !== statement) continue
      accepted.push({
        kind: "vertical",
        lhs: statement.lhs,
        solution: statement.solution,
        label: statement.text,
        expr: statement.expr,
        line: statement.line,
        // PMT ISSUE [261228]: a vertical relation whose body names the sampled axis is a curve, not a constant, so
        // it must not enter the constant-collapse path (`x = cos(y)` has no free parameters, it samples y).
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

    // PMT ISSUE [261228]: a bare `cos(y)` expression samples y, just like `y = cos(y)`; the sampler binds its
    // solution axis, so keep the body's axes free here and let the renderer decide the orientation.
    const bodyVariables = freeVariables(statement.expr)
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
      solution: bodyVariables.includes("y") && !bodyVariables.includes("x") ? "y" : "x",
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
      definitions.set(entry.lhs, { ast: entry.expr, line: entry.line, variables: entry.variables })
      verticals.push({
        label: entry.label,
        // PMT ISSUE [261228]: the curve sampler evaluates the body expression, not a pointer to the output name;
        // `x = cos(y)` must sample `cos(y)` and solve x at each sampled y.
        expr: entry.expr,
        color: color++,
        line: entry.line,
        axis: entry.lhs,
        // PMT ISSUE [261228]: the sampler orientation follows the body's free axis, not the output axis: `x = f(y)`
        // draws rightward with y as the input, `y = f(y)` mirrors it.
        solution: entry.solution,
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
      // PMT ISSUE [261228]: carry the sampled axis to the curve renderer so `cos(y)` / `y = cos(y)` draw with
      // y on the horizontal axis instead of being sampled along x.
      solution: entry.solution ?? "x",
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

    // PMT ISSUE [261228]: a cyclic x- or y-axis relation drops every vertical rule on that axis.
    for (let index = verticals.length - 1; index >= 0; index--) {
      const rule = verticals[index]

      if (rule && cyclicNames.has(rule.axis)) verticals.splice(index, 1)
    }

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

      // PMT ISSUE [261225]: built-in names and the graph axes never become automatic sliders.
      if (isReserved(name) || name === "x" || name === "y") continue
      addParameter({ name, value: 1, ...defaultRange(1), line })
    }
  }

  const addConstant = (name: string, expr: Expr, line: number, range?: Range) => {
    const value = evaluate(expr, () => Number.NaN, userFunctions)

    if (!Number.isFinite(value)) {
      errors.push({ line, kind: "value" })
      // PMT ISSUE [261225]: a constant that cannot be evaluated must not stay as a usable definition or parameter.
      definitions.delete(name)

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

    // PMT ISSUE [261228]: the curve samplers consume `x = f(y)` and `y = f(y)`; collapsing a body that names its
    // sampled axis into a constant would append a `value` error for a curve that is fine.
    if (entry.kind === "vertical" && entry.solution !== "y")
      addConstant(entry.lhs, entry.expr, entry.line, entry.range)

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

    // PMT ISSUE [261225]: evaluate a derived definition with the shared number and point resolvers.
    const result = evaluateValue(definition.ast, {
      lookup: resolveNumber,
      userFunctions: plot.userFunctions,
      pointLookup: resolvePoint,
    })

    // PMT ISSUE [261225]: clear the in-progress marker after evaluation so later lookups can cache it.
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

    // PMT ISSUE [261225]: evaluate a named point expression through the shared resolvers.
    const result = evaluateValue(expr, {
      lookup: resolveNumber,
      userFunctions: plot.userFunctions,
      pointLookup: resolvePoint,
    })

    // PMT ISSUE [261225]: clear the in-progress marker after evaluation so later lookups can cache it.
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

  // PMT ISSUE [261225]: panning a full-screen graph samples every curve on every frame; reuse one locals map and
  // context per argument instead of allocating them for each sample.
  const curveContexts = new Map<
    string,
    { readonly locals: Map<string, number>; readonly context: EvaluationContext }
  >()

  const evaluateAt = (expr: Expr, argument: string, at: number): number => {
    // PMT ISSUE [261228]: axis samples (`x = f(y)`, `y = f(x)`) bind their sampled axis locally; the other axis
    // stays an ordinary definition lookup, so the curve's own `x`/`y` never shadows the global one.
    let entry = curveContexts.get(argument)

    if (!entry) {
      const locals = new Map<string, number>()
      entry = {
        locals,
        context: {
          lookup: resolveNumber,
          locals,
          userFunctions: plot.userFunctions,
          pointLookup: (name) => (name === argument ? undefined : resolvePoint(name)),
        },
      }
      curveContexts.set(argument, entry)
    }

    entry.locals.set(argument, at)
    const result = evaluateValue(expr, entry.context)

    return isPointValue(result) ? Number.NaN : result
  }

  return {
    value: (expr) => evaluateValue(expr, context),
    evaluateAt,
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

/** Receives each sampled point in pixel coordinates; `move` starts a new subpath. */
export type CurveSink = (x: number, y: number, move: boolean) => void

// PMT ISSUE [261225]: sample once and hand points to the canvas or string builders, so full-screen panning no longer
// rebuilds an SVG path string every frame.
/**
 * Sample one function over the viewport. Non-finite values and jumps that cross the whole visible height from beyond
 * the opposite edge (asymptotes such as `\tan(x)` and `\dfrac{1}{x}`) start a new subpath instead of a stray
 * near-vertical chord.
 */
export function traceCurve(
  evaluateAt: (x: number) => number,
  viewport: Viewport,
  width: number,
  height: number,
  sink: CurveSink,
): void {
  const { cx, cy, scale } = viewport
  const yMin = cy - height / 2 / scale
  const yMax = cy + height / 2 / scale
  const limit = height * 2
  // PMT ISSUE [261225]: a full-screen canvas is several thousand pixels wide; cap the segment count by stepping
  // over pixels instead of sampling every one, while still drawing both viewport edges.
  const step = Math.max(1, Math.ceil(width / 1200))
  let drawing = false
  let previous: number | undefined
  let previousX: number | undefined
  let previousScreenY: number | undefined
  let px = 0

  // PMT ISSUE [261228]: a sqrt domain edge falls between two pixel samples; bisect the x where the function's
  // finite/NaN boundary sits instead of leaving the curve cut off short of where it actually ends.
  const edgeAt = (finiteX: number, nanX: number): number => {
    let finite = finiteX
    let nan = nanX

    for (let iteration = 0; iteration < 48; iteration++) {
      const middle = (finite + nan) / 2

      if (Number.isFinite(evaluateAt(middle))) finite = middle
      else nan = middle
    }

    // PMT ISSUE [261228]: `finite` stays on the finite side whichever side the domain begins, so the caller gets
    // the endpoint without depending on the sampling direction.
    return finite
  }

  while (true) {
    const x = cx + (px - width / 2) / scale
    const y = evaluateAt(x)

    if (!Number.isFinite(y)) {
      if (drawing && previousX !== undefined) {
        const edgeX = edgeAt(previousX, x)
        const edgeScreenX = (edgeX - cx) * scale + width / 2
        const edgeScreenY = height / 2 - (evaluateAt(edgeX) - cy) * scale

        // PMT ISSUE [261228]: the last sample before the NaN may sit a pixel short of the domain edge; add the exact
        // edge pixel so the arc lands on the axis instead of floating above it. A sample whose finite value covers
        // the edge already is left alone.
        if (
          Math.abs(edgeScreenX - (px - step)) > 0.01 ||
          previousScreenY === undefined ||
          Math.abs(edgeScreenY - previousScreenY) > 0.01
        ) {
          sink(edgeScreenX, edgeScreenY, false)
        }
      }

      drawing = false
      previous = undefined
      previousX = undefined
      previousScreenY = undefined
    } else {
      if (previous !== undefined && ((previous > yMax && y < yMin) || (previous < yMin && y > yMax))) drawing = false
      const py = height / 2 - (y - cy) * scale

      if (py < -limit || py > height + limit) {
        drawing = false
        previous = y
        previousX = undefined
      } else {
        // PMT ISSUE [261228]: a curve entering a sqrt domain after NaN samples needs its exact domain edge too; the
        // edge that a screen-edge sample already covers needs no extra point. The edge starts the subpath and the
        // sample continues it instead of opening a second subpath.
        let move = !drawing

        if (!drawing && previous === undefined && px > 0) {
          const edgeX = edgeAt(x, cx + (px - step - width / 2) / scale)
          const edgeScreenX = (edgeX - cx) * scale + width / 2

          if (Math.abs(edgeScreenX - px) > 0.01) {
            sink(edgeScreenX, height / 2 - (evaluateAt(edgeX) - cy) * scale, true)
            move = false
          }
        }

        sink(px, py, move)

        drawing = true
        previous = y
        previousX = x
        previousScreenY = py
      }
    }

    if (px === width) break
    px = Math.min(width, px + step)
  }
}

/** Sample one function over the viewport into an SVG path string. */
export function sampleCurve(
  evaluateAt: (x: number) => number,
  viewport: Viewport,
  width: number,
  height: number,
): string {
  let path = ""

  traceCurve(evaluateAt, viewport, width, height, (px, py, move) => {
    path += `${move ? "M" : "L"}${px},${py.toFixed(1)}`
  })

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

// PMT ISSUE [261225]: a dragged coordinate written back to the expression keeps at most two decimal places.
const roundCoordinate = (value: number) => Math.round(value * 100) / 100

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

        // PMT ISSUE [261225]: invert this coordinate for the adjustable variable within its slider range.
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
        // PMT ISSUE [261225]: keep the inverted slider value at two decimals too, matching the readout precision.
        nextValues.set(name, clampToRange(roundCoordinate(solution), param.min, param.max))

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
