// PMT ISSUE [261228]: cover the polygon clipper that cuts surface cells against trailing `{...}` restrictions.
import { describe, expect, test } from "bun:test"
import { clipGrid, signedPlane, surfacePoint } from "./clip"

const area = (polygon: readonly { readonly u: number; readonly v: number }[]) => {
  let total = 0

  for (let index = 0; index < polygon.length; index++) {
    const current = polygon[index]!
    const next = polygon[(index + 1) % polygon.length]!

    total += current.u * next.v - next.u * current.v
  }

  return Math.abs(total) / 2
}

describe("surface clipping", () => {
  test("clips a grid cell exactly on a restriction boundary", () => {
    // Grid on [-2, 2] x [-2, 2] in 4 cells, keep x <= 0.5: the two right cells are cut in half at x = 0.5.
    const cells = clipGrid(-2, 2, -2, 2, 4, 4, [signedPlane((u) => u - 0.5, "<=")])
    const total = cells.reduce((sum, polygon) => sum + area(polygon), 0)

    // Kept region is [-2, 0.5] x [-2, 2] = 2.5 * 4 = 10.
    expect(total).toBeCloseTo(10, 10)
    expect(cells.every((polygon) => polygon.every((vertex) => vertex.u <= 0.5 + 1e-9))).toBe(true)
  })

  test("drops cells entirely outside and keeps cells inside untouched", () => {
    const cells = clipGrid(0, 4, 0, 4, 4, 4, [signedPlane((u) => u - 2, "<=")])

    // u <= 2 lands on a grid line, so the 8 left cells stay whole and the cut column degenerates to zero area.
    expect(cells).toHaveLength(8)
    expect(cells.filter((polygon) => polygon.length === 4)).toHaveLength(8)
    expect(cells.reduce((sum, polygon) => sum + area(polygon), 0)).toBeCloseTo(8, 10)
  })

  test("supports a vertical surface and maps its axes", () => {
    const cells = clipGrid(-1, 1, -1, 1, 2, 2, [
      signedPlane((_u, v) => v - 0.5, ">="),
      signedPlane((u) => u - 0.25, "<="),
    ])

    const total = cells.reduce((sum, polygon) => sum + area(polygon), 0)

    // u in [-1, 0.25] is 1.25; v in [0.5, 1] is 0.5.
    expect(total).toBeCloseTo(0.625, 10)
    expect(surfacePoint("x", 2, 3, 4)).toEqual([4, 2, 3])
    expect(surfacePoint("y", 2, 3, 4)).toEqual([2, 4, 3])
    expect(surfacePoint("z", 2, 3, 4)).toEqual([2, 3, 4])
  })
})
