// PMT ISSUE [261228]: every formula becomes one vertex buffer. An explicit graph, a two-axis implicit relation and a
// three-axis implicit relation all reduce to the same mesh (positions, normals, triangle indices); the scene renders
// that buffer whatever produced it, so a new formula kind only adds a way to derive vertices, never a render path.
import { clipGrid, signedPlane, surfacePoint, type PolyVertex, type SignedConstraint } from "./clip"
import { DOMAIN, type Plot3DEnvironment, type Plot3DForm } from "./engine"

// PMT ISSUE [261228]: a solid zero set is drawn as triangles; a curve (a zero set confined to one plane) is still
// vertex data, just with line segments instead of triangles.
export type PlotMesh = {
  readonly positions: Float32Array
  readonly normals: Float32Array
  readonly indices: Uint32Array
}

export type PlotSegments = {
  readonly positions: Float32Array
}

export type Derivation = {
  readonly mesh: PlotMesh | undefined
  readonly segments: PlotSegments | undefined
}

// PMT ISSUE [261228]: a single sample above this height is a pole (`1/(x-y)`), not geometry; it is dropped so one
// asymptote cannot stretch the camera.
export const SAMPLE_CAP = 100

// PMT ISSUE [261228]: 96 segments keep curved sheets visually smooth while staying cheap to rebuild on slider ticks.
const STEPS = 96

// PMT ISSUE [261228]: every explicit/zero-set formula is derived on the same shared domain `[-5, 5]^3`; the graph
// samples its two free axes, the isosurface walks all three.
const GRID_MIN = -DOMAIN

const GRID_STEP = (DOMAIN * 2) / STEPS

function constraintPlanes(
  form: Plot3DForm,
  environment: Plot3DEnvironment,
  axis: "x" | "y" | "z",
): readonly SignedConstraint[] {
  // PMT ISSUE [261228]: constraints live on the form itself; `surfaceConstraints` reads the same entries from the
  // legacy Surface view, so the unified form path reads `form.constraints` directly.
  return form.constraints.map((constraint) =>
    signedPlane((u, v) => {
      // PMT ISSUE [261228]: a restriction reads the full 3D point, so the parameter sample is lifted through the
      // graph's own axis before the constraint expression is evaluated.
      const [x, y, z] = surfacePoint(axis, u, v, 0)

      return environment.evaluateConstraint(constraint.expr, x, y, z) - environment.evaluateConstraint(constraint.bound, x, y, z)
    }, constraint.op),
  )
}

// PMT ISSUE [261228]: an explicit graph `axis = f(...)` derived into a vertex buffer. The parameter grid is clipped
// against the trailing `{...}` restrictions with `clipGrid` (whose cut vertices land on the restriction boundary),
// then each kept polygon corner becomes a 3D vertex with an analytic gradient normal.
function graphMesh(form: Plot3DForm, environment: Plot3DEnvironment): PlotMesh {
  const axis = form.graphAxis!
  const cells = clipGrid(GRID_MIN, GRID_MIN + GRID_STEP * STEPS, GRID_MIN, GRID_MIN + GRID_STEP * STEPS, STEPS, STEPS, constraintPlanes(form, environment, axis))
  const positions: number[] = []
  const normals: number[] = []
  const indices: number[] = []
  const lookup = new Map<string, number>()

  const heightAt = (u: number, v: number): number => environment.axisSurfaceAt(form.graphExpr!, axis, u, v)

  const addVertex = (vertex: PolyVertex): number | undefined => {
    const height = heightAt(vertex.u, vertex.v)

    if (!Number.isFinite(height) || Math.abs(height) > SAMPLE_CAP) return undefined
    // PMT ISSUE [261228]: clipped cells duplicate shared corners, so vertices are keyed by their parameter position;
    // reuse keeps the mesh welded and the index buffer small.
    const key = `${vertex.u.toFixed(6)},${vertex.v.toFixed(6)}`
    const existing = lookup.get(key)

    if (existing !== undefined) return existing
    const at = positions.length / 3

    // PMT ISSUE [261228]: the graph axis chooses which coordinate is the sampled height; the parameter pair fills
    // the two free axes in the same order `surfacePoint` uses.
    if (axis === "z") positions.push(vertex.u, vertex.v, height)
    else if (axis === "x") positions.push(height, vertex.u, vertex.v)
    else positions.push(vertex.u, height, vertex.v)

    const epsilon = 1e-3
    const du = (heightAt(vertex.u + epsilon, vertex.v) - heightAt(vertex.u - epsilon, vertex.v)) / (2 * epsilon)
    const dv = (heightAt(vertex.u, vertex.v + epsilon) - heightAt(vertex.u, vertex.v - epsilon)) / (2 * epsilon)
    const fu = Number.isFinite(du) ? du : 0
    const fv = Number.isFinite(dv) ? dv : 0
    // PMT ISSUE [261228]: the implicit surface's gradient for `axis = f(u, v)` has the unit component on the
    // output axis and the two partial derivatives negated on the free axes.
    let gx = -fu
    let gy = -fv
    let gz = 1

    if (axis === "x") {
      gx = 1
      gy = -fu
      gz = -fv
    }

    if (axis === "y") {
      gx = -fu
      gy = 1
      gz = -fv
    }

    const length = Math.hypot(gx, gy, gz) || 1

    normals.push(gx / length, gy / length, gz / length)
    lookup.set(key, at)

    return at
  }

  for (const polygon of cells) {
    const emitted: number[] = []

    for (const vertex of polygon) {
      const index = addVertex(vertex)

      if (index !== undefined) emitted.push(index)
    }

    for (let corner = 1; corner + 1 < emitted.length; corner++) {
      indices.push(emitted[0]!, emitted[corner]!, emitted[corner + 1]!)
    }
  }

  return { positions: new Float32Array(positions), normals: new Float32Array(normals), indices: new Uint32Array(indices) }
}

// PMT ISSUE [261228]: surface nets: one vertex per sign-crossing cell, one quad per crossing grid edge. The topology
// follows the grid edges, so the result is watertight and needs no lookup table.
function isosurface(
  steps: number,
  value: (x: number, y: number, z: number) => number,
): PlotMesh {
  const step = (DOMAIN * 2) / steps
  const sampleCount = steps + 1
  const index = (i: number, j: number, k: number): number => i + j * sampleCount + k * sampleCount * sampleCount
  const cellIndex = (i: number, j: number, k: number): number => i + j * steps + k * steps * steps
  const samples = new Float64Array(sampleCount * sampleCount * sampleCount)

  for (let k = 0; k < sampleCount; k++) {
    for (let j = 0; j < sampleCount; j++) {
      for (let i = 0; i < sampleCount; i++) {
        samples[index(i, j, k)] = value(-DOMAIN + i * step, -DOMAIN + j * step, -DOMAIN + k * step)
      }
    }
  }

  const cellVertex = new Int32Array(steps * steps * steps).fill(-1)
  const vertices: number[] = []

  const crossing = (
    i0: number,
    j0: number,
    k0: number,
    i1: number,
    j1: number,
    k1: number,
  ): readonly [number, number, number] | undefined => {
    const v0 = samples[index(i0, j0, k0)]!
    const v1 = samples[index(i1, j1, k1)]!

    if (!Number.isFinite(v0) || !Number.isFinite(v1) || (v0 < 0) === (v1 < 0)) return undefined
    const t = v0 / (v0 - v1)

    return [-DOMAIN + (i0 + (i1 - i0) * t) * step, -DOMAIN + (j0 + (j1 - j0) * t) * step, -DOMAIN + (k0 + (k1 - k0) * t) * step]
  }

  const corner = [
    [0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0],
    [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1],
  ] as const

  const cellEdges = [
    [0, 1], [2, 3], [4, 5], [6, 7],
    [0, 2], [1, 3], [4, 6], [5, 7],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ] as const

  for (let k = 0; k < steps; k++) {
    for (let j = 0; j < steps; j++) {
      for (let i = 0; i < steps; i++) {
        let sumX = 0
        let sumY = 0
        let sumZ = 0
        let count = 0

        for (const [a, b] of cellEdges) {
          const ca = corner[a]!
          const cb = corner[b]!
          const point = crossing(i + ca[0], j + ca[1], k + ca[2], i + cb[0], j + cb[1], k + cb[2])

          if (!point) continue
          sumX += point[0]
          sumY += point[1]
          sumZ += point[2]
          count++
        }

        if (count === 0) continue
        cellVertex[cellIndex(i, j, k)] = vertices.length / 3
        vertices.push(sumX / count, sumY / count, sumZ / count)
      }
    }
  }

  const positions = new Float32Array(vertices)
  const normals = new Float32Array(positions.length)
  const epsilon = step * 0.5

  for (let vertex = 0; vertex < positions.length / 3; vertex++) {
    const x = positions[vertex * 3]!
    const y = positions[vertex * 3 + 1]!
    const z = positions[vertex * 3 + 2]!
    const gx = value(x + epsilon, y, z) - value(x - epsilon, y, z)
    const gy = value(x, y + epsilon, z) - value(x, y - epsilon, z)
    const gz = value(x, y, z + epsilon) - value(x, y, z - epsilon)
    const length = Math.hypot(gx, gy, gz) || 1

    normals[vertex * 3] = gx / length
    normals[vertex * 3 + 1] = gy / length
    normals[vertex * 3 + 2] = gz / length
  }

  const indices: number[] = []
  // PMT ISSUE [261228]: one quad per sign-crossing grid edge, joining the four surrounding cell vertices; the
  // winding makes the normal point toward the positive side of the field.

  for (let k = 1; k < steps; k++) {
    for (let j = 1; j < steps; j++) {
      for (let i = 1; i < steps; i++) {
        const v0 = samples[index(i, j, k)]!

        const push = (a: number, b: number, c: number, d: number) => {
          if (a < 0 || b < 0 || c < 0 || d < 0) return
          indices.push(a, c, b, b, c, d)
        }

        if ((v0 < 0) !== (samples[index(i + 1, j, k)]! < 0)) {
          push(cellVertex[cellIndex(i, j, k)]!, cellVertex[cellIndex(i, j - 1, k)]!, cellVertex[cellIndex(i + 1, j - 1, k)]!, cellVertex[cellIndex(i + 1, j, k)]!)
        }

        if ((v0 < 0) !== (samples[index(i, j + 1, k)]! < 0)) {
          push(cellVertex[cellIndex(i, j, k)]!, cellVertex[cellIndex(i - 1, j, k)]!, cellVertex[cellIndex(i - 1, j + 1, k)]!, cellVertex[cellIndex(i, j + 1, k)]!)
        }

        if ((v0 < 0) !== (samples[index(i, j, k + 1)]! < 0)) {
          push(cellVertex[cellIndex(i, j, k)]!, cellVertex[cellIndex(i - 1, j, k)]!, cellVertex[cellIndex(i - 1, j, k + 1)]!, cellVertex[cellIndex(i, j, k + 1)]!)
        }
      }
    }
  }

  return { positions, normals, indices: new Uint32Array(indices) }
}

// PMT ISSUE [261228]: a two-axis zero set (a curve in one coordinate plane) derived with marching squares over the
// plane's two free axes. The result is still vertex data: pairs of segment endpoints in the plane's 3D orientation.
function planarCurve(
  plane: "xy" | "xz" | "yz",
  field: Plot3DForm["field"],
  environment: Plot3DEnvironment,
): PlotSegments {
  // PMT ISSUE [261228]: each plane places the (u, v) sample on its own free axes; `at` lifts a 2D parameter into
  // the 3D point the field reads and `map` turns it back into the plane's 3D orientation.
  const at = (u: number, v: number): number => {
    if (plane === "xy") return environment.evaluateConstraint(field, u, v, 0)

    if (plane === "xz") return environment.evaluateConstraint(field, u, 0, v)

    return environment.evaluateConstraint(field, 0, u, v)
  }

  const map = (u: number, v: number): readonly [number, number, number] => {
    if (plane === "xy") return [u, v, 0]

    if (plane === "xz") return [u, 0, v]

    return [0, u, v]
  }

  const points: number[] = []

  for (let j = 0; j < STEPS; j++) {
    for (let i = 0; i < STEPS; i++) {
      const u0 = -DOMAIN + i * GRID_STEP
      const v0 = -DOMAIN + j * GRID_STEP
      const u1 = u0 + GRID_STEP
      const v1 = v0 + GRID_STEP

      const corners = [
        [at(u0, v0), u0, v0],
        [at(u1, v0), u1, v0],
        [at(u1, v1), u1, v1],
        [at(u0, v1), u0, v1],
      ] as const

      const edge: [number, number][] = []

      for (let k = 0; k < 4; k++) {
        const [va, ua, va2] = corners[k]!
        const [vb, ub, vb2] = corners[(k + 1) % 4]!

        if (!Number.isFinite(va) || !Number.isFinite(vb) || (va < 0) === (vb < 0)) continue
        const t = va / (va - vb)

        edge.push([ua + (ub - ua) * t, va2 + (vb2 - va2) * t])
      }

      if (edge.length < 2) continue
      const first = map(edge[0]![0], edge[0]![1])
      const second = map(edge[1]![0], edge[1]![1])

      points.push(first[0], first[1], first[2], second[0], second[1], second[2])
    }
  }

  return { positions: new Float32Array(points) }
}

// PMT ISSUE [261228]: derive the drawable data for one formula from its field and free axes. This is the only place
// that decides how a formula becomes vertices: an explicit graph samples a grid, a two-axis zero set traces a plane
// curve, a three-axis zero set extracts an isosurface over the shared domain.
export function deriveForm(form: Plot3DForm, environment: Plot3DEnvironment): Derivation {
  if (form.graphAxis !== undefined && form.graphExpr !== undefined) {
    return { mesh: graphMesh(form, environment), segments: undefined }
  }

  const field = (x: number, y: number, z: number): number => environment.evaluateConstraint(form.field, x, y, z)

  if (form.variables.length === 3) return { mesh: isosurface(STEPS, field), segments: undefined }

  // PMT ISSUE [261228]: `plane` is `"xyz"` only for three-axis forms, which took the isosurface branch above; a
  // two-axis zero set is always confined to one of the three coordinate planes.
  return { mesh: undefined, segments: planarCurve(form.plane === "xyz" ? "xy" : (form.plane ?? "xy"), form.field, environment) }
}
