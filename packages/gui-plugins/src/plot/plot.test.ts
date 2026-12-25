// PMT ISSUE [261225]: cover the plot expression parser, source compiler, sampler and axis helpers with unit tests.
import { describe, expect, test } from "bun:test"
import {
  axisTicks,
  evaluate,
  formatTick,
  freeVariables,
  parseExpression,
  parsePlot,
  resolveParameters,
  sampleCurve,
} from "./plot"
import type { Expr } from "./plot"

function expression(text: string): Expr {
  const result = parseExpression(text)

  if ("error" in result) throw new Error(`failed to parse ${text}: ${JSON.stringify(result.error)}`)

  return result.expr
}

function at(text: string, values: Readonly<Record<string, number>>): number {
  return evaluate(expression(text), (name) => values[name] ?? Number.NaN)
}

describe("expression parser", () => {
  test("evaluates arithmetic with the usual precedence and right-associative powers", () => {
    expect(at("1 + 2 * 3", {})).toBe(7)
    expect(at("(1 + 2) * 3", {})).toBe(9)
    expect(at("2 ^ 3 ^ 2", {})).toBe(512)
    expect(at("-x^2", { x: 3 })).toBe(-9)
    expect(at("2^-x", { x: 1 })).toBe(0.5)
    expect(at("7 % 4", {})).toBe(3)
    expect(at("1e3 + 0.5e1", {})).toBe(1005)
  })

  test("reads implicit multiplication", () => {
    expect(at("2x^2", { x: 3 })).toBe(18)
    expect(at("2(3 + 4)", {})).toBe(14)
    expect(at("(x + 1)(x - 1)", { x: 3 })).toBe(8)
    expect(at("x sin(x)", { x: Math.PI / 2 })).toBe(Math.PI / 2)
    expect(at("2pi", {})).toBe(2 * Math.PI)
    expect(at("a(x + 1)", { a: 2, x: 1 })).toBe(4)
    expect(at("x(x - 1)", { x: 3 })).toBe(6)
  })

  test("knows constants, built-ins and bare calls", () => {
    expect(at("e", {})).toBe(Math.E)
    expect(at("tau", {})).toBe(2 * Math.PI)
    expect(at("log(8, 2)", {})).toBe(3)
    expect(at("atan2(1, 1)", {})).toBe(Math.PI / 4)
    expect(at("abs(-3)", {})).toBe(3)
    expect(at("sin x^2", { x: Math.sqrt(Math.PI / 2) })).toBeCloseTo(1, 10)
    expect(at("sin x + 1", { x: 0 })).toBe(1)
  })

  test("reports syntax, unknown functions and bad arity", () => {
    expect(parseExpression("x +")).toEqual({ error: { kind: "syntax", column: 4 } })
    expect(parseExpression("foo(x)")).toEqual({ error: { kind: "function", name: "foo" } })
    expect(parseExpression("sin(x, 1)")).toEqual({ error: { kind: "arity", name: "sin" } })
  })
})

describe("plot source", () => {
  test("treats an empty or comment-only source as no plot", () => {
    expect(parsePlot("")).toBeUndefined()
    expect(parsePlot("  \n# a comment\n// another\n")).toBeUndefined()
  })

  test("draws explicit, bare and vertical lines and extracts parameters", () => {
    const plot = parsePlot(
      [
        "y = a sin(b x)",
        "a = 2 [0, 5, 0.5]",
        "b = 1",
        "x = c",
        "c = 3",
        "x^2 + 1 # trailing comment",
      ].join("\n"),
    )

    expect(plot).toBeDefined()

    if (!plot) return

    expect(plot.errors).toEqual([])
    expect(plot.functions.map((fn) => fn.label)).toEqual(["y = a sin(b x)", "y = x^2 + 1"])
    expect(plot.verticals.map((line) => line.label)).toEqual(["x = c"])
    expect(plot.parameters.map((param) => param.name)).toEqual(["a", "b", "c"])
    expect(plot.parameters[0]).toEqual({ name: "a", value: 2, min: 0, max: 5, step: 0.5 })
    expect(plot.parameters[1]).toEqual({ name: "b", value: 1, min: -10, max: 10, step: 0.1 })
    expect(freeVariables(plot.functions[0]?.expr ?? expression("0"), ["x"], plot.userFunctions)).toEqual(["a", "b"])
  })

  test("turns free variables into sliders without capturing the graph axes", () => {
    const plot = parsePlot("y = k x + d\ng(t) = t * m")

    expect(plot?.parameters.map((param) => param.name)).toEqual(["k", "d", "m"])
    expect(plot?.parameters.every((param) => param.value === 1)).toBe(true)
  })

  test("defines named functions that later lines and other functions can call", () => {
    const plot = parsePlot(["f(x) = a x^2", "g(t) = f(t) + b", "y = g(x)"].join("\n"))

    expect(plot).toBeDefined()

    if (!plot) return

    expect(plot.errors).toEqual([])
    expect(plot.parameters.map((param) => param.name)).toEqual(["a", "b"])
    expect(plot.functions).toHaveLength(3)

    const resolved = resolveParameters(plot, new Map([["a", 2], ["b", 3]]))
    const y = plot.functions[2]

    expect(y).toBeDefined()

    if (!y) return
    expect(evaluate(y.expr, (name) => (name === "x" ? 4 : (resolved.get(name) ?? Number.NaN)), plot.userFunctions)).toBe(
      2 * 16 + 3,
    )
  })

  test("keeps only the last definition of a named function and of a parameter", () => {
    const plot = parsePlot(["f(x) = a x", "f(x) = b x", "a = 2", "a = 5"].join("\n"))

    expect(plot).toBeDefined()

    if (!plot) return

    expect(plot.functions.map((fn) => fn.label)).toEqual(["f(x) = b x"])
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

    expect(plot).toBeDefined()

    if (!plot) return

    expect(plot.parameters.map((param) => param.name)).toEqual(["a"])
    expect(resolveParameters(plot, new Map([["a", 3]])).get("c")).toBe(6)

    const cyclic = parsePlot(["a = b", "b = a"].join("\n"))

    expect(cyclic?.parameters).toEqual([])
    expect(cyclic?.errors.some((error) => error.kind === "cycle")).toBe(true)
  })

  test("stops a recursive function with NaN instead of overflowing", () => {
    const plot = parsePlot("f(x) = f(x) + 1")
    const call = parseExpression("f(2)", new Set(["f"]))

    expect(plot).toBeDefined()
    expect("expr" in call).toBe(true)

    if (!plot || !("expr" in call)) return
    expect(evaluate(call.expr, () => Number.NaN, plot.userFunctions)).toBeNaN()
  })

  test("reports per-line problems and keeps the valid lines", () => {
    const plot = parsePlot(
      ["y = x", "y = foo(x)", "e = 1", "a = 1 [5, 1]", "a2 = 1 / 0", "2 = 3", "f(sin) = 1", "x = x + 1"].join("\n"),
    )

    expect(plot).toBeDefined()

    if (!plot) return

    expect(plot.functions.map((fn) => fn.label)).toEqual(["y = x"])
    expect(plot.verticals).toEqual([])
    expect(plot.errors.map((error) => [error.line, error.kind])).toEqual([
      [2, "function"],
      [3, "reserved"],
      [4, "range"],
      [5, "value"],
      [6, "assignment"],
      [7, "reserved"],
      [8, "reserved"],
    ])
  })
})

describe("sampling and axes", () => {
  test("samples a straight line across the viewport", () => {
    const plot = parsePlot("y = x")
    const fn = plot?.functions[0]

    expect(fn).toBeDefined()

    if (!fn) return

    const path = sampleCurve(fn.expr, fn.argument, new Map(), plot?.userFunctions, { cx: 0, cy: 0, scale: 10 }, 100, 100)

    expect(path.startsWith("M0,100.0")).toBe(true)
    expect(path).toContain("L100,0.0")
  })

  test("breaks the curve at an asymptote instead of drawing a chord", () => {
    const plot = parsePlot("y = 1 / x")
    const fn = plot?.functions[0]

    expect(fn).toBeDefined()

    if (!fn) return

    const path = sampleCurve(fn.expr, fn.argument, new Map(), plot?.userFunctions, { cx: 0, cy: 0, scale: 10 }, 100, 100)

    expect(path.match(/M/g)?.length).toBeGreaterThanOrEqual(2)
  })

  test("returns no path for a constant NaN function", () => {
    const plot = parsePlot("y = ln(-1)")
    const fn = plot?.functions[0]

    expect(fn).toBeDefined()

    if (!fn) return
    expect(sampleCurve(fn.expr, fn.argument, new Map(), plot?.userFunctions, { cx: 0, cy: 0, scale: 10 }, 100, 100)).toBe("")
  })

  test("picks clean ticks and labels", () => {
    expect(axisTicks(-5, 5, 10)).toEqual([-5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5])
    expect(axisTicks(-0.3, 0.3, 6)).toContain(0.3)
    expect(formatTick(0.30000000000000004)).toBe("0.3")
    expect(formatTick(-0)).toBe("0")
  })
})
