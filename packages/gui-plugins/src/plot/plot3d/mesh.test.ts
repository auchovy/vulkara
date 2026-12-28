// PMT ISSUE [261228]: the unified derivation turns every formula into vertices before any rendering happens. These
// tests pin that contract: each form kind yields a mesh or a segment list with finite vertices, and a restricted
// graph's clipped boundary lands on its restriction instead of leaving a ring gap.
import { describe, expect, test } from "bun:test"
import { createEnvironment3D, parsePlot3D, resolveParameters3D } from "./engine"
import { deriveForm } from "./mesh"

const derive = (lines: readonly string[], values = new Map<string, number>()) => {
  const plot = parsePlot3D(lines.join("\n"))

  expect(plot.errors).toHaveLength(0)
  const environment = createEnvironment3D(plot, resolveParameters3D(plot, values))

  return plot.forms.map((form) => deriveForm(form, environment))
}

const bounds = (positions: Float32Array) => {
  let minZ = Number.POSITIVE_INFINITY
  let maxZ = Number.NEGATIVE_INFINITY
  let maxR = 0

  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]!
    const y = positions[i + 1]!
    const z = positions[i + 2]!

    expect(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)).toBe(true)
    minZ = Math.min(minZ, z)
    maxZ = Math.max(maxZ, z)
    maxR = Math.max(maxR, Math.hypot(x, y))
  }

  return { minZ, maxZ, maxR }
}

describe("deriveForm", () => {
  test("explicit graph produces a triangle mesh over the domain", () => {
    const [derivation] = derive(["z = x^2 - y^2"])
    const mesh = derivation?.mesh

    expect(mesh).toBeDefined()
    expect(mesh!.indices.length).toBeGreaterThan(0)
    expect(mesh!.indices.length % 3).toBe(0)
    expect(bounds(mesh!.positions).maxR).toBeCloseTo(Math.hypot(5, 5), 3)
  })

  test("three-axis zero set produces a closed sphere", () => {
    const [derivation] = derive(["x^2 + y^2 + z^2 = 4"])
    const positions = derivation!.mesh!.positions
    const { minZ, maxZ, maxR } = bounds(positions)

    expect(minZ).toBeLessThan(-1.9)
    expect(maxZ).toBeGreaterThan(1.9)
    expect(maxR).toBeLessThan(2.05)
    expect(positions.length / 3).toBeGreaterThan(1000)
  })

  test("restricted hemisphere closes at the boundary circle", () => {
    const [derivation] = derive(["r = 4.4", "z = \\sqrt{r^2 - x^2 - y^2}{x^2 + y^2 \\le r^2}"], new Map([["r", 4.4]]))
    const positions = derivation!.mesh!.positions
    const { minZ, maxZ, maxR } = bounds(positions)
    let onBoundary = 0

    for (let i = 0; i < positions.length; i += 3) {
      if (Math.abs(positions[i + 2]!) < 1e-6) onBoundary++
    }

    expect(minZ).toBeCloseTo(0, 5)
    expect(maxZ).toBeCloseTo(4.4, 3)
    expect(maxR).toBeCloseTo(4.4, 3)
    expect(onBoundary).toBeGreaterThan(0)
  })

  test("flat restricted region keeps its vertices in the plane", () => {
    const [derivation] = derive(["z = 0 {x^2 + y^2 \\le 9}"])
    const { minZ, maxZ, maxR } = bounds(derivation!.mesh!.positions)

    expect(minZ).toBe(0)
    expect(maxZ).toBe(0)
    expect(maxR).toBeCloseTo(3, 4)
  })

  test("two-axis zero set produces line segments in its plane", () => {
    const [derivation] = derive(["x^2 + y^2 = 9"])

    expect(derivation?.mesh).toBeUndefined()
    expect(derivation?.segments).toBeDefined()

    const positions = derivation!.segments!.positions

    expect(positions.length / 3).toBeGreaterThan(100)

    for (let i = 0; i < positions.length; i += 3) {
      expect(Number.isFinite(positions[i + 2]!)).toBe(true)
    }
  })
})
