// PMT ISSUE [261228]: a three-variable implicit equation (`x^2 + y^2 + z^2 = 4`) has no explicit `z = f(x, y)`
// form; its zero set is an isosurface. Marching tetrahedra splits every grid cube into six tetrahedra and cuts the
// ones whose corner signs differ, returning interpolated triangles the scene draws as a lit mesh.
export type Isosurface = {
  readonly positions: Float32Array
  readonly normals: Float32Array
}

type Point3 = readonly [number, number, number]

// PMT ISSUE [261228]: cube corners in bit order: corner i = ((i & 1), ((i >> 1) & 1), ((i >> 2) & 1)) times the step.
// Each of the six tetrahedra shares the main diagonal 0-6, so neighboring cubes cut identical faces and the surface
// has no cracks.
const TETRAHEDRA: readonly (readonly [number, number, number, number])[] = [
  [0, 5, 1, 6],
  [0, 1, 2, 6],
  [0, 2, 3, 6],
  [0, 3, 7, 6],
  [0, 7, 4, 6],
  [0, 4, 5, 6],
]

// PMT ISSUE [261228]: the six edges of a tetrahedron, connecting local corners a and b. Crossing edges are collected
// in this fixed order, so the 16 mask table below indexes them stably.
const TETRA_EDGES: readonly (readonly [number, number])[] = [
  [0, 1],
  [0, 2],
  [0, 3],
  [1, 2],
  [1, 3],
  [2, 3],
]

// PMT ISSUE [261228]: for each of the 16 inside/outside corner masks, the crossed edges (indices into the order in
// which `tetraTriangles` collects them) that form triangles. With 3 crossings there is one triangle; with 4 there
// are two, sharing the diagonal between the first and last crossings. Each entry lists edge indices per triangle.
const TETRA_TRIANGLES: readonly (readonly (readonly [number, number, number])[])[] = [
  [],
  [[0, 1, 2]],
  [[0, 1, 2]],
  [[0, 1, 2], [0, 2, 3]],
  [[0, 1, 2]],
  [[0, 1, 2], [0, 2, 3]],
  [[0, 1, 2], [0, 2, 3]],
  [[0, 1, 2]],
  [[0, 1, 2]],
  [[0, 1, 2], [0, 2, 3]],
  [[0, 1, 2], [0, 2, 3]],
  [[0, 1, 2]],
  [[0, 1, 2], [0, 2, 3]],
  [[0, 1, 2]],
  [[0, 1, 2]],
  [],
]

// PMT ISSUE [261228]: linear interpolation between two grid values at `t = -va / (vb - va)` gives the edge crossing.
function interpolate(pa: Point3, pb: Point3, va: number, vb: number): Point3 {
  const span = vb - va
  const t = span === 0 ? 0.5 : -va / span

  return [pa[0] + (pb[0] - pa[0]) * t, pa[1] + (pb[1] - pa[1]) * t, pa[2] + (pb[2] - pa[2]) * t]
}

// PMT ISSUE [261228]: march tetrahedra over an nx-by-ny-by-nz grid of `value(x, y, z)` on the domain. Corner samples
// that are non-finite skip the cube so poles and asymptotes never produce garbage triangles.
export function isosurface(
  min: number,
  max: number,
  steps: number,
  value: (x: number, y: number, z: number) => number,
): Isosurface {
  const step = (max - min) / steps
  const positions: number[] = []
  const normals: number[] = []
  const cornerValues = new Float64Array(8)

  // PMT ISSUE [261228]: outward normal = normalized gradient of the level-set function. Marching tetrahedra's
  // triangle winding flips at random, so gradient normals give coherent lighting on spheres and planes.
  const gradientNormal = (point: Point3): Point3 => {
    const [x, y, z] = point
    const epsilon = step * 0.25
    const gx = value(x + epsilon, y, z) - value(x - epsilon, y, z)
    const gy = value(x, y + epsilon, z) - value(x, y - epsilon, z)
    const gz = value(x, y, z + epsilon) - value(x, y, z - epsilon)
    const length = Math.hypot(gx, gy, gz)

    return length === 0 ? [0, 0, 1] : [gx / length, gy / length, gz / length]
  }

  for (let k = 0; k < steps; k++) {
    for (let j = 0; j < steps; j++) {
      for (let i = 0; i < steps; i++) {
        const x0 = min + i * step
        const y0 = min + j * step
        const z0 = min + k * step
        let finite = true

        for (let corner = 0; corner < 8; corner++) {
          const sample = value(x0 + (corner & 1 ? step : 0), y0 + (corner & 2 ? step : 0), z0 + (corner & 4 ? step : 0))

          cornerValues[corner] = sample

          if (!Number.isFinite(sample)) finite = false
        }

        if (!finite) continue

        const corners: Point3[] = [
          [x0, y0, z0],
          [x0 + step, y0, z0],
          [x0, y0 + step, z0],
          [x0 + step, y0 + step, z0],
          [x0, y0, z0 + step],
          [x0 + step, y0, z0 + step],
          [x0, y0 + step, z0 + step],
          [x0 + step, y0 + step, z0 + step],
        ]

        for (const tetra of TETRAHEDRA) {
          let mask = 0

          for (let bit = 0; bit < 4; bit++) {
            if (cornerValues[tetra[bit]!]! > 0) mask |= 1 << bit
          }

          if (mask === 0 || mask === 15) continue
          const edges: { readonly index: number; readonly point: Point3 }[] = []

          for (let edge = 0; edge < TETRA_EDGES.length; edge++) {
            const [a, b] = TETRA_EDGES[edge]!
            const ca = tetra[a]!
            const cb = tetra[b]!
            const insideA = (mask & (1 << a)) !== 0
            const insideB = (mask & (1 << b)) !== 0

            if (insideA === insideB) continue
            edges.push({
              index: edge,
              point: interpolate(corners[ca]!, corners[cb]!, cornerValues[ca]!, cornerValues[cb]!),
            })
          }

          for (const triangle of TETRA_TRIANGLES[mask] ?? []) {
            const p0 = edges[triangle[0]]?.point
            const p1 = edges[triangle[1]]?.point
            const p2 = edges[triangle[2]]?.point

            if (!p0 || !p1 || !p2) continue
            positions.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2])

            const n0 = gradientNormal(p0)
            const n1 = gradientNormal(p1)
            const n2 = gradientNormal(p2)

            normals.push(n0[0], n0[1], n0[2], n1[0], n1[1], n1[2], n2[0], n2[1], n2[2])
          }
        }
      }
    }
  }

  return { positions: Float32Array.from(positions), normals: Float32Array.from(normals) }
}
