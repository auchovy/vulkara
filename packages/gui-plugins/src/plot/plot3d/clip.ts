// PMT ISSUE [261228]: clip a surface to its trailing `{...}` restrictions by cutting each parameter cell against the
// constraints. A sampled cell that lies fully inside keeps its corners; a clipped cell is cut in the parameter plane
// so the surface boundary follows the restriction exactly instead of snapping to the coarse grid.
import type { SurfaceAxis } from "./engine"

export type PolyVertex = {
  readonly u: number
  readonly v: number
}

// PMT ISSUE [261228]: the keep factor for a constraint at one parameter point; a constraint is kept when
// `factor(u, v) >= 0`.
export type SignedConstraint = {
  readonly factor: (u: number, v: number) => number
  // PMT ISSUE [261228]: project a parameter point onto this constraint's zero boundary, so a clipped edge vertex
  // lands exactly on the restriction instead of a linear interpolation that stops slightly inside the domain.
  readonly project?: (u: number, v: number) => PolyVertex
}

// PMT ISSUE [261228]: push a point onto the zero boundary of `evaluate(u, v) = 0` with a damped Newton step along
// its numerical gradient. This handles curved restrictions (`x^2 + y^2 <= r^2` and any other `{...}`) in the same
// way; a straight cut would land a few ulps inside and leave a gap on steep square-root graphs.
const projectToBoundary = (evaluate: (u: number, v: number) => number, u: number, v: number): PolyVertex => {
  const scale = Math.max(1, Math.abs(u), Math.abs(v))

  let cu = u
  let cv = v

  for (let iteration = 0; iteration < 12; iteration++) {
    const value = evaluate(cu, cv)

    if (!Number.isFinite(value) || Math.abs(value) < 1e-12) break
    const step = 1e-6 * scale
    const du = (evaluate(cu + step, cv) - evaluate(cu - step, cv)) / (2 * step)
    const dv = (evaluate(cu, cv + step) - evaluate(cu, cv - step)) / (2 * step)
    const slope = du * du + dv * dv

    if (!Number.isFinite(slope) || slope < 1e-18) break
    const offset = value / slope
    const nextU = cu - du * offset
    const nextV = cv - dv * offset

    if (!Number.isFinite(nextU) || !Number.isFinite(nextV)) break
    cu = nextU
    cv = nextV
  }

  return { u: cu, v: cv }
}

export const signedPlane = (
  evaluate: (u: number, v: number) => number,
  op: "<=" | ">=",
): SignedConstraint => ({
  // PMT ISSUE [261228]: `evaluate` is `expr - bound` for `<=` and `bound - expr` for `>=`; non-finite samples make the
  // point unsatisfiable, matching a clipped sample.
  factor: (u, v) => {
    const value = evaluate(u, v)

    if (!Number.isFinite(value)) return -1

    return op === "<=" ? -value : value
  },
  // PMT ISSUE [261228]: cut vertices are projected onto the true zero boundary, so a clipped edge lies exactly on the
  // restriction rather than the linear chord between the two grid corners.
  project: (u, v) => projectToBoundary(evaluate, u, v),
})

// PMT ISSUE [261228]: clip a convex polygon in the 2D parameter plane against one half-plane. Vertices are kept in
// order and insertions interpolate along the cut edge so the boundary lands on the constraint surface.
function clipPolygon(polygon: readonly PolyVertex[], constraint: SignedConstraint): readonly PolyVertex[] {
  const result: PolyVertex[] = []

  for (let index = 0; index < polygon.length; index++) {
    const current = polygon[index]!
    const next = polygon[(index + 1) % polygon.length]!
    const currentValue = constraint.factor(current.u, current.v)
    const nextValue = constraint.factor(next.u, next.v)
    const currentInside = currentValue >= 0
    const nextInside = nextValue >= 0

    if (currentInside) result.push(current)

    if (currentInside === nextInside) continue
    const span = currentValue - nextValue
    const t = span === 0 ? 0 : currentValue / span

    const cut = {
      u: current.u + (next.u - current.u) * t,
      v: current.v + (next.v - current.v) * t,
    }

    // PMT ISSUE [261228]: a linear cut only lands near the constraint boundary; projecting the cut point onto the
    // boundary keeps the clipped polygon's edge exactly on the restriction, so a domain edge like `sqrt(r^2-x^2-y^2)`
    // evaluates to zero there instead of leaving a ring gap.
    result.push(constraint.project ? constraint.project(cut.u, cut.v) : cut)
  }

  return result
}

// PMT ISSUE [261228]: shoelace area of a clipped parameter polygon; zero-area slivers come from a cut landing on a
// grid line and are discarded.
function polygonArea(polygon: readonly PolyVertex[]): number {
  let total = 0

  for (let index = 0; index < polygon.length; index++) {
    const current = polygon[index]!
    const next = polygon[(index + 1) % polygon.length]!

    total += current.u * next.v - next.u * current.v
  }

  return Math.abs(total) / 2
}

// PMT ISSUE [261228]: clip cells of an nx-by-ny grid on [uMin, uMax] x [vMin, vMax]. Each returned entry is the
// clipped polygon of one cell in parameter coordinates; cells entirely removed are omitted.
export function clipGrid(
  uMin: number,
  uMax: number,
  vMin: number,
  vMax: number,
  nx: number,
  ny: number,
  constraints: readonly SignedConstraint[],
): readonly (readonly PolyVertex[])[] {
  const uStep = (uMax - uMin) / nx
  const vStep = (vMax - vMin) / ny
  const cells: (readonly PolyVertex[])[] = []

  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      let polygon: readonly PolyVertex[] = [
        { u: uMin + i * uStep, v: vMin + j * vStep },
        { u: uMin + (i + 1) * uStep, v: vMin + j * vStep },
        { u: uMin + (i + 1) * uStep, v: vMin + (j + 1) * vStep },
        { u: uMin + i * uStep, v: vMin + (j + 1) * vStep },
      ]

      let removed = false

      for (const constraint of constraints) {
        const values = polygon.map((vertex) => constraint.factor(vertex.u, vertex.v))

        if (values.every((value) => value < 0)) {
          removed = true
          break
        }

        if (values.every((value) => value >= 0)) continue
        polygon = clipPolygon(polygon, constraint)

        if (polygon.length < 3) {
          removed = true
          break
        }
      }

      // PMT ISSUE [261228]: a restriction cutting exactly along a grid line leaves a zero-area polygon with repeated
      // vertices; drop those slivers instead of emitting degenerate triangles.
      if (!removed && polygon.length >= 3 && polygonArea(polygon) > 1e-9) cells.push(polygon)
    }
  }

  return cells
}

// PMT ISSUE [261228]: map a parameter point to its 3D position for a surface whose output is `axis`. On the bound
// axes the first/second parameter coordinates fill in x/y or x/z or y/z.
export function surfacePoint(
  axis: SurfaceAxis,
  u: number,
  v: number,
  height: number,
): readonly [number, number, number] {
  if (axis === "z") return [u, v, height]

  if (axis === "x") return [height, u, v]

  return [u, height, v]
}
