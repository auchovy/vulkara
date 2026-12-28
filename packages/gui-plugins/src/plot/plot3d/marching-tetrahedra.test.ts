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

  test("orients sphere normals outward and keeps them unit length", () => {
    const { positions, normals } = isosurface(-3, 3, 24, (x, y, z) => x * x + y * y + z * z - 4)

    expect(normals.length).toBe(positions.length)

    let inward = 0

    for (let index = 0; index < positions.length; index += 3) {
      const x = positions[index] ?? 0
      const y = positions[index + 1] ?? 0
      const z = positions[index + 2] ?? 0
      const length = Math.hypot(x, y, z)
      const dot = ((x * (normals[index] ?? 0) + y * (normals[index + 1] ?? 0) + z * (normals[index + 2] ?? 0)) / length)

      expect(Math.hypot(normals[index] ?? 0, normals[index + 1] ?? 0, normals[index + 2] ?? 0)).toBeCloseTo(1, 5)

      if (dot < 0) inward++
    }

    expect(inward).toBe(0)
  })

  // PMT ISSUE [261228]: surface nets must produce a closed manifold: every triangle edge is shared by exactly two
  // triangles, so the sphere has no holes or non-manifold edges visible in the viewport.
  test("produces a closed manifold sphere with every edge shared by two triangles", () => {
    const { positions } = isosurface(-3, 3, 32, (x, y, z) => x * x + y * y + z * z - 4)
    const key = (offset: number): string => `${positions[offset]},${positions[offset + 1]},${positions[offset + 2]}`
    const edges = new Map<string, number>()

    for (let triangle = 0; triangle < positions.length; triangle += 9) {
      const corners = [key(triangle), key(triangle + 3), key(triangle + 6)]

      for (const [a, b] of [[0, 1], [1, 2], [2, 0]] as const) {
        const edge = corners[a]! < corners[b]! ? `${corners[a]}|${corners[b]}` : `${corners[b]}|${corners[a]}`

        edges.set(edge, (edges.get(edge) ?? 0) + 1)
      }
    }

    expect([...edges.values()].every((count) => count === 2)).toBe(true)
  })

  test("returns an empty mesh when the level set misses the grid", () => {
    const { positions } = isosurface(-1, 1, 8, (x, y, z) => x * x + y * y + z * z + 1)

    expect(positions.length).toBe(0)
  })
})
