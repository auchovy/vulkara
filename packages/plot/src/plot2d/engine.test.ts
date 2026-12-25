// PMT ISSUE [261225]: cover the LaTeX expression parser, the 2D plot compiler, point dragging and sampling.
import { describe, expect, test } from "bun:test"
import {
  axisTicks,
  createEnvironment,
  dragPoint,
  evaluate,
  formatTick,
  formatValue,
  freeVariables,
  parseExpression,
  parsePlot,
  pointValue,
  resolveParameters,
  sampleCurve,
  serializeExpr,
  type Expr,
} from "./engine"

function expression(text: string, functions: ReadonlySet<string> = new Set()): Expr {
  const result = parseExpression(text, functions)

  if ("error" in result) throw new Error(`failed to parse ${text}: ${JSON.stringify(result.error)}`)

  return result.expr
}

function at(text: string, values: Readonly<Record<string, number>> = {}): number {
  return evaluate(expression(text), (name) => values[name] ?? Number.NaN)
}

function curveEvaluator(source: string, values: ReadonlyMap<string, number> = new Map()) {
  const plot = parsePlot(source)
  const curve = plot.curves[0]

  if (!curve) throw new Error(`expected a curve in ${source}`)

  const environment = createEnvironment(plot, values)

  return (x: number) => environment.evaluateAt(curve.expr, curve.argument, x)
}

describe("LaTeX expressions", () => {
  test("evaluates arithmetic with the usual precedence and right-associative powers", () => {
    expect(at("1 + 2 \\cdot 3")).toBe(7)
    expect(at("(1 + 2) * 3")).toBe(9)
    expect(at("2^3^2")).toBe(512)
    expect(at("-x^2", { x: 3 })).toBe(-9)
    expect(at("2^{-x}", { x: 1 })).toBe(0.5)
    expect(at("7 \\bmod 4")).toBe(3)
    expect(at("1\\times 10^{3} + 0.5\\times 10^{1}")).toBe(1005)
    expect(at("8 \\div 2")).toBe(4)
  })

  test("reads LaTeX fractions, roots, groups and delimiters", () => {
    expect(at("\\frac{1}{2}")).toBe(0.5)
    expect(at("\\dfrac{x}{2}", { x: 5 })).toBe(2.5)
    expect(at("\\sqrt{9}")).toBe(3)
    expect(at("\\sqrt[3]{8}")).toBe(2)
    expect(at("\\left(x + 1\\right)^2", { x: 2 })).toBe(9)
    expect(at("\\left|-3\\right|")).toBe(3)
    expect(at("|x - 5|", { x: 2 })).toBe(3)
    expect(at("\\lfloor 1.9 \\rfloor")).toBe(1)
    expect(at("\\left\\lceil -1.2 \\right\\rceil")).toBe(-1)
    expect(at("\\operatorname{floor}(2.7)")).toBe(2)
    expect(at("\\operatorname{round}(2.5)")).toBe(3)
    expect(at("\\operatorname{cbrt}(27)")).toBe(3)
  })

  test("reads function commands, powers, bases and bare arguments", () => {
    expect(at("\\sin^2 x", { x: Math.PI / 2 })).toBeCloseTo(1, 10)
    expect(at("\\sin x^2", { x: Math.sqrt(Math.PI / 2) })).toBeCloseTo(1, 10)
    expect(at("\\sin x + 1", { x: 0 })).toBe(1)
    expect(at("\\log_{2}(8)")).toBe(3)
    expect(at("\\log(100)")).toBe(2)
    expect(at("\\ln(e)")).toBe(1)
    expect(at("\\operatorname{atan2}(1, 1)")).toBeCloseTo(Math.PI / 4, 10)
  })

  test("reads implicit multiplication, constants and greek variables", () => {
    expect(at("2x^2", { x: 3 })).toBe(18)
    expect(at("2(3 + 4)")).toBe(14)
    expect(at("(x + 1)(x - 1)", { x: 3 })).toBe(8)
    expect(at("x \\sin(x)", { x: Math.PI / 2 })).toBe(Math.PI / 2)
    expect(at("2\\pi")).toBe(2 * Math.PI)
    expect(at("\\tau")).toBe(2 * Math.PI)
    expect(at("a(x + 1)", { a: 2, x: 1 })).toBe(4)
    expect(at("\\alpha + \\beta", { alpha: 2, beta: 3 })).toBe(5)
    expect(at("x_1 + x_{1}", { x_1: 4 })).toBe(8)
    expect(at("\\alpha_1 + \\alpha_{2}", { alpha_1: 1, alpha_2: 2 })).toBe(3)
  })

  test("reports syntax, unknown functions and bad arity", () => {
    expect(parseExpression("x +")).toEqual({ error: { kind: "syntax", column: 4 } })
    expect(parseExpression("\\operatorname{foo}(x)")).toEqual({
      error: { kind: "function", name: "foo" },
    })
    expect(parseExpression("foo(x)")).toEqual({ error: { kind: "function", name: "foo" } })
    expect(parseExpression("\\sin(x, 1)")).toEqual({ error: { kind: "arity", name: "sin" } })
  })

  test("serializes back to parseable LaTeX", () => {
    const roundtrip = (text: string) => serializeExpr(expression(text))

    expect(roundtrip("1/x")).toBe("\\dfrac{1}{x}")
    expect(roundtrip("sqrt(x)")).toBe("\\sqrt{x}")
    expect(roundtrip("cbrt(x)")).toBe("\\sqrt[3]{x}")
    expect(roundtrip("abs(x - 1)")).toBe("\\left|x - 1\\right|")
    expect(roundtrip("log(x, 2)")).toBe("\\log_{2}(x)")
    expect(roundtrip("floor(x)")).toBe("\\left\\lfloor x \\right\\rfloor")
    expect(roundtrip("ceil(x)")).toBe("\\left\\lceil x \\right\\rceil")
    expect(roundtrip("x^2")).toBe("x^{2}")
    expect(roundtrip("2 x")).toBe("2 \\cdot x")
    expect(roundtrip("alpha_1")).toBe("\\alpha_1")

    const serialized = roundtrip("\\frac{a \\sin(x)}{\\sqrt[3]{b}}")

    expect(at(serialized, { a: 2, b: 8, x: Math.PI / 2 })).toBeCloseTo(1, 10)
  })
})

describe("plot source", () => {
  test("treats an empty or comment-only source as an empty plot", () => {
    const empty = parsePlot("% only a comment\n  ")

    expect(empty.curves).toEqual([])
    expect(empty.verticals).toEqual([])
    expect(empty.points).toEqual([])
    expect(empty.parameters).toEqual([])
    expect(empty.errors).toEqual([])
  })

  test("binds `x = 1` as both a vertical line and a variable referenced by points", () => {
    const plot = parsePlot("x = 1; p = (x, 1)")

    expect(plot.errors).toEqual([])
    expect(plot.verticals.map((line) => line.label)).toEqual(["x = 1"])
    expect(plot.points.map((point) => point.label)).toEqual(["p = (x, 1)"])
    expect(plot.parameters.map((param) => param.name)).toEqual(["x"])
    expect(plot.parameters[0]?.value).toBe(1)

    const environment = createEnvironment(plot, new Map([["x", 4]]))

    expect(environment.number("x")).toBe(4)
    expect(environment.value(plot.verticals[0]!.expr)).toBe(4)
    expect(environment.point("p")).toEqual(pointValue([4, 1]))
    expect(resolveParameters(plot, new Map([["x", 4]])).get("x")).toBe(4)
  })

  test("draws explicit, bare and vertical lines and extracts parameters", () => {
    const plot = parsePlot(
      [
        "y = a \\sin(b x)",
        "a = 2 [0, 5, 0.5]",
        "b = 1",
        "x = c",
        "c = 3",
        "x^2 + 1 % trailing comment",
      ].join("\n"),
    )

    expect(plot.errors).toEqual([])
    expect(plot.curves.map((curve) => curve.label)).toEqual(["y = a \\sin(b x)", "x^2 + 1"])
    expect(plot.verticals.map((line) => line.label)).toEqual(["x = c"])
    expect(plot.parameters.map((param) => param.name)).toEqual(["a", "b", "c"])
    expect(plot.parameters[0]).toMatchObject({ name: "a", value: 2, min: 0, max: 5, step: 0.5 })
    expect(plot.parameters[1]).toMatchObject({ name: "b", value: 1, min: -10, max: 10, step: 0.1 })
    expect(freeVariables(plot.curves[0]?.expr ?? expression("0"), ["x"], plot.userFunctions)).toEqual(["a", "b"])

    const resolved = resolveParameters(plot, new Map([["c", 3]]))

    expect(createEnvironment(plot, resolved).number("x")).toBe(3)
  })

  test("turns free variables into sliders without capturing the graph axes", () => {
    const plot = parsePlot("y = k x + d\ng(t) = t m")

    expect(plot.parameters.map((param) => param.name)).toEqual(["k", "d", "m"])
    expect(plot.parameters.every((param) => param.value === 1)).toBe(true)
  })

  test("defines named functions that later lines and other functions can call", () => {
    const plot = parsePlot(["f(x) = a x^2", "g(t) = f(t) + b", "y = g(x)"].join("\n"))

    expect(plot.errors).toEqual([])
    expect(plot.parameters.map((param) => param.name)).toEqual(["a", "b"])
    expect(plot.curves).toHaveLength(1)
    expect(plot.userFunctions.size).toBe(2)

    const curve = plot.curves[0]!

    expect(createEnvironment(plot, new Map([["a", 2], ["b", 3]])).evaluateAt(curve.expr, curve.argument, 4)).toBe(
      35,
    )
  })

  test("keeps only the last definition of a named function and of a parameter", () => {
    const plot = parsePlot(["f(x) = a x", "f(x) = b x", "a = 2", "a = 5"].join("\n"))

    expect(plot.curves).toEqual([])
    expect(plot.parameters.map((param) => param.name)).toEqual(["b", "a"])
    expect(plot.parameters.find((param) => param.name === "a")?.value).toBe(5)

    const fn = plot.userFunctions.get("f")

    expect(fn).toBeDefined()

    if (!fn) return

    const lookup = (name: string) => {
      if (name === "b") return 4

      if (name === "x") return 3

      return Number.NaN
    }

    expect(evaluate(fn.expr, lookup, plot.userFunctions)).toBe(12)
  })

  test("evaluates derived parameters and reports cycles", () => {
    const plot = parsePlot(["c = 2 a", "y = c x", "a = 1"].join("\n"))

    expect(plot.parameters.map((param) => param.name)).toEqual(["a"])
    expect(resolveParameters(plot, new Map([["a", 3]])).get("c")).toBe(6)

    const cyclic = parsePlot(["a = b", "b = a"].join("\n"))

    expect(cyclic.parameters).toEqual([])
    expect(cyclic.errors.some((error) => error.kind === "cycle")).toBe(true)
  })

  test("stops a recursive function with NaN instead of overflowing", () => {
    const plot = parsePlot("f(x) = f(x) + 1")
    const call = parseExpression("f(2)", new Set(["f"]))

    expect("expr" in call).toBe(true)

    if (!("expr" in call)) return
    expect(evaluate(call.expr, () => Number.NaN, plot.userFunctions)).toBeNaN()
  })

  test("reports per-line problems and keeps the valid lines", () => {
    const plot = parsePlot(
      [
        "y = x",
        "y = \\operatorname{foo}(x)",
        "e = 1",
        "a = 1 [5, 1]",
        "a2 = 1 / 0",
        "2 = 3",
        "f(sin) = 1",
        "x = x + 1",
      ].join("\n"),
    )

    expect(plot.curves.map((curve) => curve.label)).toEqual(["y = x"])
    expect(plot.verticals).toEqual([])
    expect(plot.errors.map((error) => [error.line, error.kind])).toEqual([
      [2, "function"],
      [3, "reserved"],
      [4, "range"],
      [5, "value"],
      [6, "assignment"],
      [7, "reserved"],
      [8, "cycle"],
    ])
    // PMT ISSUE [261225]: a failed constant and a cyclic variable leave no definitions behind.
    expect([...plot.definitions.keys()]).toEqual([])
  })

  test("rejects point misuse and undeclared x coordinates", () => {
    const plot = parsePlot(
      ["y = (1, 2)", "p = (1, 2, 3)", "q = (x, 1)", "y = \\sin((1, 2))"].join("\n"),
    )

    expect(plot.curves).toEqual([])
    expect(plot.points).toEqual([])
    expect(plot.errors.map((error) => [error.line, error.kind])).toEqual([
      [1, "point"],
      [2, "point"],
      [3, "reserved"],
      [4, "point"],
    ])
  })
})

describe("points and references", () => {
  test("resolves named points, point arithmetic and point functions", () => {
    const plot = parsePlot(
      [
        "a = 2",
        "p = (a, 1)",
        "q = p + (1, 2)",
        "r = midpoint(p, q)",
        "y = distance(p, q)",
      ].join("\n"),
    )

    expect(plot.errors).toEqual([])
    expect(plot.points.map((point) => point.name)).toEqual(["p", "q", "r"])

    const environment = createEnvironment(plot, new Map())

    expect(environment.point("p")).toEqual(pointValue([2, 1]))
    expect(environment.point("q")).toEqual(pointValue([3, 3]))
    expect(environment.point("r")).toEqual(pointValue([2.5, 2]))

    const curve = plot.curves[0]!

    expect(environment.evaluateAt(curve.expr, curve.argument, 0)).toBeCloseTo(Math.sqrt(5), 10)
  })

  test("drags a point driven directly by a variable", () => {
    const plot = parsePlot("x = 1; p = (x, 1)")
    const point = plot.points[0]!

    const result = dragPoint(plot, new Map([["x", 1]]), point, pointValue([2, 1]))

    expect(result?.expr).toBeUndefined()
    expect(result?.values.get("x")).toBe(2)

    const clamped = dragPoint(plot, new Map([["x", 1]]), point, pointValue([99, 1]))

    expect(clamped?.values.get("x")).toBe(10)
  })

  test("drags a point by inverting a variable inside its coordinate", () => {
    const plot = parsePlot("a = 1 [0, 5, 0.5]; p = (2a, 1)")
    const point = plot.points[0]!

    const result = dragPoint(plot, new Map([["a", 1]]), point, pointValue([4, 1]))

    expect(result?.expr).toBeUndefined()
    expect(result?.values.get("a") ?? Number.NaN).toBeCloseTo(2, 6)
  })

  test("drags a constant point by rewriting its coordinates", () => {
    const plot = parsePlot("p = (1, 1)")
    const point = plot.points[0]!

    // PMT ISSUE [261225]: a dragged coordinate is written back with at most two decimal places.
    const result = dragPoint(plot, new Map(), point, pointValue([2.3456, -3.7891]))

    expect(result).toBeDefined()
    expect(result?.values.size).toBe(0)
    expect(result?.expr).toBeDefined()
    expect(result?.expr && serializeExpr(result.expr)).toBe("\\left(2.35, -3.79\\right)")
  })

  test("ignores points whose expression is not a point literal", () => {
    const plot = parsePlot("q = (1, 1); p = q + (1, 0)")
    const point = plot.points.find((entry) => entry.name === "p")!

    expect(dragPoint(plot, new Map(), point, pointValue([3, 1]))).toBeUndefined()
  })
})

describe("sampling and axes", () => {
  test("samples a straight line across the viewport", () => {
    const path = sampleCurve(curveEvaluator("y = x"), { cx: 0, cy: 0, scale: 10 }, 100, 100)

    expect(path.startsWith("M0,100.0")).toBe(true)
    expect(path).toContain("L100,0.0")
  })

  test("breaks the curve at an asymptote instead of drawing a chord", () => {
    const path = sampleCurve(curveEvaluator("y = 1 / x"), { cx: 0, cy: 0, scale: 10 }, 100, 100)

    expect(path.match(/M/g)?.length).toBeGreaterThanOrEqual(2)
  })

  test("returns no path for a constant NaN function", () => {
    const path = sampleCurve(curveEvaluator("y = \\ln(-1)"), { cx: 0, cy: 0, scale: 10 }, 100, 100)

    expect(path).toBe("")
  })

  test("picks clean ticks and labels", () => {
    expect(axisTicks(-5, 5, 10)).toEqual([-5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5])
    expect(axisTicks(-0.3, 0.3, 6)).toContain(0.3)
    expect(formatTick(0.30000000000000004)).toBe("0.3")
    expect(formatTick(-0)).toBe("0")
    // PMT ISSUE [261225]: readouts show at most two decimal places.
    expect(formatValue(1.23456789)).toBe("1.23")
    expect(formatValue(2)).toBe("2")
    expect(formatValue(-0)).toBe("0")
  })
})
