// PMT ISSUE [261225]: cover the 3D plot compiler: surfaces `z = f(x, y)`, multi-argument functions, sliders,
// space points, shared syntax helpers and per-line errors.
import { describe, expect, test } from "bun:test"
import { pointValue } from "../core/expr"
import {
  createEnvironment3D,
  freeVariables,
  parsePlot3D,
  resolveParameters3D,
  splitStatements,
} from "./engine"

// PMT ISSUE [261228]: cover trailing `{...}` restrictions that clip a surface to a bounded region.
describe("3D surface restrictions", () => {
  test("parses chained inequalities and membership bounds", () => {
    const plot = parsePlot3D("z = 1 {-1 \\le x \\le 1 \\text{ and } y \\in [0, 2]}")

    expect(plot.errors).toEqual([])
    expect(plot.surfaces).toHaveLength(1)
    expect(plot.surfaces[0]?.constraints).toHaveLength(4)
    expect(plot.surfaces[0]?.constraints.map((entry) => entry.op)).toEqual(["<=", "<=", ">=", "<="])
  })

  test("registers names used only in a restriction as sliders", () => {
    const plot = parsePlot3D("z = 1 {x \\le a}")

    expect(plot.errors).toEqual([])
    expect(plot.parameters.map((param) => param.name)).toEqual(["a"])
  })

  test("rejects malformed restrictions without dropping the surface line", () => {
    const plot = parsePlot3D("z = 1 {x}")

    expect(plot.surfaces).toEqual([])
    expect(plot.errors.some((error) => error.kind === "restriction")).toBe(true)
  })

  // PMT ISSUE [261228]: `<=`/`>=` and escaped `\{ ... \}` restrictions must parse like the LaTeX forms.
  test("accepts ASCII and escaped-brace restriction shorthand", () => {
    const ascii = parsePlot3D("z = \\sqrt{r^2 - x^2 - y^2}{x^2 + y^2 <= r^2}")
    const escaped = parsePlot3D("z = \\sqrt{r^2 - x^2 - y^2}\\{x^2 + y^2 \\le r^2\\}")

    expect(ascii.errors).toEqual([])
    expect(ascii.surfaces[0]?.constraints.map((entry) => entry.op)).toEqual(["<="])
    expect(escaped.errors).toEqual([])
    expect(escaped.surfaces[0]?.constraints.map((entry) => entry.op)).toEqual(["<="])
  })
})

describe("3D plot source", () => {
  test("treats an empty or comment-only source as an empty plot", () => {
    const empty = parsePlot3D("% only a comment\n  ")

    expect(empty.surfaces).toEqual([])
    expect(empty.points).toEqual([])
    expect(empty.parameters).toEqual([])
    expect(empty.errors).toEqual([])
  })

  test("draws explicit and bare surfaces over x and y", () => {
    const plot = parsePlot3D(["z = x^2 + y^2", "x y % trailing comment"].join("\n"))

    expect(plot.errors).toEqual([])
    expect(plot.surfaces.map((surface) => surface.label)).toEqual(["z = x^2 + y^2", "x y"])

    const environment = createEnvironment3D(plot, new Map())

    expect(environment.surfaceAt(plot.surfaces[0]!.expr, 3, 4)).toBe(25)
    expect(environment.surfaceAt(plot.surfaces[1]!.expr, 2, 5)).toBe(10)
  })

  test("extracts sliders from surfaces and keeps domain axes free", () => {
    const plot = parsePlot3D(["z = a \\sin(b x) \\cos(c y)", "d = 1", "k = 3"].join("\n"))

    expect(plot.errors).toEqual([])
    expect(plot.parameters.map((param) => param.name)).toEqual(["a", "b", "c", "d", "k"])
    expect(plot.parameters[0]).toMatchObject({ name: "a", value: 1, min: -10, max: 10, step: 0.1 })
    expect(plot.parameters.find((param) => param.name === "k")).toMatchObject({ value: 3 })
    expect(freeVariables(plot.surfaces[0]!.expr, ["x", "y"], plot.userFunctions)).toEqual(["a", "b", "c"])

    const environment = createEnvironment3D(plot, new Map([["a", 2], ["b", 1], ["c", 1]]))

    expect(environment.surfaceAt(plot.surfaces[0]!.expr, Math.PI / 2, 0)).toBeCloseTo(2, 10)
    expect(resolveParameters3D(plot, new Map([["a", 3]])).get("a")).toBe(3)
  })

  test("honours explicit ranges and clamps the initial value", () => {
    const plot = parsePlot3D("a = 9 [0, 5, 0.5]\nz = a x + y")

    expect(plot.errors).toEqual([])
    expect(plot.parameters[0]).toMatchObject({ name: "a", value: 5, min: 0, max: 5, step: 0.5 })
  })

  test("evaluates derived parameters and reports cycles", () => {
    const plot = parsePlot3D(["c = 2 a", "z = c x + y", "a = 1"].join("\n"))

    expect(plot.errors).toEqual([])
    expect(plot.parameters.map((param) => param.name)).toEqual(["a"])
    expect(resolveParameters3D(plot, new Map([["a", 3]])).get("c")).toBe(6)
    expect(createEnvironment3D(plot, new Map([["a", 3]])).surfaceAt(plot.surfaces[0]!.expr, 1, 0)).toBe(6)

    const cyclic = parsePlot3D(["a = b", "b = a", "z = a"].join("\n"))

    expect(cyclic.parameters).toEqual([])
    expect(cyclic.errors.some((error) => error.kind === "cycle")).toBe(true)
  })
})

describe("3D functions", () => {
  test("defines multi-argument functions that surfaces call before or after the definition", () => {
    const plot = parsePlot3D(
      ["z = f(x, y)", "f(x, y) = x^2 - y^2", "g(t, u) = f(t, u) + 1", "z = g(x, y)"].join("\n"),
    )

    expect(plot.errors).toEqual([])
    expect(plot.userFunctions.get("f")?.arguments).toEqual(["x", "y"])

    const environment = createEnvironment3D(plot, new Map())

    expect(environment.surfaceAt(plot.surfaces[0]!.expr, 3, 1)).toBe(8)
    expect(environment.surfaceAt(plot.surfaces[1]!.expr, 3, 1)).toBe(9)
  })

  test("keeps only the last definition of a named function", () => {
    const plot = parsePlot3D(["f(x, y) = x + y", "f(x, y) = x y", "z = f(x, y)"].join("\n"))

    expect(plot.errors).toEqual([])
    expect(plot.userFunctions.get("f")?.arguments).toEqual(["x", "y"])
    expect(createEnvironment3D(plot, new Map()).surfaceAt(plot.surfaces[0]!.expr, 2, 3)).toBe(6)
  })

  test("reports a wrong argument count", () => {
    const plot = parsePlot3D(["f(x, y) = x + y", "z = f(x)"].join("\n"))

    expect(plot.surfaces.map((surface) => surface.label)).toEqual([])
    expect(plot.errors).toEqual([{ line: 2, kind: "arity", name: "f" }])
  })

  test("stops recursive functions with NaN instead of overflowing", () => {
    const plot = parsePlot3D(["f(x, y) = f(x, y) + 1", "z = f(x, y)"].join("\n"))

    expect(createEnvironment3D(plot, new Map()).surfaceAt(plot.surfaces[0]!.expr, 0, 0)).toBeNaN()
  })
})

describe("3D points and errors", () => {
  test("resolves space points, point arithmetic, point functions and derived scalars", () => {
    const plot = parsePlot3D(
      ["a = 2", "P = (a, 1, 2)", "Q = P + (1, 0, -1)", "d = distance(P, Q)", "z = d x + y"].join("\n"),
    )

    expect(plot.errors).toEqual([])
    expect(plot.points.map((point) => point.name)).toEqual(["P", "Q"])

    const environment = createEnvironment3D(plot, new Map())

    expect(environment.point("P")).toEqual(pointValue([2, 1, 2]))
    expect(environment.point("Q")).toEqual(pointValue([3, 1, 1]))
    expect(resolveParameters3D(plot, new Map()).get("d") ?? Number.NaN).toBeCloseTo(Math.sqrt(2), 10)
    expect(environment.surfaceAt(plot.surfaces[0]!.expr, 1, 0)).toBeCloseTo(Math.sqrt(2), 10)
  })

  test("reports per-line problems and keeps the valid surfaces", () => {
    const plot = parsePlot3D(
      [
        "z = x^2 + y^2",
        "z = \\operatorname{foo}(x)",
        "e = 1",
        "a = 1 [5, 1]",
        "a2 = 1 / 0",
        "2 = 3",
        "f(sin) = 1",
        "x = 1",
        "z = (1, 2)",
        "z = z + 1",
        "z = x [0, 5]",
      ].join("\n"),
    )

    // PMT ISSUE [261228]: `x = 1` is now a valid vertical surface, so it joins the accepted axis surfaces.
    expect(plot.surfaces.map((surface) => surface.label)).toEqual(["z = x^2 + y^2", "x = 1"])
    expect(plot.errors.map((error) => [error.line, error.kind])).toEqual([
      [2, "function"],
      [3, "reserved"],
      [4, "range"],
      [5, "value"],
      [6, "assignment"],
      [7, "reserved"],
      [9, "point"],
      [10, "reserved"],
      [11, "range"],
    ])
    expect([...plot.definitions.keys()]).toEqual([])
  })
})

// PMT ISSUE [261228]: cover the axis surfaces so `x = y` draws a vertical plane instead of reporting x as reserved.
describe("3D vertical surfaces", () => {
  test("treats x = ... and y = ... as surfaces along their own axis", () => {
    const plot = parsePlot3D(["x = y", "y = x^2 + z"].join("\n"))

    expect(plot.errors).toEqual([])
    expect(plot.surfaces.map((surface) => [surface.label, surface.axis])).toEqual([
      ["x = y", "x"],
      ["y = x^2 + z", "y"],
    ])

    const environment = createEnvironment3D(plot, new Map())

    expect(environment.axisSurfaceAt(plot.surfaces[0]!.expr, "x", 3, 2)).toBe(3)
    expect(environment.axisSurfaceAt(plot.surfaces[1]!.expr, "y", 2, 3)).toBe(7)
  })

  test("extracts free parameters while the output axis stays reserved", () => {
    const plot = parsePlot3D(["x = a y", "a = 2"].join("\n"))

    expect(plot.errors).toEqual([])
    expect(plot.parameters.map((param) => param.name)).toEqual(["a"])
    expect(createEnvironment3D(plot, new Map()).axisSurfaceAt(plot.surfaces[0]!.expr, "x", 4, 1)).toBe(8)

    const rejected = parsePlot3D(["x = x + 1", "y = y"].join("\n"))

    expect(rejected.surfaces).toEqual([])
    expect(rejected.errors).toEqual([
      { line: 1, kind: "reserved", name: "x" },
      { line: 2, kind: "reserved", name: "y" },
    ])
  })
})

// PMT ISSUE [261228]: `\sqrt{...}` owns its brace group, so a surface whose expression ends in a function argument
// must still parse, and implicit equations become zero-set curves.
describe("implicit equations and brace ownership", () => {
  test("keeps sqrt braces as part of the surface expression", () => {
    const plot = parsePlot3D(["z = \\sqrt{4 - x^2}", "z = -\\sqrt{4 - x^2}"].join("\n"))

    expect(plot.errors).toEqual([])
    expect(plot.surfaces).toHaveLength(2)
    expect(plot.surfaces.every((surface) => surface.constraints.length === 0)).toBe(true)
  })

  test("parses x^2 + y^2 = 4 as an xy implicit equation", () => {
    const plot = parsePlot3D("x^2 + y^2 = 4")

    expect(plot.errors).toEqual([])
    expect(plot.implicits).toHaveLength(1)
    expect(plot.implicits[0]?.plane).toBe("xy")
    expect(plot.surfaces).toEqual([])
  })

  // PMT ISSUE [261228]: graphs and implicit equations share one drawable form list; the scene must not need a
  // separate branch for a new formula kind.
  test("exposes graphs and implicit zero sets through one unified forms list", () => {
    const plot = parsePlot3D(["z = x^2 + y^2", "x^2 + y^2 = 4", "x^2 + y^2 + z^2 = 9"].join("\n"))

    expect(plot.errors).toEqual([])
    expect(plot.forms).toHaveLength(3)
    expect(plot.forms[0]).toMatchObject({ graphAxis: "z", plane: undefined })
    expect(plot.forms[0]?.field.type).toBe("binary")
    expect(plot.forms[1]).toMatchObject({ graphAxis: undefined, plane: "xy" })
    expect(plot.forms[2]).toMatchObject({ graphAxis: undefined, plane: "xyz" })
    expect(plot.forms[2]?.variables).toEqual(["x", "y", "z"])
  })

  test("classifies three-variable implicit equations and rejects one without axes", () => {
    const plot = parsePlot3D(["x^2 + y^2 + z^2 = 9", "x = 2"].join("\n"))

    expect(plot.errors).toEqual([])
    expect(plot.implicits[0]?.plane).toBe("xyz")

    const scalar = parsePlot3D("2 = 3")

    expect(scalar.implicits).toEqual([])
    expect(scalar.errors.some((error) => error.kind === "assignment")).toBe(true)
  })
})

describe("shared syntax", () => {
  // PMT ISSUE [261225]: a `;` splits statements but both pieces keep their physical line, so row errors point at
  // the line the user edited.
  test("splits statements and keeps physical one-based line numbers", () => {
    const lines = splitStatements("z = x\na = 1; b = z")

    expect(lines).toEqual([
      { line: 1, text: "z = x" },
      { line: 2, text: "a = 1" },
      { line: 2, text: "b = z" },
    ])
  })
})
