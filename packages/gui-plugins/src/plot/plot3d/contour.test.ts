// PMT ISSUE [261228]: cover marching squares for implicit-equation zero sets such as a circle.
import { describe, expect, test } from "bun:test"
import { contourSegments } from "./contour"

describe("implicit contours", () => {
  test("traces a circle x^2 + y^2 = 4 and keeps every point on the radius", () => {
    const segments = contourSegments(-3, 3, -3, 3, 48, 48, (u, v) => u * u + v * v - 4)

    expect(segments.length).toBeGreaterThan(40)

    for (const [first, second] of segments) {
      expect(Math.hypot(first.u, first.v)).toBeCloseTo(2, 1)
      expect(Math.hypot(second.u, second.v)).toBeCloseTo(2, 1)
    }
  })

  test("returns nothing when the level set misses the grid", () => {
    expect(contourSegments(-1, 1, -1, 1, 8, 8, (u, v) => u * u + v * v + 1)).toHaveLength(0)
  })

  test("skips cells with non-finite corner samples", () => {
    const segments = contourSegments(-1, 1, -1, 1, 4, 4, (u) => (u === 0 ? Number.NaN : u))

    expect(segments).toHaveLength(0)
  })
})
