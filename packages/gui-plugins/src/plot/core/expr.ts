// PMT ISSUE [261225]: shared expression model for the plot package: LaTeX formulas compile to this AST, which both
// the 2D renderer and the future 3D renderer evaluate.
export type Expr =
  | { readonly type: "number"; readonly value: number }
  | { readonly type: "variable"; readonly name: string }
  | { readonly type: "unary"; readonly op: "-"; readonly operand: Expr }
  | { readonly type: "binary"; readonly op: "+" | "-" | "*" | "/" | "^" | "%"; readonly left: Expr; readonly right: Expr }
  | { readonly type: "call"; readonly name: string; readonly args: readonly Expr[] }
  // PMT ISSUE [261225]: points are tuples of scalar coordinates; a vector keeps any dimension so 3D reuses the core.
  | { readonly type: "point"; readonly coords: readonly Expr[] }

// PMT ISSUE [261225]: named functions take a list of arguments so the 3D plot can evaluate surfaces such as `f(x, y)`.
/** A named function defined as `f(x) = ...` or `f(x, y) = ...` and callable from other statements. */
export type UserFunction = {
  readonly arguments: readonly string[]
  readonly expr: Expr
}

export type ExpressionError =
  | { readonly kind: "syntax"; readonly column: number }
  | { readonly kind: "function"; readonly name: string }
  | { readonly kind: "arity"; readonly name: string }

export type PointValue = {
  readonly coords: readonly number[]
}

export type Value = number | PointValue

export const isPointValue = (value: Value): value is PointValue =>
  // PMT ISSUE [261225]: Value is a closed number | PointValue union, so the object branch is exactly a point value.
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- the closed union guarantees non-numbers are PointValue objects
  typeof value === "object"

export const pointValue = (coords: readonly number[]): PointValue => ({ coords })

export type FunctionSpec = {
  readonly min: number
  readonly max: number
  readonly apply: (args: readonly number[]) => number
}

export const CONSTANTS = new Map<string, number>([
  ["pi", Math.PI],
  ["π", Math.PI],
  ["tau", Math.PI * 2],
  ["τ", Math.PI * 2],
  ["e", Math.E],
])

export const FUNCTIONS = new Map<string, FunctionSpec>([
  ["sin", { min: 1, max: 1, apply: ([x]) => Math.sin(x) }],
  ["cos", { min: 1, max: 1, apply: ([x]) => Math.cos(x) }],
  ["tan", { min: 1, max: 1, apply: ([x]) => Math.tan(x) }],
  ["csc", { min: 1, max: 1, apply: ([x]) => 1 / Math.sin(x) }],
  ["sec", { min: 1, max: 1, apply: ([x]) => 1 / Math.cos(x) }],
  ["cot", { min: 1, max: 1, apply: ([x]) => 1 / Math.tan(x) }],
  ["arcsin", { min: 1, max: 1, apply: ([x]) => Math.asin(x) }],
  ["arccos", { min: 1, max: 1, apply: ([x]) => Math.acos(x) }],
  ["arctan", { min: 1, max: 1, apply: ([x]) => Math.atan(x) }],
  ["sinh", { min: 1, max: 1, apply: ([x]) => Math.sinh(x) }],
  ["cosh", { min: 1, max: 1, apply: ([x]) => Math.cosh(x) }],
  ["tanh", { min: 1, max: 1, apply: ([x]) => Math.tanh(x) }],
  ["asinh", { min: 1, max: 1, apply: ([x]) => Math.asinh(x) }],
  ["acosh", { min: 1, max: 1, apply: ([x]) => Math.acosh(x) }],
  ["atanh", { min: 1, max: 1, apply: ([x]) => Math.atanh(x) }],
  ["sqrt", { min: 1, max: 1, apply: ([x]) => Math.sqrt(x) }],
  ["cbrt", { min: 1, max: 1, apply: ([x]) => Math.cbrt(x) }],
  ["abs", { min: 1, max: 1, apply: ([x]) => Math.abs(x) }],
  ["exp", { min: 1, max: 1, apply: ([x]) => Math.exp(x) }],
  ["ln", { min: 1, max: 1, apply: ([x]) => Math.log(x) }],
  ["log", { min: 1, max: 2, apply: ([x, base]) => (base === undefined ? Math.log10(x) : Math.log(x) / Math.log(base)) }],
  ["log10", { min: 1, max: 1, apply: ([x]) => Math.log10(x) }],
  ["log2", { min: 1, max: 1, apply: ([x]) => Math.log2(x) }],
  ["floor", { min: 1, max: 1, apply: ([x]) => Math.floor(x) }],
  ["ceil", { min: 1, max: 1, apply: ([x]) => Math.ceil(x) }],
  ["round", { min: 1, max: 1, apply: ([x]) => Math.round(x) }],
  ["sign", { min: 1, max: 1, apply: ([x]) => Math.sign(x) }],
  ["min", { min: 1, max: Number.POSITIVE_INFINITY, apply: (args) => Math.min(...args) }],
  ["max", { min: 1, max: Number.POSITIVE_INFINITY, apply: (args) => Math.max(...args) }],
  ["pow", { min: 2, max: 2, apply: ([x, y]) => x ** y }],
  ["atan2", { min: 2, max: 2, apply: ([y, x]) => Math.atan2(y, x) }],
])

type PointFunctionSpec = {
  readonly min: number
  readonly max: number
  readonly returns: "number" | "point"
  readonly apply: (args: readonly PointValue[]) => Value
}

// PMT ISSUE [261225]: point-aware functions let points be referenced from other expressions (`distance(p, q)`).
export const POINT_FUNCTIONS = new Map<string, PointFunctionSpec>([
  [
    "distance",
    {
      min: 2,
      max: 2,
      returns: "number",
      apply: ([first, second]) =>
        Math.hypot(...first.coords.map((coord, index) => coord - (second.coords[index] ?? Number.NaN))),
    },
  ],
  [
    "midpoint",
    {
      min: 2,
      max: 2,
      returns: "point",
      apply: ([first, second]) =>
        pointValue(first.coords.map((coord, index) => (coord + (second.coords[index] ?? Number.NaN)) / 2)),
    },
  ],
])

export const GREEK_COMMANDS = new Set([
  "alpha",
  "beta",
  "gamma",
  "delta",
  "epsilon",
  "varepsilon",
  "zeta",
  "eta",
  "theta",
  "vartheta",
  "iota",
  "kappa",
  "lambda",
  "mu",
  "nu",
  "xi",
  "omicron",
  "rho",
  "sigma",
  "varsigma",
  "upsilon",
  "phi",
  "varphi",
  "chi",
  "psi",
  "omega",
])

// PMT ISSUE [261225]: LaTeX function commands map to evaluator names; `\operatorname{...}` covers the rest.
export const FUNCTION_COMMANDS = new Map<string, string>([
  ["sin", "sin"],
  ["cos", "cos"],
  ["tan", "tan"],
  ["csc", "csc"],
  ["sec", "sec"],
  ["cot", "cot"],
  ["arcsin", "arcsin"],
  ["arccos", "arccos"],
  ["arctan", "arctan"],
  ["sinh", "sinh"],
  ["cosh", "cosh"],
  ["tanh", "tanh"],
  ["exp", "exp"],
  ["ln", "ln"],
  ["log", "log"],
  ["min", "min"],
  ["max", "max"],
])

const MAX_CALL_DEPTH = 32

export type EvaluationContext = {
  readonly lookup: (name: string) => number
  /** Bound names visible only in the current expression, such as a curve's `x` or a function's argument. */
  readonly locals?: ReadonlyMap<string, number>
  readonly userFunctions?: ReadonlyMap<string, UserFunction>
  readonly pointLookup?: (name: string) => PointValue | undefined
}

export function evaluateValue(expr: Expr, context: EvaluationContext): Value {
  return evaluateNode(expr, context, 0)
}

function evaluateNode(expr: Expr, context: EvaluationContext, depth: number): Value {
  if (expr.type === "number") return expr.value

  if (expr.type === "variable") {
    const local = context.locals?.get(expr.name)

    if (local !== undefined) return local
    const point = context.pointLookup?.(expr.name)

    if (point) return point

    return context.lookup(expr.name)
  }

  if (expr.type === "unary") {
    const operand = evaluateNode(expr.operand, context, depth)

    if (isPointValue(operand)) return pointValue(operand.coords.map((coord) => -coord))

    return -operand
  }

  if (expr.type === "binary") {
    const left = evaluateNode(expr.left, context, depth)
    const right = evaluateNode(expr.right, context, depth)

    return evaluateBinary(expr.op, left, right)
  }

  if (expr.type === "point") {
    const coords = expr.coords.map((coord) => {
      const value = evaluateNode(coord, context, depth)

      return isPointValue(value) ? Number.NaN : value
    })

    return pointValue(coords)
  }

  const numeric = FUNCTIONS.get(expr.name)

  if (numeric) {
    const args = expr.args.map((arg) => {
      const value = evaluateNode(arg, context, depth)

      return isPointValue(value) ? Number.NaN : value
    })

    return numeric.apply(args)
  }

  const pointFunction = POINT_FUNCTIONS.get(expr.name)

  if (pointFunction) {
    const args = expr.args.map((arg) => {
      const value = evaluateNode(arg, context, depth)

      // PMT ISSUE [261225]: point functions require points; passing a scalar coordinate is a typed error.
      return isPointValue(value) ? value : pointValue([Number.NaN])
    })

    return pointFunction.apply(args)
  }

  const custom = context.userFunctions?.get(expr.name)

  // PMT ISSUE [261225]: a user function requires exactly its declared argument count; a mismatch evaluates to NaN.
  if (!custom || expr.args.length !== custom.arguments.length || depth >= MAX_CALL_DEPTH) return Number.NaN
  const bound = new Map<string, number>()

  for (const [index, arg] of expr.args.entries()) {
    const value = evaluateNode(arg, context, depth)

    if (isPointValue(value)) return Number.NaN
    const name = custom.arguments[index]

    if (name !== undefined) bound.set(name, value)
  }

  // PMT ISSUE [261225]: user functions resolve free names globally, so a curve's local `x` never leaks into a called
  // function; only the declared arguments are bound, and each shadows a point of the same name.
  return evaluateNode(
    custom.expr,
    {
      lookup: context.lookup,
      locals: bound,
      userFunctions: context.userFunctions,
      pointLookup: (name) => (custom.arguments.includes(name) ? undefined : context.pointLookup?.(name)),
    },
    depth + 1,
  )
}

function evaluateBinary(op: "+" | "-" | "*" | "/" | "^" | "%", left: Value, right: Value): Value {
  // PMT ISSUE [261225]: branch on the Value union view instead of runtime typeof probes.
  if (!isPointValue(left) && !isPointValue(right)) {
    if (op === "+") return left + right

    if (op === "-") return left - right

    if (op === "*") return left * right

    if (op === "/") return left / right

    if (op === "^") return left ** right

    return left % right
  }

  // PMT ISSUE [261225]: points support coordinate-wise arithmetic and scaling, so derived points and point offsets work.
  if (op === "+" || op === "-") {
    if (!isPointValue(left) || !isPointValue(right)) return Number.NaN
    const sign = op === "+" ? 1 : -1

    return pointValue(left.coords.map((coord, index) => coord + sign * (right.coords[index] ?? Number.NaN)))
  }

  // PMT ISSUE [261225]: point division only accepts a scalar divisor, checked through the Value union.
  if (op === "/") {
    if (!isPointValue(left) || isPointValue(right)) return Number.NaN

    if (right === 0) return pointValue(left.coords.map(() => Number.NaN))

    return pointValue(left.coords.map((coord) => coord / right))
  }

  // PMT ISSUE [261225]: point scaling picks the point and scalar branches from the Value union without typeof.
  if (op === "*") {
    const point = isPointValue(left) ? left : isPointValue(right) ? right : undefined
    const scalar = !isPointValue(left) ? left : !isPointValue(right) ? right : undefined

    if (!point || scalar === undefined) return Number.NaN

    return pointValue(point.coords.map((coord) => coord * scalar))
  }

  return Number.NaN
}

export function evaluate(
  expr: Expr,
  lookup: (name: string) => number,
  userFunctions?: ReadonlyMap<string, UserFunction>,
  pointLookup?: (name: string) => PointValue | undefined,
  locals?: ReadonlyMap<string, number>,
): number {
  const value = evaluateValue(expr, { lookup, userFunctions, pointLookup, locals })

  // PMT ISSUE [261225]: scalar contexts treat a point result as undefined (NaN) instead of leaking an object.
  return isPointValue(value) ? Number.NaN : value
}

/**
 * Names referenced by an expression, in encounter order, without resolving constants or built-in functions. `bound`
 * lists names bound at this position, and a called user function contributes its own free variables, so `y = f(x)`
 * picks up the parameters used inside `f`. A called function's free names resolve globally: its own argument is
 * bound, while an enclosing curve's `x` does not reach into the function body.
 */
export function freeVariables(
  expr: Expr,
  bound: readonly string[] = [],
  userFunctions?: ReadonlyMap<string, UserFunction>,
): readonly string[] {
  const found = new Set<string>()
  const visiting = new Set<string>()

  const visit = (node: Expr, boundNames: readonly string[]): void => {
    if (node.type === "number") return

    if (node.type === "variable") {
      if (!boundNames.includes(node.name)) found.add(node.name)

      return
    }

    if (node.type === "unary") {
      visit(node.operand, boundNames)

      return
    }

    if (node.type === "binary") {
      visit(node.left, boundNames)
      visit(node.right, boundNames)

      return
    }

    if (node.type === "point") {
      node.coords.forEach((coord) => visit(coord, boundNames))

      return
    }

    node.args.forEach((arg) => visit(arg, boundNames))

    if (FUNCTIONS.has(node.name) || POINT_FUNCTIONS.has(node.name) || visiting.has(node.name)) return
    const custom = userFunctions?.get(node.name)

    if (!custom) return
    visiting.add(node.name)
    // PMT ISSUE [261225]: every declared argument of a named function is bound inside its body.
    visit(custom.expr, custom.arguments)
    visiting.delete(node.name)
  }

  visit(expr, bound)

  return [...found]
}
