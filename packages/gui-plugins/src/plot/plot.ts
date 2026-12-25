// PMT ISSUE [261225]: add a Desmos-style function plotter for fenced `plot` code blocks: an expression engine with
// implicit multiplication and named functions, a plot-source compiler that turns lines like `y = a x^2` or `a = 2`
// into curves and adjustable parameters, and the curve sampler that draws one function across a viewport. Pure
// functions, so the parser and the sampler can be unit tested without a DOM.
/**
 * The expression engine behind ```` ```plot ```` blocks: a small parser for arithmetic expressions with implicit
 * multiplication, a plot-source compiler that turns lines into functions and adjustable parameters, and the curve
 * sampler that draws one function across a viewport.
 */

export type Expr =
  | { readonly type: "number"; readonly value: number }
  | { readonly type: "variable"; readonly name: string }
  | { readonly type: "unary"; readonly op: "-"; readonly operand: Expr }
  | { readonly type: "binary"; readonly op: "+" | "-" | "*" | "/" | "^" | "%"; readonly left: Expr; readonly right: Expr }
  | { readonly type: "call"; readonly name: string; readonly args: readonly Expr[] }

/** A single-argument function defined in the source as `f(x) = ...` and callable from other lines. */
export type UserFunction = {
  readonly argument: string
  readonly expr: Expr
}

export type ExpressionError =
  | { readonly kind: "syntax"; readonly column: number }
  | { readonly kind: "function"; readonly name: string }
  | { readonly kind: "arity"; readonly name: string }

export type PlotError =
  | ({ readonly line: number } & ExpressionError)
  | { readonly line: number; readonly kind: "assignment" }
  | { readonly line: number; readonly kind: "reserved"; readonly name: string }
  | { readonly line: number; readonly kind: "range" }
  | { readonly line: number; readonly kind: "cycle"; readonly name: string }
  | { readonly line: number; readonly kind: "value" }

export type Range = { readonly min: number; readonly max: number; readonly step: number }

export type PlotParam = Range & {
  readonly name: string
  readonly value: number
}

export type PlotFunction = {
  readonly label: string
  readonly argument: string
  readonly expr: Expr
  /** Index into the series palette. */
  readonly color: number
}

export type PlotVertical = {
  readonly label: string
  readonly expr: Expr
  readonly color: number
}

export type ParamDefinition = {
  readonly ast: Expr
  readonly line: number
  readonly variables: readonly string[]
}

export type Plot = {
  readonly functions: readonly PlotFunction[]
  readonly verticals: readonly PlotVertical[]
  /** Adjustable parameters, in the order they first appear in the source. */
  readonly parameters: readonly PlotParam[]
  /** Every parameter definition, including derived ones that are not shown as sliders. */
  readonly definitions: ReadonlyMap<string, ParamDefinition>
  /** Named single-argument functions, by the name a call uses. A later definition of a name wins. */
  readonly userFunctions: ReadonlyMap<string, UserFunction>
  readonly errors: readonly PlotError[]
}

export type Viewport = { readonly cx: number; readonly cy: number; readonly scale: number }

type FunctionSpec = {
  readonly min: number
  readonly max: number
  readonly apply: (args: readonly number[]) => number
}

const CONSTANTS = new Map<string, number>([
  ["pi", Math.PI],
  ["π", Math.PI],
  ["tau", Math.PI * 2],
  ["τ", Math.PI * 2],
  ["e", Math.E],
])

const FUNCTIONS = new Map<string, FunctionSpec>([
  ["sin", { min: 1, max: 1, apply: ([x]) => Math.sin(x) }],
  ["cos", { min: 1, max: 1, apply: ([x]) => Math.cos(x) }],
  ["tan", { min: 1, max: 1, apply: ([x]) => Math.tan(x) }],
  ["csc", { min: 1, max: 1, apply: ([x]) => 1 / Math.sin(x) }],
  ["sec", { min: 1, max: 1, apply: ([x]) => 1 / Math.cos(x) }],
  ["cot", { min: 1, max: 1, apply: ([x]) => 1 / Math.tan(x) }],
  ["asin", { min: 1, max: 1, apply: ([x]) => Math.asin(x) }],
  ["arcsin", { min: 1, max: 1, apply: ([x]) => Math.asin(x) }],
  ["acos", { min: 1, max: 1, apply: ([x]) => Math.acos(x) }],
  ["arccos", { min: 1, max: 1, apply: ([x]) => Math.acos(x) }],
  ["atan", { min: 1, max: 1, apply: ([x]) => Math.atan(x) }],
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

type Token =
  | { readonly type: "number"; readonly value: number; readonly start: number }
  | { readonly type: "name"; readonly value: string; readonly start: number }
  | { readonly type: "op"; readonly value: string; readonly start: number }
  | { readonly type: "end"; readonly start: number }

class ParseFailure extends Error {
  readonly kind: ExpressionError["kind"]
  readonly column: number
  readonly fnName: string | undefined

  constructor(kind: ExpressionError["kind"], column: number, name?: string) {
    super(kind)
    this.kind = kind
    this.column = column
    this.fnName = name
  }
}

const NAME_START = /^[\p{L}_]$/u

const NAME_PART = /^[\p{L}0-9_]$/u

const NUMBER = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/

const OPERATORS = new Set(["+", "-", "*", "/", "^", "%", "(", ")", ","])

function tokenize(text: string): Token[] {
  const tokens: Token[] = []
  let index = 0

  while (index < text.length) {
    const char = text[index] ?? ""

    if (/\s/.test(char)) {
      index++

      continue
    }

    if (/[0-9.]/.test(char) && (char !== "." || /[0-9]/.test(text[index + 1] ?? ""))) {
      const match = NUMBER.exec(text.slice(index))

      if (!match) throw new ParseFailure("syntax", index + 1)
      tokens.push({ type: "number", value: Number(match[0]), start: index })
      index += match[0].length

      continue
    }

    if (NAME_START.test(char)) {
      const start = index

      index++

      while (index < text.length && NAME_PART.test(text[index] ?? "")) index++
      tokens.push({ type: "name", value: text.slice(start, index), start })

      continue
    }

    if (OPERATORS.has(char)) {
      tokens.push({ type: "op", value: char, start: index })
      index++

      continue
    }

    throw new ParseFailure("syntax", index + 1)
  }

  tokens.push({ type: "end", start: text.length })

  return tokens
}

const CUSTOM_FUNCTION: FunctionSpec = { min: 1, max: 1, apply: () => Number.NaN }

class Parser {
  private index = 0

  constructor(
    private readonly tokens: readonly Token[],
    private readonly functions: ReadonlySet<string>,
  ) {}

  parse(): Expr {
    const expr = this.parseSum()

    if (this.peek().type !== "end") this.fail("syntax", this.peek().start)

    return expr
  }

  private peek(): Token {
    return this.tokens[this.index]!
  }

  private advance(): Token {
    const token = this.peek()

    if (token.type !== "end") this.index++

    return token
  }

  private fail(kind: ExpressionError["kind"], start: number, name?: string): never {
    throw new ParseFailure(kind, start + 1, name)
  }

  private matchOp(value: string): boolean {
    const token = this.peek()

    if (token.type !== "op" || token.value !== value) return false
    this.index++

    return true
  }

  private parseSum(): Expr {
    let left = this.parseProduct()

    while (true) {
      const token = this.peek()

      if (token.type !== "op" || (token.value !== "+" && token.value !== "-")) break
      this.index++
      left = { type: "binary", op: token.value, left, right: this.parseProduct() }
    }

    return left
  }

  private parseProduct(): Expr {
    let left = this.parseUnary()

    while (true) {
      const token = this.peek()

      if (token.type === "op" && (token.value === "*" || token.value === "/" || token.value === "%")) {
        this.index++
        left = { type: "binary", op: token.value, left, right: this.parseUnary() }

        continue
      }

      // Implicit multiplication: `2x`, `2(x + 1)`, `(x + 1)(x - 1)`, `x sin(x)`.
      if (token.type === "number" || token.type === "name" || (token.type === "op" && token.value === "(")) {
        left = { type: "binary", op: "*", left, right: this.parseUnary() }

        continue
      }

      break
    }

    return left
  }

  private parseUnary(): Expr {
    const token = this.peek()

    if (token.type === "op" && (token.value === "-" || token.value === "+")) {
      this.index++
      const operand = this.parseUnary()

      return token.value === "-" ? { type: "unary", op: "-", operand } : operand
    }

    return this.parsePower()
  }

  private parsePower(): Expr {
    const base = this.parsePrimary()

    if (this.matchOp("^")) return { type: "binary", op: "^", left: base, right: this.parseUnary() }

    return base
  }

  private parsePrimary(): Expr {
    const token = this.peek()

    if (token.type === "number") {
      this.advance()

      return { type: "number", value: token.value }
    }

    if (token.type === "name") {
      this.advance()
      const constant = CONSTANTS.get(token.value)

      if (constant !== undefined) return { type: "number", value: constant }

      const fn = FUNCTIONS.get(token.value)

      if (fn) return { type: "call", name: token.value, args: this.parseArguments(token.value, fn, token.start) }

      if (this.functions.has(token.value))
        return { type: "call", name: token.value, args: this.parseArguments(token.value, CUSTOM_FUNCTION, token.start) }

      const next = this.peek()

      // A single-letter name before a parenthesis is implicit multiplication (`a(x + 1)`, `x(x - 1)`), the form
      // Desmos users write; a multi-letter name such as `foo(x)` is an unknown function.
      if (next.type === "op" && next.value === "(" && [...token.value].length > 1)
        this.fail("function", token.start, token.value)

      return { type: "variable", name: token.value }
    }

    if (token.type === "op" && token.value === "(") {
      this.advance()
      const expr = this.parseSum()

      if (!this.matchOp(")")) this.fail("syntax", this.peek().start)

      return expr
    }

    this.fail("syntax", token.start)
  }

  private parseArguments(name: string, fn: FunctionSpec, start: number): readonly Expr[] {
    const args: Expr[] = []

    if (this.matchOp("(")) {
      if (!this.matchOp(")")) {
        do {
          args.push(this.parseSum())
        } while (this.matchOp(","))

        if (!this.matchOp(")")) this.fail("syntax", this.peek().start)
      }
    } else {
      // A bare call takes the next power, so `sin x^2` means `sin(x^2)` while `sin x + 1` stays `sin(x) + 1`.
      args.push(this.parseUnary())
    }

    if (args.length < fn.min || args.length > fn.max) this.fail("arity", start, name)

    return args
  }
}

export function parseExpression(
  text: string,
  functions: ReadonlySet<string> = new Set(),
): { readonly expr: Expr } | { readonly error: ExpressionError } {
  try {
    return { expr: new Parser(tokenize(text), functions).parse() }
  } catch (cause) {
    if (!(cause instanceof ParseFailure)) throw cause

    const error: ExpressionError =
      cause.kind === "syntax"
        ? { kind: "syntax", column: cause.column }
        : { kind: cause.kind, name: cause.fnName ?? "" }

    return { error }
  }
}

/**
 * Names referenced by an expression, in encounter order, without resolving constants or built-in functions. `bound`
 * lists names that are function arguments at this position, and `userFunctions` lets a call contribute the free
 * variables of the function it names, so `y = f(x)` picks up the parameters used inside `f`.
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

    node.args.forEach((arg) => visit(arg, boundNames))

    if (FUNCTIONS.has(node.name) || visiting.has(node.name)) return
    const custom = userFunctions?.get(node.name)

    if (!custom) return
    visiting.add(node.name)
    visit(custom.expr, [custom.argument])
    visiting.delete(node.name)
  }

  visit(expr, bound)

  return [...found]
}

/** Guards recursive `f(x) = f(x)` definitions: evaluation past the limit yields NaN instead of overflowing. */
const MAX_CALL_DEPTH = 32

export function evaluate(
  expr: Expr,
  lookup: (name: string) => number,
  userFunctions?: ReadonlyMap<string, UserFunction>,
): number {
  return evaluateNode(expr, lookup, userFunctions, 0)
}

function evaluateNode(
  expr: Expr,
  lookup: (name: string) => number,
  userFunctions: ReadonlyMap<string, UserFunction> | undefined,
  depth: number,
): number {
  if (expr.type === "number") return expr.value

  if (expr.type === "variable") return lookup(expr.name)

  if (expr.type === "unary") return -evaluateNode(expr.operand, lookup, userFunctions, depth)

  if (expr.type === "binary") {
    const left = evaluateNode(expr.left, lookup, userFunctions, depth)
    const right = evaluateNode(expr.right, lookup, userFunctions, depth)

    if (expr.op === "+") return left + right

    if (expr.op === "-") return left - right

    if (expr.op === "*") return left * right

    if (expr.op === "/") return left / right

    if (expr.op === "^") return left ** right

    return left % right
  }

  const fn = FUNCTIONS.get(expr.name)

  if (fn) return fn.apply(expr.args.map((arg) => evaluateNode(arg, lookup, userFunctions, depth)))

  const custom = userFunctions?.get(expr.name)
  const first = expr.args[0]

  if (!custom || !first || expr.args.length !== 1 || depth >= MAX_CALL_DEPTH) return Number.NaN
  const value = evaluateNode(first, lookup, userFunctions, depth)

  return evaluateNode(
    custom.expr,
    (name) => (name === custom.argument ? value : lookup(name)),
    userFunctions,
    depth + 1,
  )
}

function evaluateFunction(
  expr: Expr,
  argument: string,
  x: number,
  environment: ReadonlyMap<string, number>,
  userFunctions?: ReadonlyMap<string, UserFunction>,
): number {
  return evaluate(expr, (name) => (name === argument ? x : (environment.get(name) ?? Number.NaN)), userFunctions)
}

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

function defaultRange(value: number): Range {
  const magnitude = Number.isFinite(value) ? Math.abs(value) : 1
  const span = Math.max(10, Math.ceil((magnitude * 2) / 10) * 10)

  return { min: -span, max: span, step: niceStep((span * 2) / 200) }
}

const RANGE = /^(.*?)\s*\[\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*,\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*(?:,\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*)?\]\s*$/

function extractRange(source: string):
  | { readonly kind: "none" }
  | { readonly kind: "invalid" }
  | { readonly kind: "range"; readonly source: string; readonly range: Range } {
  if (!source.includes("[") && !source.includes("]")) return { kind: "none" }
  const match = RANGE.exec(source)

  if (!match) return { kind: "invalid" }
  const min = Number(match[2])
  const max = Number(match[3])
  const step = match[4] === undefined ? niceStep((max - min) / 200) : Number(match[4])

  if (!Number.isFinite(min) || !Number.isFinite(max) || !Number.isFinite(step) || min >= max || step <= 0)
    return { kind: "invalid" }

  return { kind: "range", source: (match[1] ?? "").trim(), range: { min, max, step } }
}

const NAME = /^[\p{L}_][\p{L}0-9_]*$/u

const CALL = /^([\p{L}_][\p{L}0-9_]*)\s*\(\s*([\p{L}_][\p{L}0-9_]*)\s*\)$/u

const reserved = (name: string) => CONSTANTS.has(name) || FUNCTIONS.has(name) || name === "x" || name === "y"

// A function argument may be named x or y, but shadowing a constant or built-in would change how its body parses.
const reservedArgument = (name: string) => CONSTANTS.has(name) || FUNCTIONS.has(name)

function stripComment(line: string): string {
  const slash = line.indexOf("//")
  const hash = line.indexOf("#")

  if (slash === -1 && hash === -1) return line
  const cut = slash === -1 ? hash : hash === -1 ? slash : Math.min(slash, hash)

  return line.slice(0, cut)
}

type PendingFunction = {
  readonly kind: "function"
  /** Set for a named definition such as `f(x) = ...`; undefined for `y = ...` and a bare expression. */
  readonly name?: string
  readonly label: string
  readonly argument: string
  readonly expr: Expr
  readonly line: number
}

type PendingVertical = {
  readonly kind: "vertical"
  readonly label: string
  readonly expr: Expr
  readonly line: number
}

type PendingParameter = {
  readonly kind: "parameter"
  readonly name: string
  readonly expr: Expr
  readonly line: number
  readonly range: Range | undefined
}

type Statement = PendingFunction | PendingVertical | PendingParameter

export function parsePlot(source: string): Plot | undefined {
  const content = source
    .split("\n")
    .map((raw, index) => ({ line: index + 1, text: stripComment(raw).trim() }))
    .filter((entry) => entry.text.length > 0)

  if (content.length === 0) return undefined

  // Named definitions are collected first so a call may precede the line that defines the function.
  const knownFunctions = new Set<string>()

  for (const entry of content) {
    const equals = entry.text.indexOf("=")

    if (equals === -1) continue
    const call = CALL.exec(entry.text.slice(0, equals).trim())

    if (!call) continue
    const name = call[1] ?? ""
    const argument = call[2] ?? ""

    if (reserved(name) || reservedArgument(argument)) continue
    knownFunctions.add(name)
  }

  const statements: Statement[] = []
  const definitions = new Map<string, ParamDefinition>()
  const errors: PlotError[] = []

  const parse = (text: string, line: number): Expr | undefined => {
    const result = parseExpression(text, knownFunctions)

    if ("error" in result) {
      errors.push({ line, ...result.error })

      return
    }

    return result.expr
  }

  content.forEach(({ line, text }) => {
    const equals = text.indexOf("=")

    if (equals === -1) {
      const expr = parse(text, line)

      if (expr) statements.push({ kind: "function", label: `y = ${text}`, argument: "x", expr, line })

      return
    }

    const lhs = text.slice(0, equals).trim()
    const rhs = text.slice(equals + 1).trim()

    if (lhs.length === 0 || rhs.length === 0) {
      errors.push({ line, kind: "assignment" })

      return
    }

    if (lhs === "y") {
      const expr = parse(rhs, line)

      if (expr) statements.push({ kind: "function", label: text, argument: "x", expr, line })

      return
    }

    if (lhs === "x") {
      const expr = parse(rhs, line)

      if (!expr) return

      if (freeVariables(expr).includes("x")) {
        errors.push({ line, kind: "reserved", name: "x" })

        return
      }

      statements.push({ kind: "vertical", label: text, expr, line })

      return
    }

    const call = CALL.exec(lhs)

    if (call) {
      const name = call[1] ?? ""
      const argument = call[2] ?? ""

      if (reserved(name)) {
        errors.push({ line, kind: "reserved", name })

        return
      }

      if (reservedArgument(argument)) {
        errors.push({ line, kind: "reserved", name: argument })

        return
      }

      const expr = parse(rhs, line)

      if (expr) statements.push({ kind: "function", name, label: text, argument, expr, line })

      return
    }

    if (NAME.test(lhs)) {
      if (reserved(lhs)) {
        errors.push({ line, kind: "reserved", name: lhs })

        return
      }

      const extracted = extractRange(rhs)

      if (extracted.kind === "invalid") {
        errors.push({ line, kind: "range" })

        return
      }

      const expr = parse(extracted.kind === "range" ? extracted.source : rhs, line)

      if (!expr) return
      statements.push({
        kind: "parameter",
        name: lhs,
        expr,
        line,
        range: extracted.kind === "range" ? extracted.range : undefined,
      })

      return
    }

    errors.push({ line, kind: "assignment" })
  })

  const userFunctions = new Map<string, UserFunction>()
  const namedFunctionLines = new Map<string, number>()

  for (const statement of statements) {
    if (statement.kind !== "function" || !statement.name) continue
    userFunctions.set(statement.name, { argument: statement.argument, expr: statement.expr })
    namedFunctionLines.set(statement.name, statement.line)
  }

  for (const statement of statements) {
    if (statement.kind !== "parameter") continue
    definitions.set(statement.name, {
      ast: statement.expr,
      line: statement.line,
      variables: freeVariables(statement.expr, [], userFunctions),
    })
  }

  const declared = new Set(definitions.keys())
  const adjustable = new Map<string, PlotParam>()
  const order: PlotParam[] = []

  const addParameter = (param: PlotParam) => {
    if (adjustable.has(param.name)) return
    adjustable.set(param.name, param)
    order.push(param)
  }

  const addAuto = (names: readonly string[]) => {
    names.forEach((name) => {
      // x is the graph's independent variable and y names the curve; neither can become a slider.
      if (name === "x" || name === "y" || declared.has(name) || adjustable.has(name)) return
      addParameter({ name, value: 1, ...defaultRange(1) })
    })
  }

  for (const statement of statements) {
    if (statement.kind === "function") {
      if (statement.name && namedFunctionLines.get(statement.name) !== statement.line) continue
      addAuto(freeVariables(statement.expr, [statement.argument], userFunctions))

      continue
    }

    if (statement.kind === "vertical") {
      addAuto(freeVariables(statement.expr, [], userFunctions))

      continue
    }

    const definition = definitions.get(statement.name)

    // The last definition of a name wins; earlier duplicates neither add a slider nor define a value.
    if (definition?.line !== statement.line) continue
    addAuto(definition.variables)

    if (definition.variables.length > 0) continue
    const value = evaluate(statement.expr, () => Number.NaN, userFunctions)

    if (!Number.isFinite(value)) {
      errors.push({ line: statement.line, kind: "value" })

      continue
    }

    const range = statement.range ?? defaultRange(value)
    const initial = Math.min(range.max, Math.max(range.min, value))

    addParameter({ name: statement.name, value: initial, ...range })
  }

  const visiting = new Set<string>()
  const settled = new Set<string>()

  const reportCycles = (name: string): void => {
    if (settled.has(name)) return

    if (visiting.has(name)) {
      const definition = definitions.get(name)

      errors.push({ line: definition?.line ?? 0, kind: "cycle", name })

      return
    }

    const definition = definitions.get(name)

    if (!definition) return
    visiting.add(name)
    definition.variables.forEach(reportCycles)
    visiting.delete(name)
    settled.add(name)
  }

  definitions.forEach((_definition, name) => reportCycles(name))

  const functions: PlotFunction[] = []
  const verticals: PlotVertical[] = []
  let color = 0

  for (const statement of statements) {
    if (statement.kind === "function") {
      if (statement.name && namedFunctionLines.get(statement.name) !== statement.line) continue
      functions.push({
        label: statement.label,
        argument: statement.argument,
        expr: statement.expr,
        color: color++,
      })
    } else if (statement.kind === "vertical")
      verticals.push({ label: statement.label, expr: statement.expr, color: color++ })
  }

  errors.sort((a, b) => a.line - b.line)

  return { functions, verticals, parameters: order, definitions, userFunctions, errors }
}

/**
 * Resolve every parameter, adjustable or derived. Slider values win over a definition's initial value; derived
 * definitions are evaluated on demand, and a cyclic definition yields NaN instead of looping.
 */
export function resolveParameters(plot: Plot, values: ReadonlyMap<string, number>): ReadonlyMap<string, number> {
  const resolved = new Map<string, number>()

  for (const param of plot.parameters) resolved.set(param.name, values.get(param.name) ?? param.value)

  const visiting = new Set<string>()

  const resolve = (name: string): number => {
    if (resolved.has(name)) return resolved.get(name)!

    if (visiting.has(name)) return Number.NaN
    const definition = plot.definitions.get(name)

    if (!definition) return Number.NaN
    visiting.add(name)
    const value = evaluate(definition.ast, (reference) => resolve(reference), plot.userFunctions)

    visiting.delete(name)
    resolved.set(name, value)

    return value
  }

  for (const name of plot.definitions.keys()) {
    if (!resolved.has(name)) resolve(name)
  }

  return resolved
}

/**
 * Sample one function over the viewport into an SVG path. Non-finite values and jumps that cross the whole visible
 * height from beyond the opposite edge (asymptotes such as `tan(x)` and `1/x`) start a new subpath instead of a
 * stray near-vertical chord.
 */
export function sampleCurve(
  expr: Expr,
  argument: string,
  environment: ReadonlyMap<string, number>,
  userFunctions: ReadonlyMap<string, UserFunction> | undefined,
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
    const y = evaluateFunction(expr, argument, x, environment, userFunctions)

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
