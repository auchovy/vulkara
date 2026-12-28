// PMT ISSUE [261225]: the 3D plot engine compiles LaTeX statements into surfaces `z = f(x, y)`, space points,
// adjustable parameters and named multi-argument functions. It shares the expression AST and statement syntax with
// the 2D engine, and stays pure so tests and the renderer can run it without a DOM.
import {
  FUNCTIONS,
  POINT_FUNCTIONS,
  evaluate,
  evaluateValue,
  freeVariables,
  isPointValue,
  type EvaluationContext,
  type Expr,
  type ExpressionError,
  type PointValue,
  type UserFunction,
  type Value,
} from "../core/expr"
import { parseExpression } from "../core/latex"
import {
  defaultRange,
  extractRange,
  findTopLevel,
  isReserved,
  NAME,
  NAME_SOURCE,
  normalizeLhs,
  splitStatements,
  splitTopLevel,
  type Range,
} from "../core/syntax"

// PMT ISSUE [261225]: surfaces are evaluated over this square domain and the 3D axes span the same interval.
export const DOMAIN = 5

const DIMENSION = 3

// PMT ISSUE [261228]: a surface names its output axis, so `x = ...` and `y = ...` draw vertical surfaces such
// as the plane `x = y`, not only `z = f(x, y)`.
export type SurfaceAxis = "z" | "x" | "y"

// PMT ISSUE [261228]: each surface axis binds the two remaining axis names; the output axis on the right-hand
// side stays reserved, matching the way `z = z + 1` was rejected.
const SURFACE_BOUND: Record<SurfaceAxis, readonly [string, string]> = {
  z: ["x", "y"],
  x: ["y", "z"],
  y: ["x", "z"],
}

export type Plot3DError =
  | ({ readonly line: number } & ExpressionError)
  | { readonly line: number; readonly kind: "assignment" }
  | { readonly line: number; readonly kind: "reserved"; readonly name: string }
  | { readonly line: number; readonly kind: "range" }
  | { readonly line: number; readonly kind: "cycle"; readonly name: string }
  | { readonly line: number; readonly kind: "value" }
  | { readonly line: number; readonly kind: "point" }
  // PMT ISSUE [261228]: a malformed trailing restriction block on a surface.
  | { readonly line: number; readonly kind: "restriction" }

export type Plot3DParam = Range & {
  readonly name: string
  readonly value: number
  readonly line: number
}

// PMT ISSUE [261228]: Desmos-style trailing braces restrict a surface to the region satisfying every trailing
// `\in` interval and `\le`/`\ge` inequality; the constraints stay ASTs so sliders can drive their bounds.
export type SurfaceConstraint = {
  readonly expr: Expr
  readonly op: "<=" | ">="
  readonly bound: Expr
}

// PMT ISSUE [261228]: every drawable formula is one scalar field over the coordinate axes. A graph surface is the
// `z - f(x, y) = 0` field on its output axis, an implicit equation is `lhs - rhs = 0`, and the `variables` list says
// which axes the zero set lives on. One model means new formula kinds only change how a field is classified and
// rendered, never how syntax is accepted.
export type Plot3DForm = {
  readonly label: string
  // PMT ISSUE [261228]: field expression; its zero set is the drawn shape. For the explicit `axis = f(...)` form
  // this is `axis - f(...)`, so evaluation of the visible sheet reuses `graphHeight`.
  readonly field: Expr
  // PMT ISSUE [261228]: free coordinate axes the field depends on; `xy`/`xz`/`yz` zero sets draw in that plane,
  // `xyz` draws an isosurface, and `x`/`y`/`z` alone are explicit graphs returned by `graphHeight`.
  readonly variables: readonly ("x" | "y" | "z")[]
  // PMT ISSUE [261228]: plane of a two-axis zero set, computed once at parse time so the renderer never re-infers it.
  readonly plane: "xy" | "xz" | "yz" | "xyz" | undefined
  // PMT ISSUE [261228]: when the form is an explicit graph `axis = f(...)`, the output axis and the right-hand side
  // expression; undefined for general implicit relations.
  readonly graphAxis: SurfaceAxis | undefined
  readonly graphExpr: Expr | undefined
  readonly color: number
  readonly line: number
  readonly constraints: readonly SurfaceConstraint[]
}

// PMT ISSUE [261228]: keep the explicit right-hand side as `expr` alongside the unified zero-set `field`, so the
// sampler and existing callers keep reading the graph expression without re-deriving it from `field`.
export type Surface = Plot3DForm & { readonly axis: SurfaceAxis; readonly expr: Expr }

// PMT ISSUE [261228]: an implicit equation `f(x, y) = g(x, y)` (or with z) such as `x^2 + y^2 = 4`; the renderer
// extracts its zero set as polylines, so circles and spheres are expressible without an explicit surface.
// PMT ISSUE [261228]: an implicit equation always carries the plane its zero set lives on; the base form keeps it
// optional because explicit graphs have none.
export type Implicit = Plot3DForm & {
  readonly expr: Expr
  readonly plane: "xy" | "xz" | "yz" | "xyz"
}

export type Plot3DPoint = {
  readonly name?: string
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

export type Plot3D = {
  readonly surfaces: readonly Surface[]
  readonly implicits: readonly Implicit[]
  // PMT ISSUE [261228]: drawable formulas in source order, unified across graphs and implicit zero sets; the scene
  // consumes this list so a new formula kind needs no extra top-level array or renderer branch.
  readonly forms: readonly Plot3DForm[]
  readonly points: readonly Plot3DPoint[]
  /** Adjustable variables, in the order they first appear in the source. */
  readonly parameters: readonly Plot3DParam[]
  /** Every scalar variable definition, including derived ones that are not shown as sliders. */
  readonly definitions: ReadonlyMap<string, ParamDefinition>
  /** Named points that other expressions can reference by name. */
  readonly pointDefinitions: ReadonlyMap<string, Expr>
  /** Named functions, by the name a call uses. A later definition of a name wins. */
  readonly userFunctions: ReadonlyMap<string, UserFunction>
  readonly errors: readonly Plot3DError[]
}

// PMT ISSUE [261225]: function names follow the expression lexer's name grammar.
const CALL = new RegExp(`^(${NAME_SOURCE})\\s*\\((.*)\\)$`, "u")

function parseArguments(text: string): readonly string[] | undefined {
  const parts = splitTopLevel(text, ",").map((part) => part.trim())

  if (parts.length === 0 || !parts.every((part) => NAME.test(part))) return undefined

  if (new Set(parts).size !== parts.length) return undefined

  return parts
}

// PMT ISSUE [261225]: x, y and z cannot be redefined as variables, function names or free parameters.
const isReservedVariable = (name: string) => isReserved(name) || name === "x" || name === "y" || name === "z"

function firstReservation(names: readonly string[]): string | undefined {
  return names.find((name) => isReservedVariable(name))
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

  // PMT ISSUE [261228]: the shared AST now carries Desmos-style relation, conjunction, polarity, piecewise and list
  // nodes; type inference treats the predicates as scalars and only a list is point-like (its items are scalars).
  if (expr.type === "relation" || expr.type === "conjunction" || expr.type === "polarity" || expr.type === "piecewise") {
    return "number"
  }

  if (expr.type === "list") return "point"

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

  // PMT ISSUE [261228]: same new AST nodes from the shared core; relations compare two scalars, polarity and
  // piecewise values must be scalar, and a list may hold only scalar items.
  if (expr.type === "relation") {
    return (
      isValid(expr.left, context, local) &&
      isValid(expr.right, context, local) &&
      inferType(expr.left, context, local) === "number" &&
      inferType(expr.right, context, local) === "number"
    )
  }

  if (expr.type === "conjunction") {
    return expr.parts.every((part) => isValid(part, context, local))
  }

  if (expr.type === "polarity") {
    return isValid(expr.operand, context, local) && inferType(expr.operand, context, local) === "number"
  }

  if (expr.type === "piecewise") {
    return expr.pieces.every(
      (piece) =>
        isValid(piece.value, context, local) &&
        inferType(piece.value, context, local) === "number" &&
        (piece.condition === undefined || isValid(piece.condition, context, local)),
    )
  }

  if (expr.type === "list") {
    return expr.items.every((item) => isValid(item, context, local) && inferType(item, context, local) === "number")
  }

  const args = expr.args

  if (FUNCTIONS.has(expr.name)) {
    return args.every((arg) => inferType(arg, context, local) === "number" && isValid(arg, context, local))
  }

  if (POINT_FUNCTIONS.has(expr.name)) {
    return args.every((arg) => inferType(arg, context, local) === "point" && isValid(arg, context, local))
  }

  const custom = context.userFunctions.get(expr.name)

  if (!custom) return true

  if (args.length !== custom.arguments.length) return false

  return (
    args.every((arg) => inferType(arg, context, local) === "number" && isValid(arg, context, local)) &&
    !context.invalidFunctions.has(expr.name)
  )
}

type ParsedExpression = { readonly kind: "expression"; readonly text: string; readonly expr: Expr; readonly line: number }

type ParsedSurface = {
  readonly kind: "surface"
  readonly axis: SurfaceAxis
  readonly text: string
  readonly expr: Expr
  readonly line: number
  // PMT ISSUE [261228]: trailing `{...}` restrictions carried from the statement to type-checking.
  readonly constraints?: readonly SurfaceConstraint[]
}

type ParsedAssignment = {
  readonly kind: "assignment"
  readonly name: string
  readonly text: string
  readonly expr: Expr
  readonly line: number
  readonly range?: Range
}

type ParsedFunction = {
  readonly kind: "function"
  readonly name: string
  readonly arguments: readonly string[]
  readonly text: string
  readonly expr: Expr
  readonly line: number
}

type ParsedImplicit = {
  readonly kind: "implicit"
  readonly text: string
  readonly expr: Expr
  readonly line: number
}

type ParsedStatement = ParsedExpression | ParsedSurface | ParsedAssignment | ParsedFunction | ParsedImplicit

type AcceptedSurface = {
  readonly kind: "surface"
  readonly axis: SurfaceAxis
  readonly label: string
  readonly expr: Expr
  readonly line: number
  readonly variables: readonly string[]
  // PMT ISSUE [261228]: restriction bounds may reference sliders, so their free variables join the surface's.
  readonly constraintVariables: readonly string[]
  readonly constraints: readonly SurfaceConstraint[]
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
  readonly label: string
  readonly expr: Expr
  readonly line: number
  readonly variables: readonly string[]
}

type AcceptedImplicit = {
  readonly kind: "implicit"
  readonly label: string
  readonly expr: Expr
  readonly line: number
  readonly variables: readonly string[]
  readonly plane: "xy" | "xz" | "yz" | "xyz"
}

type Accepted = AcceptedSurface | AcceptedAssignment | AcceptedPoint | AcceptedImplicit

// PMT ISSUE [261228]: Desmos writes restrictions as a trailing braced block such as
// `z = 1 \{-1 \le x \le 1\}`; split off the last top-level braced group at the end of a statement.
// PMT ISSUE [261228]: `\sqrt{...}`, `\frac{...}{...}` and similar commands own their brace groups; only a brace that
// follows a complete expression is a trailing restriction. Without this check `z = \sqrt{4 - x^2}` lost its radicand.
function braceOwnedByCommand(text: string, braceIndex: number): boolean {
  let end = braceIndex

  while (end > 0 && /\s/.test(text[end - 1] ?? "")) end--
  let start = end

  while (start > 0 && /[A-Za-z]/.test(text[start - 1] ?? "")) start--

  // PMT ISSUE [261228]: an escaped `\{` is a literal restriction brace, not a command argument.
  if (start === end) return false

  // PMT ISSUE [261228]: a LaTeX command is a backslash followed by letters (`\sqrt`, `\frac`, ...); the brace of
  // an unknown bare word stays a restriction block.
  return start > 0 && text[start - 1] === "\\"
}

function splitRestriction(text: string): { readonly body: string; readonly restriction?: string } | undefined {
  const trimmed = text.trimEnd()

  if (!trimmed.endsWith("}")) return { body: text }
  let depth = 0

  for (let index = trimmed.length - 1; index >= 0; index--) {
    const char = trimmed[index]
    // PMT ISSUE [261228]: Desmos also accepts escaped `\{ ... \}` restriction braces; skip the preceding
    // backslash so the group is still found as a trailing restriction.
    const escaped = index > 0 && trimmed[index - 1] === "\\"

    if (char === "}") depth++
    else if (char === "{") {
      depth--

      if (depth !== 0) continue

      const start = escaped ? index - 1 : index

      // A brace that opens the whole statement is a grouping, not a restriction.
      if (trimmed.slice(0, start).trim() === "") return { body: text }

      // PMT ISSUE [261228]: a command argument (`\sqrt{...}`, `\text{...}`) is part of the expression, not a
      // restriction block, so the whole statement stays intact.
      if (!escaped && braceOwnedByCommand(trimmed, index)) return { body: text }

      return { body: trimmed.slice(0, start).trimEnd(), restriction: trimmed.slice(index + 1, trimmed.length - (escaped ? 2 : 1)) }
    }
  }

  return undefined
}

// PMT ISSUE [261228]: `and` separates conditions; `\text{ and }` and `\land` are the LaTeX spellings Desmos accepts.
function splitRestrictionTerms(text: string): readonly string[] {
  return text
    .replace(/\\text\s*\{\s*and\s*\}/gi, " and ")
    .replace(/\\land\b/g, " and ")
    .split(/\band\b/u)
    .map((term) => term.trim())
    .filter((term) => term !== "")
}

// PMT ISSUE [261228]: plain `<=` / `>=` are common shorthand next to the LaTeX relation commands.
const RELATION = /\\(le|leq|leqslant|ge|geq|geqslant)\b|<=|>=/g

// PMT ISSUE [261228]: one condition is a chained relation `lo \le x \le hi`, a membership `x \in [lo, hi]`, or a
// single `a \le b`; each maps to the same `a \le b` / `a \ge b` constraints the renderer evaluates.
function parseRestrictionTerm(
  text: string,
  parse: (text: string, line: number) => Expr | undefined,
  line: number,
): readonly SurfaceConstraint[] | undefined {
  const membership = /^(.+?)\\in\s*\[(.+),(.+)\]$/u.exec(text.trim())

  if (membership) {
    const target = parse(membership[1] ?? "", line)
    const lower = parse(membership[2] ?? "", line)
    const upper = parse(membership[3] ?? "", line)

    if (!target || !lower || !upper) return undefined

    return [
      { expr: target, op: ">=", bound: lower },
      { expr: target, op: "<=", bound: upper },
    ]
  }

  const parts: string[] = []
  const operators: ("<=" | ">=")[] = []
  let cursor = 0

  for (const match of text.matchAll(RELATION)) {
    const at = match.index ?? 0

    parts.push(text.slice(cursor, at))
    operators.push(match[1]?.startsWith("g") ? ">=" : "<=")
    cursor = at + match[0].length
  }

  parts.push(text.slice(cursor))

  if (operators.length === 0 || parts.length !== operators.length + 1) return undefined
  const exprs = parts.map((part) => parse(part, line))

  if (exprs.some((expr) => !expr)) return undefined

  return operators.map((op, index) => ({
    expr: exprs[index]!,
    op,
    bound: exprs[index + 1]!,
  }))
}

function parseRestriction(
  text: string,
  parse: (text: string, line: number) => Expr | undefined,
  line: number,
): readonly SurfaceConstraint[] | undefined {
  const constraints: SurfaceConstraint[] = []

  for (const term of splitRestrictionTerms(text)) {
    const parsed = parseRestrictionTerm(term, parse, line)

    if (!parsed) return undefined

    constraints.push(...parsed)
  }

  return constraints.length > 0 ? constraints : undefined
}

// PMT ISSUE [261228]: parse `lhs = rhs` into `lhs - rhs` when the equation cannot be read as an explicit surface,
// function definition or assignment; returns undefined when either side fails to parse so normal validation reports it.
// PMT ISSUE [261228]: the plane an implicit zero set lives on also names the free axes its field depends on.
function planeVariables(plane: "xy" | "xz" | "yz" | "xyz"): readonly ("x" | "y" | "z")[] {
  if (plane === "xyz") return ["x", "y", "z"]

  if (plane === "xy") return ["x", "y"]

  return plane === "xz" ? ["x", "z"] : ["y", "z"]
}

function parseImplicit(
  entry: { readonly line: number; readonly text: string; readonly restriction?: string },
  equals: number,
): ParsedImplicit | undefined {
  if (entry.restriction !== undefined) return undefined

  const lhsText = entry.text.slice(0, equals).trim()
  const rhsText = entry.text.slice(equals + 1).trim()

  if (!lhsText || !rhsText) return undefined

  const left = parseExpression(lhsText)

  if ("error" in left) return undefined
  const right = parseExpression(rhsText)

  if ("error" in right) return undefined
  const expr: Expr = { type: "binary", op: "-", left: left.expr, right: right.expr }

  // PMT ISSUE [261228]: a variable-free equation like `2 = 3` is a constant assignment error, not a curve; only
  // relations touching a coordinate axis become implicit equations.
  if (!freeVariables(expr).some((name) => name === "x" || name === "y" || name === "z")) return undefined

  return { kind: "implicit", text: entry.text, expr, line: entry.line }
}

export function parsePlot3D(source: string): Plot3D {
  const entries = splitStatements(source)
  const errors: Plot3DError[] = []

  // PMT ISSUE [261228]: decoded per line so every consumer below parses the statement without its trailing
  // `{...}` restriction, which would otherwise be read as an expression group multiplied onto the right-hand side.
  const bodies = entries.map((entry) => {
    const split = splitRestriction(entry.text)

    if (!split) {
      errors.push({ line: entry.line, kind: "restriction" })

      return { line: entry.line, text: entry.text, restriction: undefined }
    }

    return { line: entry.line, text: split.body, restriction: split.restriction }
  })

  // PMT ISSUE [261225]: named functions are collected first so a call may precede the line that defines it; the
  // declared argument count travels to the parser so multi-argument calls and arity errors check at parse time.
  const knownFunctions = new Map<string, number>()
  const declaredNames = new Set<string>()

  for (const entry of bodies) {
    const equals = findTopLevel(entry.text, "=")

    if (equals === -1) continue
    const lhs = normalizeLhs(entry.text.slice(0, equals))
    const call = CALL.exec(lhs)

    if (call) {
      const name = call[1] ?? ""
      const args = parseArguments(call[2] ?? "")

      if (args && !isReservedVariable(name) && !args.some(isReserved)) knownFunctions.set(name, args.length)

      continue
    }

    if (NAME.test(lhs) && !isReservedVariable(lhs)) declaredNames.add(lhs)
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

  for (const entry of bodies) {
    const { line, text, restriction } = entry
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

    // PMT ISSUE [261228]: `x = ...` and `y = ...` are axis surfaces too, so the plane `x = y` parses instead
    // of reporting the left-hand axis name as reserved.
    if (lhs === "z" || lhs === "x" || lhs === "y") {
      const range = extractRange(rhsRaw)

      if (range.kind !== "none") {
        errors.push({ line, kind: "range" })

        continue
      }

      const expr = parse(rhsRaw, line)

      if (!expr) continue

      // PMT ISSUE [261228]: no restriction keeps the surface spanning the full domain.
      if (restriction === undefined) {
        parsed.push({ kind: "surface", axis: lhs, text, expr, line })

        continue
      }

      const constraints = parseRestriction(restriction, parse, line)

      if (!constraints) {
        errors.push({ line, kind: "restriction" })

        continue
      }

      parsed.push({ kind: "surface", axis: lhs, text, expr, line, constraints })

      continue
    }

    const call = CALL.exec(lhs)

    if (call) {
      const name = call[1] ?? ""
      const args = parseArguments(call[2] ?? "")

      if (isReservedVariable(name)) {
        errors.push({ line, kind: "reserved", name })

        continue
      }

      if (!args) {
        errors.push({ line, kind: "assignment" })

        continue
      }

      const reservedArgument = args.find(isReserved)

      if (reservedArgument !== undefined) {
        errors.push({ line, kind: "reserved", name: reservedArgument })

        continue
      }

      if (extractRange(rhsRaw).kind !== "none") {
        errors.push({ line, kind: "range" })

        continue
      }

      const expr = parse(rhsRaw, line)

      if (expr) parsed.push({ kind: "function", name, arguments: args, text, expr, line })

      continue
    }

    // PMT ISSUE [261228]: an equation whose left side is an expression (not a lone variable, function call or axis)
    // is an implicit relation such as `x^2 + y^2 = 4`; store `lhs - rhs` as the zero-set expression.
    if (!NAME.test(lhs)) {
      const implicitCandidate = parseImplicit(entry, equals)

      if (implicitCandidate) {
        parsed.push(implicitCandidate)

        continue
      }
    }

    if (NAME.test(lhs)) {
      if (isReservedVariable(lhs)) {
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
    userFunctions.set(statement.name, { arguments: statement.arguments, expr: statement.expr })
  }

  const lastByName = new Map<string, ParsedAssignment>()

  for (const statement of parsed) {
    if (statement.kind === "assignment") lastByName.set(statement.name, statement)
  }

  const types = new Map<string, Kind>()
  const functionTypes = new Map<string, Kind>()
  const invalidFunctions = new Set<string>()
  const context: TypeContext = { types, functionTypes, userFunctions, invalidFunctions }

  for (let iteration = 0; iteration < 32; iteration++) {
    let changed = false

    for (const [name, statement] of lastByName) {
      const inferred = inferType(statement.expr, context)

      if (types.get(name) !== inferred) {
        types.set(name, inferred)
        changed = true
      }
    }

    for (const [name, statement] of effectiveFunction) {
      const local = new Map<string, Kind>(statement.arguments.map((argument) => [argument, "number"]))
      const inferred = inferType(statement.expr, context, local)

      if (functionTypes.get(name) !== inferred) {
        functionTypes.set(name, inferred)
        changed = true
      }
    }

    if (!changed) break
  }

  const functionFree = new Map<string, readonly string[]>()

  for (const [name, statement] of effectiveFunction) {
    const free = freeVariables(statement.expr, statement.arguments, userFunctions)

    functionFree.set(name, free)
    const reserved = firstReservation(free)

    if (reserved) {
      errors.push({ line: statement.line, kind: "reserved", name: reserved })
      invalidFunctions.add(name)
    }
  }

  // PMT ISSUE [261225]: a malformed function body invalidates calls to it too, so re-check until nothing new fails.
  for (let round = 0; round < 16; round++) {
    let changed = false

    for (const [name, statement] of effectiveFunction) {
      if (invalidFunctions.has(name)) continue
      const local = new Map<string, Kind>(statement.arguments.map((argument) => [argument, "number"]))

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

    if (statement.kind === "surface") {
      if (!isValid(statement.expr, context) || inferType(statement.expr, context) !== "number") {
        errors.push({ line: statement.line, kind: "point" })

        continue
      }

      // PMT ISSUE [261228]: a surface binds the two axes it does not output, so `x = y` accepts y and `z =` stays
      // limited to x and y.
      const free = freeVariables(statement.expr, SURFACE_BOUND[statement.axis], userFunctions)
      const reserved = firstReservation(free)

      if (reserved) {
        errors.push({ line: statement.line, kind: "reserved", name: reserved })

        continue
      }

      // PMT ISSUE [261228]: restrictions are expressions over all three coordinates plus sliders, and any free name
      // they introduce becomes a slider like a surface variable.
      const bound = SURFACE_BOUND[statement.axis]
      const constraints = statement.constraints ?? []

      // PMT ISSUE [261228]: restrictions may read any of x, y, z plus sliders; their free names are collected so the
      // type check and slider discovery share one list.
      const constraintVariables = constraints.flatMap((constraint) => [
        ...freeVariables(constraint.expr, bound, userFunctions),
        ...freeVariables(constraint.bound, bound, userFunctions),
      ])

      const constraintContext = { ...context, types: new Map(context.types) }

      for (const name of constraintVariables) {
        if (!constraintContext.types.has(name)) constraintContext.types.set(name, "number")
      }

      const constraintReserved = firstReservation(constraintVariables)

      if (constraintReserved) {
        errors.push({ line: statement.line, kind: "reserved", name: constraintReserved })

        continue
      }

      if (
        !constraints.every(
          (constraint) =>
            isValid(constraint.expr, constraintContext) &&
            isValid(constraint.bound, constraintContext) &&
            inferType(constraint.expr, constraintContext) === "number" &&
            inferType(constraint.bound, constraintContext) === "number",
        )
      ) {
        errors.push({ line: statement.line, kind: "point" })

        continue
      }

      accepted.push({
        kind: "surface",
        axis: statement.axis,
        label: statement.text,
        expr: statement.expr,
        line: statement.line,
        variables: free,
        constraintVariables,
        constraints,
      })

      continue
    }

    if (statement.kind === "implicit") {
      if (!isValid(statement.expr, context) || inferType(statement.expr, context) !== "number") {
        errors.push({ line: statement.line, kind: "point" })

        continue
      }

      // PMT ISSUE [261228]: implicit relations read any subset of x, y, z plus sliders; names outside the axes
      // become automatic sliders like surface variables. x/y/z are the equation's coordinates, never reserved.
      const free = freeVariables(statement.expr)
      const axisNames = free.filter((name) => name === "x" || name === "y" || name === "z")
      const otherNames = free.filter((name) => name !== "x" && name !== "y" && name !== "z")

      if (axisNames.length === 0) {
        errors.push({ line: statement.line, kind: "value" })

        continue
      }

      const reserved = firstReservation(otherNames)

      if (reserved) {
        errors.push({ line: statement.line, kind: "reserved", name: reserved })

        continue
      }

      const plane =
        axisNames.length === 3
          ? "xyz"
          : axisNames.includes("x") && axisNames.includes("y")
            ? "xy"
            : axisNames.includes("x")
              ? "xz"
              : "yz"

      accepted.push({
        kind: "implicit",
        label: statement.text,
        expr: statement.expr,
        line: statement.line,
        variables: otherNames,
        plane,
      })

      continue
    }

    if (statement.kind === "expression") {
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

        accepted.push({ kind: "point", label: statement.text, expr: statement.expr, line: statement.line, variables: free })

        continue
      }

      const free = freeVariables(statement.expr, SURFACE_BOUND.z, userFunctions)
      const reserved = firstReservation(free)

      if (reserved) {
        errors.push({ line: statement.line, kind: "reserved", name: reserved })

        continue
      }

      accepted.push({
        kind: "surface",
        axis: "z",
        label: statement.text,
        expr: statement.expr,
        line: statement.line,
        variables: free,
        constraintVariables: [],
        constraints: [],
      })

      continue
    }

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
  }

  const definitions = new Map<string, ParamDefinition>()
  const pointDefinitions = new Map<string, Expr>()
  const pointLines = new Map<string, number>()
  const forms: Plot3DForm[] = []
  const surfaces: Surface[] = []
  const implicits: Implicit[] = []
  const points: Plot3DPoint[] = []
  let color = 0

  for (const entry of accepted) {
    if (entry.kind === "assignment") {
      definitions.set(entry.name, { ast: entry.expr, line: entry.line, variables: entry.variables })

      continue
    }

    if (entry.kind === "implicit") {
      // PMT ISSUE [261228]: the unified field is `lhs - rhs`; its zero set on `plane` is both the legacy `Implicit`
      // entry and the `forms` entry the scene consumes.
      const form: Implicit = {
        label: entry.label,
        field: entry.expr,
        expr: entry.expr,
        variables: planeVariables(entry.plane),
        plane: entry.plane,
        graphAxis: undefined,
        graphExpr: undefined,
        color: color++,
        line: entry.line,
        constraints: [],
      }

      implicits.push(form)
      forms.push(form)

      continue
    }

    if (entry.kind === "point") {
      if (entry.name) {
        pointDefinitions.set(entry.name, entry.expr)
        pointLines.set(entry.name, entry.line)
      }

      points.push({ name: entry.name, label: entry.label, expr: entry.expr, color: color++, line: entry.line })

      continue
    }

    // PMT ISSUE [261228]: an explicit graph `axis = f(...)` is the `axis - f = 0` field; the form carries the
    // original output axis and right-hand side so the sampler still evaluates `f` directly.
    const axis = entry.axis

    const field: Expr = {
      type: "binary",
      op: "-",
      left: { type: "variable", name: axis },
      right: entry.expr,
    }

    const form: Surface = {
      label: entry.label,
      field,
      expr: entry.expr,
      axis,
      graphAxis: axis,
      graphExpr: entry.expr,
      variables: [axis],
      plane: undefined,
      color: color++,
      line: entry.line,
      constraints: entry.constraints,
    }

    surfaces.push(form)
    forms.push(form)
  }

  // Report cycles across scalar variables and named points.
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

    for (let index = points.length - 1; index >= 0; index--) {
      const name = points[index]?.name

      if (name && cyclicNames.has(name)) points.splice(index, 1)
    }
  }

  const parameterMap = new Map<string, Plot3DParam>()
  const parameterEntries: { readonly param: Plot3DParam; readonly order: number }[] = []
  let parameterOrder = 0

  const addParameter = (param: Plot3DParam) => {
    if (parameterMap.has(param.name)) return
    parameterMap.set(param.name, param)
    parameterEntries.push({ param, order: parameterOrder++ })
  }

  const addAuto = (names: readonly string[], line: number) => {
    for (const name of names) {
      if (declaredNames.has(name) || parameterMap.has(name)) continue

      // PMT ISSUE [261225]: built-in names and the plot axes never become automatic sliders.
      if (isReservedVariable(name)) continue
      addParameter({ name, value: 1, ...defaultRange(1), line })
    }
  }

  const addConstant = (name: string, expr: Expr, line: number, range?: Range) => {
    const value = evaluate(expr, () => Number.NaN, userFunctions)

    if (!Number.isFinite(value)) {
      errors.push({ line, kind: "value" })
      definitions.delete(name)

      return
    }

    const bounds = range ?? defaultRange(value)
    const initial = Math.min(bounds.max, Math.max(bounds.min, value))

    addParameter({ name, value: initial, ...bounds, line })
  }

  for (const entry of accepted) {
    addAuto(entry.variables, entry.line)

    // PMT ISSUE [261228]: sliders referenced only inside a restriction still need a control to move them.
    if (entry.kind === "surface") addAuto(entry.constraintVariables, entry.line)

    if (entry.kind !== "assignment") continue

    if (entry.variables.length > 0) continue
    addConstant(entry.name, entry.expr, entry.line, entry.range)
  }

  for (const pending of functionPendings) addAuto(pending.variables, pending.statement.line)

  const parameters = parameterEntries
    .sort((a, b) => a.param.line - b.param.line || a.order - b.order)
    .map((entry) => entry.param)

  errors.sort((a, b) => a.line - b.line)

  return {
    surfaces,
    implicits,
    forms,
    points,
    parameters,
    definitions,
    pointDefinitions,
    userFunctions,
    errors,
  }
}

/** A lazy resolver for every variable and point in a 3D plot, shared by sliders, surfaces and readouts. */
export type Plot3DEnvironment = {
  readonly value: (expr: Expr) => Value
  readonly surfaceAt: (expr: Expr, x: number, y: number) => number
  // PMT ISSUE [261228]: evaluate a surface whose output is `axis`; `first` and `second` follow the bound axes in
  // `SURFACE_BOUND` order (z takes x, y; x takes y, z; y takes x, z).
  readonly axisSurfaceAt: (expr: Expr, axis: SurfaceAxis, first: number, second: number) => number
  readonly number: (name: string) => number
  readonly point: (name: string) => PointValue | undefined
  // PMT ISSUE [261228]: evaluate a surface's trailing restriction terms at a full 3D point.
  readonly evaluateConstraint: (expr: Expr, x: number, y: number, z: number) => number
  readonly surfaceConstraints: (
    surface: Surface,
  ) => readonly (readonly [expr: Expr, op: "<=" | ">=", bound: Expr])[]
}

export function createEnvironment3D(plot: Plot3D, overrides: ReadonlyMap<string, number>): Plot3DEnvironment {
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

  const context: EvaluationContext = {
    lookup: resolveNumber,
    userFunctions: plot.userFunctions,
    pointLookup: resolvePoint,
  }

  // PMT ISSUE [261225]: orbiting a 3D surface evaluates the grid on every frame; reuse one locals map and context.
  const surfaceLocals = new Map<string, number>()

  const surfaceContext: EvaluationContext = {
    lookup: resolveNumber,
    locals: surfaceLocals,
    userFunctions: plot.userFunctions,
    pointLookup: (name) => (name === "x" || name === "y" ? undefined : resolvePoint(name)),
  }

  const axisSurfaceAt = (expr: Expr, axis: SurfaceAxis, first: number, second: number): number => {
    const [boundFirst, boundSecond] = SURFACE_BOUND[axis]

    surfaceLocals.set(boundFirst, first)
    surfaceLocals.set(boundSecond, second)
    const result = evaluateValue(expr, surfaceContext)

    return isPointValue(result) ? Number.NaN : result
  }

  const surfaceAt = (expr: Expr, x: number, y: number): number => axisSurfaceAt(expr, "z", x, y)

  // PMT ISSUE [261228]: a restriction's terms are evaluated at a full `(x, y, z)` point so every axis can appear in
  // the bound, e.g. `{z \le 1}` on a vertical surface.
  const constraintLocals = new Map<string, number>()

  const constraintContext: EvaluationContext = {
    lookup: resolveNumber,
    locals: constraintLocals,
    userFunctions: plot.userFunctions,
    pointLookup: (name) => (name === "x" || name === "y" || name === "z" ? undefined : resolvePoint(name)),
  }

  const evaluateConstraint = (expr: Expr, x: number, y: number, z: number): number => {
    constraintLocals.set("x", x)
    constraintLocals.set("y", y)
    constraintLocals.set("z", z)
    const result = evaluateValue(expr, constraintContext)

    return isPointValue(result) ? Number.NaN : result
  }

  // PMT ISSUE [261228]: a surface's restrictions as half-planes over its `(u, v)` parameters, empty when the surface
  // has none so the renderer keeps the fast unclipped grid path.
  const surfaceConstraints = (
    surface: Surface,
  ): readonly (readonly [expr: Expr, op: "<=" | ">=", bound: Expr])[] =>
    surface.constraints.map((constraint) => [constraint.expr, constraint.op, constraint.bound] as const)

  return {
    value: (expr) => evaluateValue(expr, context),
    surfaceAt,
    axisSurfaceAt,
    number: resolveNumber,
    point: resolvePoint,
    // PMT ISSUE [261228]: clipping reads restriction terms through these two hooks.
    evaluateConstraint,
    surfaceConstraints,
  }
}

export function resolveParameters3D(
  plot: Plot3D,
  values: ReadonlyMap<string, number>,
): ReadonlyMap<string, number> {
  const environment = createEnvironment3D(plot, values)
  const resolved = new Map<string, number>()

  for (const param of plot.parameters) resolved.set(param.name, environment.number(param.name))

  for (const name of plot.definitions.keys()) {
    if (!resolved.has(name)) resolved.set(name, environment.number(name))
  }

  return resolved
}

// PMT ISSUE [261225]: the 3D UI reads the same statement, tick and formatting helpers as the 2D UI.
export { formatTick, formatValue, niceStep, splitStatements } from "../core/syntax"

export { evaluate, freeVariables } from "../core/expr"

export { parseExpression, serializeExpr } from "../core/latex"

export { isPointValue } from "../core/expr"
