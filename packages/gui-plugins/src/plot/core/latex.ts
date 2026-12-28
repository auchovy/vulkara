// PMT ISSUE [261225]: LaTeX is the plot language: this lexer/parser turns TeX math into the shared AST, and the
// serializer writes an AST back as LaTeX so dragging a constant point can update its source.
import {
  CONSTANTS,
  FUNCTION_COMMANDS,
  FUNCTIONS,
  GREEK_COMMANDS,
  POINT_FUNCTIONS,
  type Expr,
  type ExpressionError,
  type FunctionSpec,
} from "./expr"

type Token =
  | { readonly type: "number"; readonly value: number; readonly start: number }
  | { readonly type: "name"; readonly value: string; readonly start: number }
  | { readonly type: "command"; readonly value: string; readonly start: number }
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

// PMT ISSUE [261225]: `_` is a subscript operator, never the start of a name; only a name plus its subscript folds
// into one identifier (`x_1`, `x_{1}`, `\alpha_1`).
const NAME_START = /^[\p{L}]$/u

const NAME_PART = /^[\p{L}0-9]$/u

const NUMBER = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/

const OPERATORS = new Set(["+", "-", "*", "/", "^", "_", "%", "(", ")", "{", "}", "[", "]", ",", "|"])

// PMT ISSUE [261225]: layout commands carry no arithmetic meaning, so the lexer drops them; `\left(` then reads as `(`.
const SKIP_COMMANDS = new Set([
  "left",
  "right",
  "big",
  "Big",
  "bigg",
  "Bigg",
  "bigl",
  "bigr",
  "Bigl",
  "Bigr",
  "biggl",
  "biggr",
  "displaystyle",
  "textstyle",
  "limits",
  "nolimits",
  "quad",
  "qquad",
  ",",
  ";",
  ":",
  "!",
  " ",
  "\\",
])

const OPERATOR_COMMANDS = new Map<string, string>([
  ["cdot", "*"],
  ["times", "*"],
  ["ast", "*"],
  ["div", "/"],
  ["bmod", "%"],
  ["pmod", "%"],
  ["lvert", "|"],
  ["rvert", "|"],
  ["vert", "|"],
])

const WRAPPER_COMMANDS = new Set(["mathrm", "mathbf", "mathit", "mathsf", "mathnormal"])

// PMT ISSUE [261225]: `x_{1}` and `x_1` name the same variable; one helper folds either form into the suffix.
function readSubscript(text: string, index: number): { readonly suffix: string; readonly end: number } | undefined {
  if (text[index] !== "_") return undefined
  const next = text[index + 1] ?? ""

  if (next === "{") {
    let cursor = index + 2
    let suffix = ""

    while (cursor < text.length && text[cursor] !== "}") {
      const part = text[cursor] ?? ""

      if (!NAME_PART.test(part)) return undefined
      suffix += part
      cursor++
    }

    if (!suffix || text[cursor] !== "}") return undefined

    return { suffix, end: cursor + 1 }
  }

  if (NAME_PART.test(next)) return { suffix: next, end: index + 2 }

  return undefined
}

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

    if (char === "\\") {
      const start = index

      index++

      if (index >= text.length) throw new ParseFailure("syntax", start + 1)
      const first = text[index] ?? ""
      let value: string

      if (/[A-Za-z]/.test(first)) {
        const wordStart = index

        while (index < text.length && /[A-Za-z]/.test(text[index] ?? "")) index++
        value = text.slice(wordStart, index)
      } else {
        value = first
        index++
      }

      if (SKIP_COMMANDS.has(value)) {
        if ((value === "left" || value === "right") && text[index] === ".") index++

        continue
      }

      const operator = OPERATOR_COMMANDS.get(value)

      if (operator) {
        tokens.push({ type: "op", value: operator, start })

        continue
      }

      // PMT ISSUE [261225]: `\alpha_1` is one variable name, while `\log_2` keeps `_` as the base operator.
      if (GREEK_COMMANDS.has(value)) {
        const subscript = readSubscript(text, index)

        if (subscript) {
          value += `_${subscript.suffix}`
          index = subscript.end
        }
      }

      tokens.push({ type: "command", value, start })

      continue
    }

    if (NAME_START.test(char)) {
      const start = index

      index++

      while (index < text.length && NAME_PART.test(text[index] ?? "")) index++
      let name = text.slice(start, index)
      const subscript = readSubscript(text, index)

      if (subscript) {
        name += `_${subscript.suffix}`
        index = subscript.end
      }

      tokens.push({ type: "name", value: name, start })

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

// PMT ISSUE [261225]: 3D plots declare multi-argument functions, so the parser carries each user function's arity
// instead of assuming every custom call takes one argument; a caller that still passes a Set keeps arity one.
const customFunction = (arity: number): FunctionSpec => ({ min: arity, max: arity, apply: () => Number.NaN })

class Parser {
  private index = 0

  constructor(
    private readonly tokens: readonly Token[],
    private readonly functions: ReadonlyMap<string, number>,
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

  private expectOp(value: string): void {
    if (!this.matchOp(value)) this.fail("syntax", this.peek().start)
  }

  private matchCommand(value: string): boolean {
    const token = this.peek()

    if (token.type !== "command" || token.value !== value) return false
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

      // Implicit multiplication: `2x`, `2\pi`, `2(x + 1)`, `(x + 1)(x - 1)`, `x \sin(x)`. Closing delimiters are
      // not multiplicative: `\lfloor x \rfloor` ends its expression at `\rfloor`.
      const closesGroup = token.type === "command" && (token.value === "rfloor" || token.value === "rceil")

      // PMT ISSUE [261225]: a closing floor/ceil delimiter ends the implicit product instead of multiplying again.
      // PMT ISSUE [261228]: `{` is never implicit multiplication; a brace group only multiplies after a value when
      // the plot3d restriction splitter has already removed trailing `{...}` restrictions.
      if (
        !closesGroup &&
        (token.type === "number" ||
          token.type === "name" ||
          token.type === "command" ||
          (token.type === "op" && token.value === "("))
      ) {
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

    if (this.matchOp("^")) return { type: "binary", op: "^", left: base, right: this.parseSuperscript() }

    return base
  }

  private parseSuperscript(): Expr {
    if (this.matchOp("{")) {
      const expr = this.parseSum()

      this.expectOp("}")

      return expr
    }

    return this.parseUnary()
  }

  private parseGroup(): Expr {
    if (this.matchOp("{")) {
      const expr = this.parseSum()

      this.expectOp("}")

      return expr
    }

    return this.parseUnary()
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

      const following = this.peek()
      const parenthesized = following.type === "op" && following.value === "("

      if (FUNCTIONS.has(token.value)) return this.parseCall(token.value, token.start, true)

      if (POINT_FUNCTIONS.has(token.value) || this.functions.has(token.value)) {
        if (parenthesized) return this.parseCall(token.value, token.start, false)

        return { type: "variable", name: token.value }
      }

      // A single-letter or subscripted name before a parenthesis is implicit multiplication (`a(x + 1)`,
      // `x_1(x - 1)`); a multi-letter name such as `foo(x)` is an unknown function.
      if (parenthesized && !/^[\p{L}]$/u.test(token.value) && !/_/u.test(token.value))
        this.fail("function", token.start, token.value)

      return { type: "variable", name: token.value }
    }

    if (token.type === "command") {
      this.advance()

      return this.parseCommand(token.value, token.start)
    }

    if (token.type === "op" && token.value === "(") {
      this.advance()
      const first = this.parseSum()

      if (this.matchOp(",")) {
        const coords: Expr[] = [first]

        do {
          coords.push(this.parseSum())
        } while (this.matchOp(","))

        this.expectOp(")")

        return { type: "point", coords }
      }

      this.expectOp(")")

      return first
    }

    if (token.type === "op" && token.value === "{") {
      this.advance()
      const expr = this.parseSum()

      this.expectOp("}")

      return expr
    }

    if (token.type === "op" && token.value === "|") {
      this.advance()
      const expr = this.parseSum()

      this.expectOp("|")

      return { type: "call", name: "abs", args: [expr] }
    }

    this.fail("syntax", token.start)
  }

  private parseCommand(command: string, start: number): Expr {
    if (command === "frac" || command === "dfrac" || command === "tfrac") {
      const numerator = this.parseGroup()
      const denominator = this.parseGroup()

      return { type: "binary", op: "/", left: numerator, right: denominator }
    }

    if (command === "sqrt") {
      let degree: Expr | undefined

      if (this.matchOp("[")) {
        degree = this.parseSum()
        this.expectOp("]")
      }

      const radicand = this.parseGroup()

      if (!degree) return { type: "call", name: "sqrt", args: [radicand] }

      // PMT ISSUE [261225]: `\sqrt[n]{x}` is the n-th root of x, not sqrt(x) raised to 1/n; a cube root keeps its
      // real-valued sign for negative inputs via `cbrt`.
      if (degree.type === "number" && degree.value === 3) return { type: "call", name: "cbrt", args: [radicand] }

      return {
        type: "binary",
        op: "^",
        left: radicand,
        right: { type: "binary", op: "/", left: { type: "number", value: 1 }, right: degree },
      }
    }

    if (command === "operatorname") {
      this.expectOp("{")
      const nameToken = this.peek()

      if (nameToken.type !== "name") this.fail("syntax", nameToken.start)
      this.advance()
      this.expectOp("}")

      if (
        !FUNCTIONS.has(nameToken.value) &&
        !POINT_FUNCTIONS.has(nameToken.value) &&
        !this.functions.has(nameToken.value)
      )
        this.fail("function", start, nameToken.value)

      return this.parseCall(nameToken.value, start, false)
    }

    if (command === "lfloor" || command === "lceil") {
      const expr = this.parseSum()
      const closing = command === "lfloor" ? "rfloor" : "rceil"

      if (!this.matchCommand(closing)) this.fail("syntax", this.peek().start)

      return { type: "call", name: command === "lfloor" ? "floor" : "ceil", args: [expr] }
    }

    if (WRAPPER_COMMANDS.has(command)) return this.parseGroup()

    // PMT ISSUE [261225]: `\alpha_1` keeps its subscript as part of the variable name.
    if (GREEK_COMMANDS.has(command.split("_")[0] ?? command)) return { type: "variable", name: command }

    if (command === "pi") return { type: "number", value: Math.PI }

    if (command === "tau") return { type: "number", value: Math.PI * 2 }

    if (command === "infty") return { type: "number", value: Number.POSITIVE_INFINITY }

    const functionName = FUNCTION_COMMANDS.get(command)

    if (functionName) return this.parseFunctionCommand(functionName, start)

    return this.fail("syntax", start)
  }

  private parseFunctionCommand(name: string, start: number): Expr {
    let exponent: Expr | undefined
    let base: Expr | undefined

    if (this.matchOp("^")) exponent = this.parseSuperscript()

    if (this.matchOp("_")) base = this.parseGroup()

    if (this.matchOp("^")) exponent = this.parseSuperscript()

    const call = this.parseCall(name, start, true)
    let result = call

    // `\log_{b}(x)` is the existing two-argument `log(x, b)`; keep one argument for the default base.
    if (base && result.type === "call" && result.name === "log" && result.args.length === 1)
      result = { type: "call", name: "log", args: [result.args[0]!, base] }

    if (exponent) result = { type: "binary", op: "^", left: result, right: exponent }

    return result
  }

  private parseCall(name: string, start: number, bareAllowed: boolean): Expr {
    const custom = this.functions.get(name)
    const spec = FUNCTIONS.get(name) ?? POINT_FUNCTIONS.get(name) ?? (custom === undefined ? undefined : customFunction(custom))

    if (!spec) this.fail("function", start, name)

    const args: Expr[] = []

    if (this.matchOp("(")) {
      if (!this.matchOp(")")) {
        do {
          args.push(this.parseSum())
        } while (this.matchOp(","))

        this.expectOp(")")
      }
    } else if (bareAllowed) {
      // A bare call takes the next power, so `\sin x^2` means `\sin(x^2)` while `\sin x + 1` stays `\sin(x) + 1`.
      args.push(this.parseUnary())
    } else {
      this.fail("syntax", start)
    }

    if (args.length < spec.min || args.length > spec.max) this.fail("arity", start, name)

    return { type: "call", name, args }
  }
}

// PMT ISSUE [261225]: a plain Set of known functions keeps the old single-argument contract; a Map supplies the
// declared arity of each multi-argument user function. `instanceof` cannot narrow a ReadonlyMap union, so this
// predicate says which representation the caller passed.
const isArityMap = (value: ReadonlySet<string> | ReadonlyMap<string, number>): value is ReadonlyMap<string, number> =>
  value instanceof Map

export function parseExpression(
  text: string,
  functions: ReadonlySet<string> | ReadonlyMap<string, number> = new Set(),
): { readonly expr: Expr } | { readonly error: ExpressionError } {
  try {
    const arities = isArityMap(functions)
      ? functions
      : new Map(Array.from(functions, (name) => [name, 1] as const))

    return { expr: new Parser(tokenize(text), arities).parse() }
  } catch (cause) {
    if (!(cause instanceof ParseFailure)) throw cause

    const error: ExpressionError =
      cause.kind === "syntax"
        ? { kind: "syntax", column: cause.column }
        : { kind: cause.kind, name: cause.fnName ?? "" }

    return { error }
  }
}

const COMMAND_BY_NAME = new Map([...FUNCTION_COMMANDS].map(([command, name]) => [name, command]))

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return value > 0 ? "\\infty" : "-\\infty"
  const text = String(Number(value.toPrecision(12)))

  if (!/[eE]/.test(text)) return text
  const [mantissa, exponent] = text.split(/[eE]/)

  return `${mantissa} \\times 10^{${Number(exponent)}}`
}

export function latexName(name: string): string {
  // PMT ISSUE [261225]: a Greek variable keeps its command form, including any subscript (`\alpha_1`).
  const match = /^([A-Za-z]+)(_.*)?$/.exec(name)

  if (match && GREEK_COMMANDS.has(match[1] ?? "")) return `\\${match[1]}${match[2] ?? ""}`

  return name
}

function precedence(expr: Expr): number {
  if (expr.type === "binary") {
    if (expr.op === "+" || expr.op === "-") return 1

    if (expr.op === "*" || expr.op === "%") return 2

    if (expr.op === "/") return 5

    return 3
  }

  if (expr.type === "unary") return 2

  return 5
}

function wrap(expr: Expr, minPrecedence: number): string {
  const rendered = serializeExpr(expr)

  return precedence(expr) < minPrecedence ? `(${rendered})` : rendered
}

export function serializeExpr(expr: Expr): string {
  if (expr.type === "number") return formatNumber(expr.value)

  if (expr.type === "variable") return latexName(expr.name)

  if (expr.type === "unary") return `-${wrap(expr.operand, 3)}`

  if (expr.type === "binary") {
    if (expr.op === "/") return `\\dfrac{${serializeExpr(expr.left)}}{${serializeExpr(expr.right)}}`

    if (expr.op === "^") return `${wrap(expr.left, 4)}^{${serializeExpr(expr.right)}}`

    if (expr.op === "*") return `${wrap(expr.left, 2)} \\cdot ${wrap(expr.right, 2)}`

    if (expr.op === "%") return `${wrap(expr.left, 2)} \\bmod ${wrap(expr.right, 3)}`

    const op = expr.op

    return `${wrap(expr.left, 1)} ${op} ${wrap(expr.right, 2)}`
  }

  if (expr.type === "point") return `\\left(${expr.coords.map((coord) => serializeExpr(coord)).join(", ")}\\right)`

  const first = expr.args[0] ? serializeExpr(expr.args[0]) : ""
  const joined = expr.args.map((arg) => serializeExpr(arg)).join(", ")

  if (expr.name === "sqrt") return `\\sqrt{${first}}`

  if (expr.name === "cbrt") return `\\sqrt[3]{${first}}`

  if (expr.name === "abs") return `\\left|${first}\\right|`

  // PMT ISSUE [261225]: floor and ceil round-trip through LaTeX's own delimiters instead of operatorname.
  if (expr.name === "floor") return `\\left\\lfloor ${first} \\right\\rfloor`

  if (expr.name === "ceil") return `\\left\\lceil ${first} \\right\\rceil`

  if (expr.name === "log" && expr.args.length === 2) return `\\log_{${serializeExpr(expr.args[1]!)}}(${first})`

  if (expr.name === "log") return `\\log(${first})`

  const command = COMMAND_BY_NAME.get(expr.name)

  if (command) return `\\${command}(${joined})`

  return `\\operatorname{${expr.name}}(${joined})`
}
