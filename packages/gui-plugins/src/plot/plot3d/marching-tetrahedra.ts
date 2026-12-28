// PMT ISSUE [261228]: a three-variable implicit equation (`x^2 + y^2 + z^2 = 4`) has no explicit `z = f(x, y)`
// form; its zero set is an isosurface. Surface nets place one vertex per sign-crossing cell at the average of its
// edge crossings, then emit one quad per sign-crossing grid edge by stitching the four surrounding cell vertices.
// That topology is fixed by the grid edges, so the mesh is closed with no holes and no hand-written 256-entry
// lookup table to get wrong.
export type Isosurface = {
  readonly positions: Float32Array
  readonly normals: Float32Array
}

type Point3 = readonly [number, number, number]

// PMT ISSUE [261228]: linear interpolation between two grid values at `t = -va / (vb - va)` gives the edge crossing.
function interpolate(pa: Point3, pb: Point3, va: number, vb: number): Point3 {
  const span = vb - va
  const t = span === 0 ? 0.5 : -va / span

  return [pa[0] + (pb[0] - pa[0]) * t, pa[1] + (pb[1] - pa[1]) * t, pa[2] + (pb[2] - pa[2]) * t]
}

// PMT ISSUE [261228]: normal from the field's gradient (central differences) so lighting is coherent and outward.
function gradientNormal(
  point: Point3,
  value: (x: number, y: number, z: number) => number,
  epsilon: number,
): Point3 {
  const [x, y, z] = point
  const gx = value(x + epsilon, y, z) - value(x - epsilon, y, z)
  const gy = value(x, y + epsilon, z) - value(x, y - epsilon, z)
  const gz = value(x, y, z + epsilon) - value(x, y, z - epsilon)
  const length = Math.hypot(gx, gy, gz)

  return length === 0 ? [0, 0, 1] : [gx / length, gy / length, gz / length]
}

// PMT ISSUE [261228]: surface nets on a grid of `value(x, y, z)` over [min, max]^3. Cells with a sign change get one
// vertex at the average of their edge crossings; each sign-crossing grid edge emits a quad from the four cells
// around it. `steps` is the number of cells along each axis. Non-finite samples skip their cells.
export function isosurface(
  min: number,
  max: number,
  steps: number,
  value: (x: number, y: number, z: number) => number,
): Isosurface {
  const step = (max - min) / steps
  const sampleCount = steps + 1
  const index = (i: number, j: number, k: number): number => i + j * sampleCount + k * sampleCount * sampleCount
  const cellIndex = (i: number, j: number, k: number): number => i + j * steps + k * steps * steps
  const samples = new Float64Array(sampleCount * sampleCount * sampleCount)

  for (let k = 0; k < sampleCount; k++) {
    for (let j = 0; j < sampleCount; j++) {
      for (let i = 0; i < sampleCount; i++) {
        samples[index(i, j, k)] = value(min + i * step, min + j * step, min + k * step)
      }
    }
  }

  const cellVertex = new Int32Array(steps * steps * steps).fill(-1)
  const vertices: Point3[] = []
  const vertexNormals: Point3[] = []

  const corners: readonly Point3[] = [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
    [1, 1, 0],
    [0, 0, 1],
    [1, 0, 1],
    [0, 1, 1],
    [1, 1, 1],
  ]

  const edgePairs: readonly (readonly [number, number])[] = [
    [0, 1],
    [2, 3],
    [4, 5],
    [6, 7],
    [0, 2],
    [1, 3],
    [4, 6],
    [5, 7],
    [0, 4],
    [1, 5],
    [2, 6],
    [3, 7],
  ]

  // PMT ISSUE [261228]: one vertex per sign-crossing cell, averaged from its edge crossings over the cell's 8
  // corner positions.
  for (let k = 0; k < steps; k++) {
    for (let j = 0; j < steps; j++) {
      for (let i = 0; i < steps; i++) {
        const values = [0, 1, 2, 3, 4, 5, 6, 7].map((corner) => {
          const cx = i + (corner & 1 ? 1 : 0)
          const cy = j + (corner & 2 ? 1 : 0)
          const cz = k + (corner & 4 ? 1 : 0)

          return samples[index(cx, cy, cz)] ?? 0
        })

        if (values.some((entry) => !Number.isFinite(entry))) continue

        const signs = values.map((entry) => entry > 0)
        const insideCount = signs.filter(Boolean).length

        if (insideCount === 0 || insideCount === 8) continue

        const points = corners.map(([cx, cy, cz]): Point3 => [
          min + (i + cx) * step,
          min + (j + cy) * step,
          min + (k + cz) * step,
        ])

        const crossings: Point3[] = []

        for (const [a, b] of edgePairs) {
          if (signs[a] === signs[b]) continue
          crossings.push(interpolate(points[a]!, points[b]!, values[a]!, values[b]!))
        }

        if (crossings.length === 0) continue

        const average: Point3 = [
          crossings.reduce((sum, point) => sum + point[0], 0) / crossings.length,
          crossings.reduce((sum, point) => sum + point[1], 0) / crossings.length,
          crossings.reduce((sum, point) => sum + point[2], 0) / crossings.length,
        ]

        cellVertex[cellIndex(i, j, k)] = vertices.length
        vertices.push(average)
        vertexNormals.push(gradientNormal(average, value, step * 0.25))
      }
    }
  }

  const trianglePositions: number[] = []
  const triangleNormals: number[] = []

  // PMT ISSUE [261228]: one quad per sign-crossing grid edge across the three axes. The quad's four vertices are
  // the four cells around the edge; edges lying on the outer boundary have fewer than four cells and are skipped,
  // which is exact because the domain is closed there.
  const emitQuad = (a: Point3, b: Point3, c: Point3, d: Point3, na: Point3, nb: Point3, nc: Point3, nd: Point3, indices: readonly number[]) => {
    // PMT ISSUE [261228]: a quad whose four cell vertices are not all distinct is degenerate (a cell had no sign
    // crossing so vertexAt returned -1 earlier, or at a symmetry axis the four cells collapse). Skipping it removes
    // zero-area triangles that would otherwise produce non-manifold edges and specks on the polished surface.
    if (new Set(indices).size < 4) return

    const averageNormal: Point3 = [
      (na[0] + nb[0] + nc[0] + nd[0]) / 4,
      (na[1] + nb[1] + nc[1] + nd[1]) / 4,
      (na[2] + nb[2] + nc[2] + nd[2]) / 4,
    ]

    const ux = b[0] - a[0]
    const uy = b[1] - a[1]
    const uz = b[2] - a[2]
    const vx = c[0] - a[0]
    const vy = c[1] - a[1]
    const vz = c[2] - a[2]

    const outward =
      (uy * vz - uz * vy) * averageNormal[0] +
      (uz * vx - ux * vz) * averageNormal[1] +
      (ux * vy - uy * vx) * averageNormal[2]

    const ordered =
      outward < 0
        ? ([a, c, b, a, c, d] as const)
        : ([a, b, c, a, c, d] as const)

    const orderedNormals =
      outward < 0
        ? ([na, nc, nb, na, nc, nd] as const)
        : ([na, nb, nc, na, nc, nd] as const)

    for (let index = 0; index < ordered.length; index++) {
      const position = ordered[index]!
      const normal = orderedNormals[index]!

      trianglePositions.push(position[0], position[1], position[2])
      triangleNormals.push(normal[0], normal[1], normal[2])
    }
  }

  const vertexAt = (i: number, j: number, k: number): number =>
    i < 0 || j < 0 || k < 0 || i >= steps || j >= steps || k >= steps ? -1 : cellVertex[cellIndex(i, j, k)]!

  for (let k = 0; k < steps; k++) {
    for (let j = 0; j < steps; j++) {
      for (let i = 0; i < steps; i++) {
        const valueAt = (ii: number, jj: number, kk: number): number => samples[index(ii, jj, kk)] ?? 0
        const base = valueAt(i, j, k)

        // x edge from (i,j,k) to (i+1,j,k): cells around it sit at (i, j-1..j, k-1..k)
        if ((valueAt(i + 1, j, k) > 0) !== (base > 0)) {
          const indices = [
            vertexAt(i, j - 1, k - 1),
            vertexAt(i, j, k - 1),
            vertexAt(i, j, k),
            vertexAt(i, j - 1, k),
          ]

          if (indices.every((entry) => entry >= 0)) {
            emitQuad(
              vertices[indices[0]!]!,
              vertices[indices[1]!]!,
              vertices[indices[2]!]!,
              vertices[indices[3]!]!,
              vertexNormals[indices[0]!]!,
              vertexNormals[indices[1]!]!,
              vertexNormals[indices[2]!]!,
              vertexNormals[indices[3]!]!,
              indices,
            )
          }
        }

        // y edge from (i,j,k) to (i,j+1,k): cells around it sit at (i-1..i, j, k-1..k)
        if ((valueAt(i, j + 1, k) > 0) !== (base > 0)) {
          const indices = [
            vertexAt(i - 1, j, k - 1),
            vertexAt(i - 1, j, k),
            vertexAt(i, j, k),
            vertexAt(i, j, k - 1),
          ]

          if (indices.every((entry) => entry >= 0)) {
            emitQuad(
              vertices[indices[0]!]!,
              vertices[indices[1]!]!,
              vertices[indices[2]!]!,
              vertices[indices[3]!]!,
              vertexNormals[indices[0]!]!,
              vertexNormals[indices[1]!]!,
              vertexNormals[indices[2]!]!,
              vertexNormals[indices[3]!]!,
              indices,
            )
          }
        }

        // z edge from (i,j,k) to (i,j,k+1): cells around it sit at (i-1..i, j-1..j, k)
        if ((valueAt(i, j, k + 1) > 0) !== (base > 0)) {
          const indices = [
            vertexAt(i - 1, j - 1, k),
            vertexAt(i, j - 1, k),
            vertexAt(i, j, k),
            vertexAt(i - 1, j, k),
          ]

          if (indices.every((entry) => entry >= 0)) {
            emitQuad(
              vertices[indices[0]!]!,
              vertices[indices[1]!]!,
              vertices[indices[2]!]!,
              vertices[indices[3]!]!,
              vertexNormals[indices[0]!]!,
              vertexNormals[indices[1]!]!,
              vertexNormals[indices[2]!]!,
              vertexNormals[indices[3]!]!,
              indices,
            )
          }
        }
      }
    }
  }

  return { positions: Float32Array.from(trianglePositions), normals: Float32Array.from(triangleNormals) }
}
