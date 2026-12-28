// PMT ISSUE [261228]: cover marching tetrahedra, which turns a three-variable implicit equation's zero set into an
// isosurface mesh.
import { describe, expect, test } from "bun:test"
import { isosurface } from "./marching-tetrahedra"

describe("marching tetrahedra", () => {
  test("extracts points of a sphere x^2 + y^2 + z^2 = 4 on the radius", () => {
    const { positions } = isosurface(-3, 3, 24, (x, y, z) => x * x + y * y + z * z - 4)

    expect(positions.length).toBeGreaterThan(0)

    for (let index = 0; index < positions.length; index += 3) {
      const radius = Math.hypot(positions[index] ?? 0, positions[index + 1] ?? 0, positions[index + 2] ?? 0)

      expect(radius).toBeCloseTo(2, 1)
    }
  })

  test("extracts a plane x = 1 with a constant coordinate", () => {
    const { positions } = isosurface(-2, 2, 8, (x) => x - 1)

    expect(positions.length).toBeGreaterThan(0)

    for (let index = 0; index < positions.length; index += 3) {
      expect(positions[index]).toBeCloseTo(1, 5)
    }
  })

  test("returns an empty mesh when the level set misses the grid", () => {
    const { positions } = isosurface(-1, 1, 8, (x, y, z) => x * x + y * y + z * z + 1)

    expect(positions.length).toBe(0)
  })
})
