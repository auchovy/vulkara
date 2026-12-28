// PMT ISSUE [261228]: implicit equations (`x^2 + y^2 = 4`, `x^2 + y^2 + z^2 = 9`) have no `z = f(x, y)` form; the
// renderer extracts their zero set with marching squares over the shared domain and draws the segments as a line.
export type ContourPoint = {
  readonly u: number
  readonly v: number
}

export type ContourSegment = readonly [ContourPoint, ContourPoint]

// PMT ISSUE [261228]: corners of one cell in a fixed order: 0 = (0, 0), 1 = (1, 0), 2 = (1, 1), 3 = (0, 1). Each
// edge connects two corners: 0 bottom (0-1), 1 right (1-2), 2 top (2-3), 3 left (3-0). The 16-entry marching-squares
// table maps a sign mask (bit i set when corner i is positive) to the cut edges as (edgeA, edgeB) pairs.
const CASES: readonly (readonly (readonly [number, number])[])[] = [
  [],
  [[3, 0]],
  [[0, 1]],
  [[3, 1]],
  [[1, 2]],
  [[3, 0], [1, 2]],
  [[0, 2]],
  [[2, 3]],
  [[2, 3]],
  [[2, 0]],
  [[0, 1], [2, 3]],
  [[2, 1]],
  [[1, 3]],
  [[1, 0]],
  [[0, 3]],
  [],
]

const EDGE_CORNERS: readonly (readonly [number, number])[] = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 0],
]

// PMT ISSUE [261228]: interpolate a cell corner's (u, v) position on the unit grid.
const cornerPoint = (corner: number, u0: number, v0: number, uStep: number, vStep: number): ContourPoint => ({
  u: u0 + (corner === 1 || corner === 2 ? uStep : 0),
  v: v0 + (corner === 2 || corner === 3 ? vStep : 0),
})

// PMT ISSUE [261228]: interpolate the zero crossing along one cell edge from the two corner values.
function crossing(
  values: readonly number[],
  edge: number,
  u0: number,
  v0: number,
  uStep: number,
  vStep: number,
): ContourPoint {
  const [a, b] = EDGE_CORNERS[edge] ?? EDGE_CORNERS[0]!
  const va = values[a] ?? 0
  const vb = values[b] ?? 0
  const span = vb - va
  const t = span === 0 ? 0.5 : -va / span
  const first = cornerPoint(a, u0, v0, uStep, vStep)
  const second = cornerPoint(b, u0, v0, uStep, vStep)

  return { u: first.u + (second.u - first.u) * t, v: first.v + (second.v - first.v) * t }
}

// PMT ISSUE [261228]: marching squares over an nx-by-ny grid of `value(u, v)` on [uMin, uMax] x [vMin, vMax]. Cells
// whose corner samples are non-finite are skipped so poles do not join the curve.
export function contourSegments(
  uMin: number,
  uMax: number,
  vMin: number,
  vMax: number,
  nx: number,
  ny: number,
  value: (u: number, v: number) => number,
): readonly ContourSegment[] {
  const uStep = (uMax - uMin) / nx
  const vStep = (vMax - vMin) / ny
  const segments: ContourSegment[] = []

  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const u0 = uMin + i * uStep
      const v0 = vMin + j * vStep

      const values = [
        value(u0, v0),
        value(u0 + uStep, v0),
        value(u0 + uStep, v0 + vStep),
        value(u0, v0 + vStep),
      ]

      if (values.some((sample) => !Number.isFinite(sample))) continue
      let mask = 0

      for (let index = 0; index < 4; index++) {
        if ((values[index] ?? 0) > 0) mask |= 1 << index
      }

      if (mask === 0 || mask === 15) continue

      for (const [a, b] of CASES[mask] ?? []) {
        segments.push([
          crossing(values, a, u0, v0, uStep, vStep),
          crossing(values, b, u0, v0, uStep, vStep),
        ])
      }
    }
  }

  return segments
}
