// PMT ISSUE [261225]: Three.js scene for the plot3d block. The engine stays pure; this module turns a parsed Plot3D
// into a Z-up scene with sampled lit surfaces, axes, grid, labels and space points, and owns orbit controls and GPU
// resource disposal.
import {
  AmbientLight,
  BackSide,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  DirectionalLight,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  WebGLRenderer,
  type IUniform,
  type Material,
} from "three"
import { OrbitControls } from "three/addons/controls/OrbitControls.js"
import { axisTicks, formatTick } from "../core/syntax"
import type { Expr } from "../core/expr"
import type { PlotPalette } from "../shared/palette"
import { clipGrid, signedPlane, surfacePoint, type PolyVertex, type SignedConstraint } from "./clip"
import { contourSegments } from "./contour"
import { compileConstrainedGraphGLSL, compileImplicitGLSL, IMPLICIT_VERTEX_SHADER, implicitFragmentShader } from "./implicit-shader"
import { isosurface } from "./marching-tetrahedra"
import {
  DOMAIN,
  isPointValue,
  type Implicit,
  type Plot3D,
  type Plot3DEnvironment,
  type Plot3DForm,
  type Surface,
  type SurfaceAxis,
} from "./engine"

// PMT ISSUE [261228]: an implicit equation's zero set is either a plane curve (`xy`, `xz`, `yz` two-variable) drawn as
// line segments, or a three-variable isosurface drawn as a ray-marched cube by the fragment shader.
type ImplicitCurveEntry = {
  readonly kind: "curve"
  readonly line: number
  readonly color: number
  readonly segments: readonly (readonly [readonly [number, number, number], readonly [number, number, number]])[]
}

type ImplicitSurfaceEntry = {
  readonly kind: "surface"
  readonly line: number
  readonly color: number
  // PMT ISSUE [261228]: compiled GLSL for the field; undefined falls back to the CPU surface-net mesh.
  readonly shader: ReturnType<typeof compileImplicitGLSL>
  // PMT ISSUE [261228]: current parameter values for the shader's `u_<name>` uniforms.
  readonly values: ReadonlyMap<string, number>
  readonly positions: Float32Array
  readonly normals: Float32Array
  // PMT ISSUE [261228]: typical field magnitude on the cube corners, used to pick the march step scale.
  readonly scale: number
}

type ImplicitEntry = ImplicitCurveEntry | ImplicitSurfaceEntry

export type Plot3DScene = {
  // PMT ISSUE [261225]: the 3D scene reads the shared PlotPalette, so it is not a second palette type to keep in sync.
  // `hidden` holds the one-based rows whose eye is off; those surfaces and points are skipped.
  update: (plot: Plot3D, environment: Plot3DEnvironment, palette: PlotPalette, hidden: ReadonlySet<number>) => void
  setSize: (width: number, height: number) => void
  zoom: (factor: number) => void
  reset: () => void
  dispose: () => void
}

// PMT ISSUE [261228]: 96 segments keep curved sheets visually smooth while staying cheap to rebuild on slider ticks.
const SURFACE_STEPS = 96

// PMT ISSUE [261225]: extreme samples (`1/(x-y)`, `e^{x y}`) are dropped above this height so one pole cannot swamp
// the automatic vertical range and the camera fit.
const SAMPLE_CAP = 100

// PMT ISSUE [261225]: the vertical range follows the 95th percentile of sampled heights, so a pole near an asymptote
// does not zoom the whole scene out to infinity.
const Z_PERCENTILE = 0.95

const FOV = 45

const INITIAL_AZIMUTH = -Math.PI / 3

const INITIAL_ELEVATION = Math.PI / 7

const INITIAL_DISTANCE = 19

type Rgb = readonly [number, number, number]

const FALLBACK_SERIES = ["#3b82f6", "#10b981", "#ef4444", "#f59e0b", "#06b6d4", "#9ca3af"]

const colorCache = new Map<string, Rgb | null>()

let colorProbe: CanvasRenderingContext2D | undefined

// PMT ISSUE [261225]: design tokens may resolve to modern CSS colour spaces such as oklch, which three's Color style
// parser does not read. Fast paths cover hex/rgb; anything else is rasterised on a 1x1 canvas and read back as sRGB.
function parseRgb(value: string): Rgb | undefined {
  const text = value.trim()
  const cached = colorCache.get(text)

  if (cached !== undefined) return cached ?? undefined
  const rgb = parseColorText(text)

  colorCache.set(text, rgb ?? null)

  return rgb
}

function parseColorText(text: string): Rgb | undefined {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(text)

  if (hex) {
    const digits = hex[1] ?? ""
    const size = digits.length <= 4 ? 1 : 2

    const read = (index: number) => {
      const chunk = digits.slice(index * size, (index + 1) * size)

      return size === 1 ? parseInt(chunk + chunk, 16) : parseInt(chunk, 16)
    }

    return [read(0), read(1), read(2)]
  }

  const functional = /^rgba?\(\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*[, ]\s*([\d.]+)/i.exec(text)

  if (functional) return [Number(functional[1]), Number(functional[2]), Number(functional[3])]
  colorProbe ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true }) ?? undefined
  const context = colorProbe

  if (!context) return undefined
  // A sentinel colour tells an unsupported value apart from a real all-black token.
  context.fillStyle = "#010203"
  context.fillStyle = text

  if (context.fillStyle === "#010203" && text.toLowerCase() !== "#010203" && text !== "rgb(1, 2, 3)") return undefined
  context.clearRect(0, 0, 1, 1)
  context.fillRect(0, 0, 1, 1)
  const data = context.getImageData(0, 0, 1, 1).data

  if (data[3] === 0) return undefined

  return [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0]
}

function toColor(value: string, fallback: string): Color {
  const rgb = parseRgb(value) ?? parseRgb(fallback) ?? ([59, 130, 246] as const)

  return new Color().setRGB(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, SRGBColorSpace)
}

// PMT ISSUE [261225]: read the series slots from the shared PlotPalette.
function seriesColor(palette: PlotPalette, index: number): Color {
  const fallback = FALLBACK_SERIES[index % FALLBACK_SERIES.length] ?? FALLBACK_SERIES[0] ?? "#3b82f6"
  const value = palette.series[index % Math.max(1, palette.series.length)] ?? fallback

  return toColor(value, fallback)
}

type LabelAsset = {
  readonly texture: CanvasTexture
  readonly aspect: number
}

// PMT ISSUE [261228]: playback repaints labels and axis ticks as the vertical range moves, so rasterise each
// text/colour/font once and reuse its texture instead of creating and disposing a canvas per frame.
function labelAsset(cache: Map<string, LabelAsset>, text: string, color: string, font: string): LabelAsset {
  const key = `${text}\u0000${color}\u0000${font}`
  const cached = cache.get(key)

  if (cached) return cached
  const dpr = Math.min(2, window.devicePixelRatio || 1)
  const fontSize = 36
  const family = font.trim() === "" || font.includes("var(") ? "monospace" : font
  const fontSpec = `600 ${fontSize}px ${family}`
  const measure = document.createElement("canvas").getContext("2d")

  if (measure) measure.font = fontSpec
  const textWidth = measure ? Math.ceil(measure.measureText(text).width) : fontSize
  const padding = 12
  const canvas = document.createElement("canvas")
  canvas.width = Math.max(16, Math.round((textWidth + padding * 2) * dpr))
  canvas.height = Math.round(fontSize * 1.4 * dpr)
  const context = canvas.getContext("2d")

  if (context) {
    context.scale(dpr, dpr)
    context.font = fontSpec
    context.fillStyle = color
    context.textAlign = "center"
    context.textBaseline = "middle"
    context.fillText(text, canvas.width / dpr / 2, canvas.height / dpr / 2)
  }

  const texture = new CanvasTexture(canvas)

  texture.colorSpace = SRGBColorSpace
  const asset = { texture, aspect: canvas.width / Math.max(1, canvas.height) }

  cache.set(key, asset)

  return asset
}

// PMT ISSUE [261225]: axis numbers and names are billboarded canvas sprites so they stay legible from every orbit angle.
function makeLabel(asset: LabelAsset, size: number): Sprite {
  const material = new SpriteMaterial({ map: asset.texture, transparent: true, depthTest: false, depthWrite: false })
  const sprite = new Sprite(material)

  sprite.scale.set(asset.aspect * size, size, 1)
  // PMT ISSUE [261225]: labels draw after the surfaces so axis numbers and point names never hide behind a sheet.
  sprite.renderOrder = 10

  return sprite
}

function disposeMaterial(material: Material | readonly Material[]): void {
  const list = Array.isArray(material) ? material : [material]

  // PMT ISSUE [261228]: label textures are cached and shared across sprites, so only the material is released here.
  for (const entry of list) entry.dispose()
}

function disposeGroup(group: Group): void {
  group.traverse((object) => {
    if (object instanceof Mesh || object instanceof LineSegments) {
      object.geometry.dispose()
      disposeMaterial(object.material)
    } else if (object instanceof Sprite) {
      disposeMaterial(object.material)
    }
  })
  group.clear()
}

type SurfaceSamples = {
  readonly axis: SurfaceAxis
  // PMT ISSUE [261228]: the expression being sampled, so clipped corner points can re-evaluate their height.
  readonly expr: Expr
  readonly count: number
  readonly uMin: number
  readonly uStep: number
  readonly vMin: number
  readonly vStep: number
  readonly heights: Float32Array
  readonly valid: Uint8Array
}

// PMT ISSUE [261225]: a surface samples the expression on the shared grid once; geometry building then filters
// samples against the fitted vertical range without re-evaluating the AST.
// PMT ISSUE [261228]: vertical surfaces (`x = f(y, z)`, `y = f(x, z)`) sample the two remaining axes; their z
// parameter spans the fitted vertical range so the surface reaches the full height of the plot.
function sampleSurface(
  expr: Expr,
  axis: SurfaceAxis,
  environment: Plot3DEnvironment,
  zMax = DOMAIN,
): SurfaceSamples {
  const count = SURFACE_STEPS + 1
  const uMin = -DOMAIN
  const uStep = (DOMAIN * 2) / SURFACE_STEPS
  const vMin = axis === "z" ? -DOMAIN : -zMax
  const vMax = axis === "z" ? DOMAIN : zMax
  const vStep = (vMax - vMin) / SURFACE_STEPS
  const heights = new Float32Array(count * count)
  const valid = new Uint8Array(count * count)

  for (let j = 0; j < count; j++) {
    const second = vMin + j * vStep

    for (let i = 0; i < count; i++) {
      const first = uMin + i * uStep
      const height = environment.axisSurfaceAt(expr, axis, first, second)
      const index = j * count + i

      if (Number.isFinite(height) && Math.abs(height) <= SAMPLE_CAP) {
        heights[index] = height
        valid[index] = 1
      }
    }
  }

  return { axis, expr, count, uMin, uStep, vMin, vStep, heights, valid }
}

// PMT ISSUE [261228]: playback used to dispose and rebuild every mesh, material and GPU buffer on each frame. Each
// surface now keeps one geometry and material for its lifetime, and an animation frame only rewrites the vertex and
// index buffers in place so Three.js keeps the WebGL buffers and shader program alive.
// PMT ISSUE [261228]: a restricted surface adds polygon-clipped vertices; the buffers grow on demand instead of
// assuming the fixed grid size. Grid surfaces still stay within the (SURFACE_STEPS+1)^2 vertices and 6*steps^2 indices.
const GRID_VERTEX_LIMIT = (SURFACE_STEPS + 1) * (SURFACE_STEPS + 1)

const GRID_INDEX_LIMIT = SURFACE_STEPS * SURFACE_STEPS * 6

type SurfaceEntry = {
  readonly line: number
  readonly surface: Surface
  readonly samples: SurfaceSamples
  readonly color: number
  // PMT ISSUE [261228]: clipped parameter cells for a restricted surface; undefined means the plain grid path.
  readonly cells: readonly (readonly PolyVertex[])[] | undefined
}

// PMT ISSUE [261228]: translate a surface's restrictions into signed half-planes over its `(u, v)` parameters.
// The restriction is a 2D region of the parameter plane; it must not depend on the graph height being finite, or a
// `sqrt` domain boundary turns the outside of a circle into an unsatisfiable `NaN` sample. The output axis is fixed
// to zero while the two bound axes carry the parameters, which is exactly the projection the restriction tests.
function surfacePlanes(surface: Surface, environment: Plot3DEnvironment): readonly SignedConstraint[] {
  return environment.surfaceConstraints(surface).map(([expr, op, bound]) =>
    signedPlane((u, v) => {
      const [x, y, z] = surfacePoint(surface.axis, u, v, 0)

      return environment.evaluateConstraint(expr, x, y, z) - environment.evaluateConstraint(bound, x, y, z)
    }, op),
  )
}

// PMT ISSUE [261228]: parameter cells kept by the restrictions, or undefined when the surface has none. Called once
// per frame so the clipped polygons feed both the vertex buffer and the kept-corner height fit.
function clipSurfaceCells(
  surface: Surface,
  samples: SurfaceSamples,
  environment: Plot3DEnvironment,
): readonly (readonly PolyVertex[])[] | undefined {
  const constraints = surfacePlanes(surface, environment)

  if (constraints.length === 0) return undefined

  return clipGrid(
    samples.uMin,
    samples.uMin + samples.uStep * SURFACE_STEPS,
    samples.vMin,
    samples.vMin + samples.vStep * SURFACE_STEPS,
    SURFACE_STEPS,
    SURFACE_STEPS,
    constraints,
  )
}

// PMT ISSUE [261228]: heights of the kept polygon corners, used to fit the vertical range from visible data only.
function clippedHeights(
  surface: Surface,
  cells: readonly (readonly PolyVertex[])[],
  environment: Plot3DEnvironment,
): number[] {
  const heights: number[] = []

  for (const polygon of cells) {
    for (const vertex of polygon) {
      const height = environment.axisSurfaceAt(surface.expr, surface.axis, vertex.u, vertex.v)

      if (Number.isFinite(height) && Math.abs(height) <= SAMPLE_CAP) heights.push(height)
    }
  }

  return heights
}

type SurfaceView = {
  readonly mesh: Mesh<BufferGeometry, MeshStandardMaterial>
  readonly geometry: BufferGeometry
  readonly material: MeshStandardMaterial
  position: BufferAttribute
  positions: Float32Array
  // PMT ISSUE [261228]: analytic gradient normals keep curved sheets smooth even where clipped polygons have
  // unshared vertices that `computeVertexNormals` would break into flat facets.
  normal: BufferAttribute
  normals: Float32Array
  indices: Uint32Array
  applied: Uint32Array
  index: BufferAttribute
  indexCount: number
}

function createSurfaceView(): SurfaceView {
  const positions = new Float32Array(GRID_VERTEX_LIMIT * 3)
  const normals = new Float32Array(GRID_VERTEX_LIMIT * 3)
  const indices = new Uint32Array(GRID_INDEX_LIMIT)
  const position = new BufferAttribute(positions, 3)
  const normal = new BufferAttribute(normals, 3)
  const applied = new Uint32Array(0)
  const index = new BufferAttribute(applied, 1)
  const geometry = new BufferGeometry()

  geometry.setAttribute("position", position)
  geometry.setAttribute("normal", normal)
  geometry.setIndex(index)
  const material = new MeshStandardMaterial({ side: DoubleSide, roughness: 0.82, metalness: 0 })
  const mesh = new Mesh(geometry, material)

  return { mesh, geometry, material, position, positions, normal, normals, indices, applied, index, indexCount: 0 }
}

// PMT ISSUE [261228]: grow a surface's vertex and index buffers when a clipped frame needs more room than the grid
// allocation, replacing the attributes once rather than reallocating on every playback tick.
function ensureSurfaceCapacity(
  view: SurfaceView,
  vertexCount: number,
  indexCount: number,
): void {
  let grew = false

  if (view.positions.length < vertexCount * 3) {
    let size = view.positions.length / 3 || GRID_VERTEX_LIMIT

    while (size < vertexCount) size *= 2
    view.positions = new Float32Array(size * 3)
    view.position = new BufferAttribute(view.positions, 3)
    view.geometry.setAttribute("position", view.position)
    view.normals = new Float32Array(size * 3)
    view.normal = new BufferAttribute(view.normals, 3)
    view.geometry.setAttribute("normal", view.normal)
    grew = true
  }

  if (view.indices.length < indexCount) {
    let size = view.indices.length || GRID_INDEX_LIMIT

    while (size < indexCount) size *= 2
    view.indices = new Uint32Array(size)
    grew = true
  }

  void grew
}

// PMT ISSUE [261228]: commit the frame's vertices and topology to the cached geometry. A playback frame normally
// keeps the same index list and skips replacing the index attribute, so only the position buffer uploads.
function commitSurfaceGeometry(view: SurfaceView, indexCount: number, color: Color): boolean {
  if (indexCount === 0) return false
  view.position.needsUpdate = true
  view.normal.needsUpdate = true

  const { indices } = view
  let indexChanged = indexCount !== view.indexCount

  if (!indexChanged) {
    for (let position = 0; position < indexCount; position++) {
      if (indices[position] === view.applied[position]) continue
      indexChanged = true
      break
    }
  }

  if (indexChanged) {
    view.applied = indices.slice(0, indexCount)
    view.index = new BufferAttribute(view.applied, 1)
    view.indexCount = indexCount
    view.geometry.setIndex(view.index)
  }

  view.geometry.computeBoundingSphere()
  view.material.color.copy(color)

  return true
}

// PMT ISSUE [261228]: fill the vertex buffer with clipped polygon vertices in the surface's parameter plane and emit
// one fan of triangles per cell. A clipped polygon can straddle a non-finite or out-of-range sample, so vertices that
// fail the height bounds are skipped instead of breaking the hull.
function updateClippedSurface(
  view: SurfaceView,
  samples: SurfaceSamples,
  zMax: number,
  color: Color,
  cells: readonly (readonly PolyVertex[])[],
  environment: Plot3DEnvironment,
): boolean {
  const { axis, expr } = samples
  const limit = axis === "z" ? zMax : DOMAIN
  let maxVertexCount = 0
  let maxIndexCount = 0

  // PMT ISSUE [261228]: size the cached buffers for the clipped polygons before writing into them.
  for (const polygon of cells) {
    maxVertexCount += polygon.length
    maxIndexCount += Math.max(0, polygon.length - 2) * 3
  }

  ensureSurfaceCapacity(view, maxVertexCount, maxIndexCount)
  const { positions, normals, indices } = view
  let vertexCount = 0
  let indexCount = 0

  for (const polygon of cells) {
    const kept: number[] = []

    for (const vertex of polygon) {
      const height = clampedHeight(environment, expr, axis, vertex, limit)

      if (height === undefined) continue
      const [x, y, z] = surfacePoint(axis, vertex.u, vertex.v, height)

      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue
      positions[vertexCount * 3] = x
      positions[vertexCount * 3 + 1] = y
      positions[vertexCount * 3 + 2] = z
      surfaceNormal(environment, expr, axis, vertex.u, vertex.v, height, normals, vertexCount * 3)
      vertexCount++
      kept.push(vertexCount - 1)
    }

    // PMT ISSUE [261228]: skipping every vertex of a clipped wall would leave a hole around the boundary circle. The
    // fan now indexes the kept vertices so dropping an interior outlier does not break the hull order.
    const emitted = kept.length

    for (let corner = 1; corner + 1 < emitted; corner++) {
      indices[indexCount++] = kept[0]!
      indices[indexCount++] = kept[corner]!
      indices[indexCount++] = kept[corner + 1]!
    }
  }

  return commitSurfaceGeometry(view, indexCount, color)
}

// PMT ISSUE [261228]: a clipped polygon corner was cut onto the restriction boundary by linear interpolation, so a
// radial term like `x^2 + y^2 <= r^2` can leave the corner a few ulps outside the domain where `sqrt` turns into NaN.
// Retry a short inward step along the parameter plane until the surface's height is finite again.
function clampedHeight(
  environment: Plot3DEnvironment,
  expr: Expr,
  axis: SurfaceAxis,
  vertex: PolyVertex,
  limit: number,
): number | undefined {
  const accepted = (height: number): boolean =>
    Number.isFinite(height) && Math.abs(height) <= SAMPLE_CAP && Math.abs(height) <= limit

  const height = environment.axisSurfaceAt(expr, axis, vertex.u, vertex.v)

  if (accepted(height)) return height

  const retries: readonly (readonly [number, number])[] = [[0.01, 0], [-0.01, 0], [0, 0.01], [0, -0.01]]

  for (const [du, dv] of retries) {
    const candidate = environment.axisSurfaceAt(expr, axis, vertex.u + du, vertex.v + dv)

    if (accepted(candidate)) return candidate
  }

  return undefined
}

// PMT ISSUE [261228]: analytic normal of a graph `axis = f(u, v)` from central-difference partials, oriented so a
// `z = f(x, y)` sheet faces +z while the opposite side of a vertical graph faces its positive axis.
function surfaceNormal(
  environment: Plot3DEnvironment,
  expr: Expr,
  axis: SurfaceAxis,
  u: number,
  v: number,
  height: number,
  out: Float32Array,
  offset: number,
): void {
  const step = 1e-3
  const du = (environment.axisSurfaceAt(expr, axis, u + step, v) - environment.axisSurfaceAt(expr, axis, u - step, v)) / (2 * step)
  const dv = (environment.axisSurfaceAt(expr, axis, u, v + step) - environment.axisSurfaceAt(expr, axis, u, v - step)) / (2 * step)
  const valid = Number.isFinite(du) && Number.isFinite(dv)
  const fu = valid ? du : 0
  const fv = valid ? dv : 0
  // PMT ISSUE [261228]: the gradient of `F = axis - f(u, v)` points along the positive output axis; map the two
  // partials onto that axis' world coordinates.
  let nx: number
  let ny: number
  let nz: number

  if (axis === "z") {
    nx = -fu
    ny = -fv
    nz = 1
  } else if (axis === "x") {
    nx = 1
    ny = -fu
    nz = -fv
  } else {
    nx = -fu
    ny = 1
    nz = -fv
  }

  const length = Math.hypot(nx, ny, nz) || 1

  out[offset] = nx / length
  out[offset + 1] = ny / length
  out[offset + 2] = nz / length
}

// PMT ISSUE [261225]: cells touching a non-finite, out-of-range or clipped corner are dropped, so poles and
// asymptotes leave holes instead of canvas-spanning spikes.
// PMT ISSUE [261228]: vertex positions map the sampled grid onto the output axis; a vertical surface clips its
// height to the horizontal domain the way a z surface clips to the fitted vertical range.
function updateSurfaceView(
  view: SurfaceView,
  samples: SurfaceSamples,
  zMax: number,
  color: Color,
  environment: Plot3DEnvironment,
): boolean {
  const { axis, expr, count, heights, valid, uMin, uStep, vMin, vStep } = samples
  const { positions, normals, indices } = view

  for (let j = 0; j < count; j++) {
    const second = vMin + j * vStep

    for (let i = 0; i < count; i++) {
      const first = uMin + i * uStep
      const index = j * count + i
      const height = valid[index] ? (heights[index] ?? 0) : 0

      if (axis === "z") {
        positions[index * 3] = first
        positions[index * 3 + 1] = second
        positions[index * 3 + 2] = height
      } else if (axis === "x") {
        positions[index * 3] = height
        positions[index * 3 + 1] = first
        positions[index * 3 + 2] = second
      } else {
        positions[index * 3] = first
        positions[index * 3 + 1] = height
        positions[index * 3 + 2] = second
      }

      surfaceNormal(environment, expr, axis, first, second, height, normals, index * 3)
    }
  }

  const limit = axis === "z" ? zMax : DOMAIN
  const inside = (index: number) => valid[index] !== 0 && Math.abs(heights[index] ?? 0) <= limit
  let indexCount = 0

  for (let j = 0; j < SURFACE_STEPS; j++) {
    for (let i = 0; i < SURFACE_STEPS; i++) {
      const a = j * count + i
      const b = a + 1
      const c = a + count
      const d = c + 1

      if (!inside(a) || !inside(b) || !inside(c) || !inside(d)) continue
      indices[indexCount++] = a
      indices[indexCount++] = c
      indices[indexCount++] = b
      indices[indexCount++] = b
      indices[indexCount++] = c
      indices[indexCount++] = d
    }
  }

  return commitSurfaceGeometry(view, indexCount, color)
}

// PMT ISSUE [261228]: an implicit curve reuses one LineSegments with a growable position buffer, so playback only
// uploads the new vertices instead of rebuilding the GPU line object.
function createImplicitCurveView(): ImplicitCurveView {
  const position = new BufferAttribute(new Float32Array(0), 3)
  const geometry = new BufferGeometry()

  geometry.setAttribute("position", position)
  const material = new LineBasicMaterial({ linewidth: 2 })
  const lines = new LineSegments(geometry, material)

  return { kind: "curve", object: lines, geometry, material, position }
}

// PMT ISSUE [261228]: a three-variable isosurface is drawn by ray-marching a cube that bounds the domain. The mesh
// starts with the CPU surface-net buffers so older drivers or uncompilable expressions still work; once a GLSL
// shader is available the fragment shader replaces those triangles entirely.
function createImplicitSurfaceView(): ImplicitSurfaceView {
  const positions = new BufferAttribute(new Float32Array(0), 3)
  const normals = new BufferAttribute(new Float32Array(0), 3)
  const geometry = new BufferGeometry()

  geometry.setAttribute("position", positions)
  geometry.setAttribute("normal", normals)
  const material = new MeshStandardMaterial({ roughness: 0.55, metalness: 0.05, side: DoubleSide })
  const mesh = new Mesh(geometry, material)

  // PMT ISSUE [261228]: the view owns both the fallback geometry/material and the ray-march cube, so dropping a row
  // (or leaving the block) releases the GPU resources of whichever path was active.
  const dispose = () => {
    geometry.dispose()
    material.dispose()
    mesh.geometry.dispose()
    mesh.material.dispose()
  }

  return { kind: "surface", object: mesh, geometry, material, positions, normals, shaderKey: "", marching: undefined, shader: undefined, dispose }
}

// PMT ISSUE [261228]: growable copy of `source` into a Float32Array attribute, returning the attribute so the caller
// can swap it in. Tighter growth keeps a huge equation from allocating an oversized buffer on first sight.
function fillAttribute(attribute: BufferAttribute, source: Float32Array, geometry: BufferGeometry, name: string): BufferAttribute {
  if (attribute.array.length < source.length) {
    let size = Math.max(source.length, 1024)

    while (size < source.length) size *= 2
    // PMT ISSUE [261228]: growing the buffer must copy the frame's data in and upload it; an empty grown attribute
    // leaves every triangle at the origin and collapses the computed bounding sphere.
    const grown = new BufferAttribute(new Float32Array(size), 3)

    grown.array.set(source)
    grown.needsUpdate = true
    geometry.setAttribute(name, grown)

    return grown
  }

  // SAFETY: every attribute here is created from a Float32Array and only replaced with another Float32Array.
  const target = attribute.array as Float32Array

  target.set(source)
  attribute.needsUpdate = true

  return attribute
}

// PMT ISSUE [261228]: swap an implicit surface between the ray-marched cube and the CPU triangle fallback. The cube
// material is created once per view and only its fragment shader is rebuilt when the equation's GLSL changes.
function updateImplicitSurfaceView(
  view: ImplicitSurfaceView,
  entry: ImplicitSurfaceEntry,
  color: Color,
  camera: PerspectiveCamera,
  keyLight: DirectionalLight,
  fillLight: DirectionalLight,
): boolean {
  // PMT ISSUE [261228]: a compiled shader replaces the CPU mesh: the cube's faces are ray-marched in the fragment
  // shader, so the mesh keeps only the cube geometry and no triangle buffers.
  if (entry.shader) {
    const shaderKey = `${entry.shader.uniforms.join(",")}\u0000${entry.shader.glsl}`

    if (view.shaderKey !== shaderKey) {
      const uniforms = {
        u_camera: { value: camera.position },
        u_keyDir: { value: keyLight.position.clone().normalize() },
        u_fillDir: { value: fillLight.position.clone().normalize() },
        u_color: { value: new Color() },
        u_step: { value: entry.scale },
      } satisfies Record<string, IUniform>

      for (const name of entry.shader.uniforms) {
        // PMT ISSUE [261228]: parameter uniforms are added beside the fixed ones; a dict cast keeps the fixed keys
        // typed by inference.
        Object.assign(uniforms, { [`u_${name}`]: { value: 0 } })
      }

      const next = new ShaderMaterial({
        uniforms,
        vertexShader: IMPLICIT_VERTEX_SHADER,
        fragmentShader: implicitFragmentShader(entry.shader),
        side: BackSide,
        depthTest: true,
        depthWrite: true,
        toneMapped: false,
      })

      // PMT ISSUE [261228]: replacing a previous ray-march material releases its program; the CPU fallback material
      // stays alive because the user may edit the expression back to an uncompilable form.
      view.shader?.dispose()
      view.shader = next
      view.marching ??= new BoxGeometry(DOMAIN * 2, DOMAIN * 2, DOMAIN * 2)
      view.object.geometry = view.marching
      view.object.material = next
      view.object.visible = true
      view.shaderKey = shaderKey
      view.object.geometry.computeBoundingSphere()
    }

    view.shader!.uniforms.u_color!.value = color
    view.shader!.uniforms.u_camera!.value = camera.position
    view.shader!.uniforms.u_step!.value = entry.scale

    for (const name of entry.shader.uniforms) {
      const uniform = view.shader!.uniforms[`u_${name}`]

      if (uniform) uniform.value = entry.values.get(name) ?? 0
    }

    return true
  }

  // PMT ISSUE [261228]: fallback for expressions the shader cannot compile: restore the CPU triangle mesh.
  if (view.shaderKey !== "") {
    view.shaderKey = ""
    view.shader?.dispose()
    view.shader = undefined
    view.object.material = view.material
    view.object.geometry = view.geometry
  }

  if (entry.positions.length === 0) return false
  view.positions = fillAttribute(view.positions, entry.positions, view.geometry, "position")
  view.normals = fillAttribute(view.normals, entry.normals, view.geometry, "normal")
  view.geometry.setDrawRange(0, entry.positions.length / 3)
  view.geometry.computeBoundingSphere()
  view.material.color.copy(color)

  return true
}

// PMT ISSUE [261228]: release an implicit view's GPU resources; curves dispose their line geometry/material, surfaces
// dispose whichever of the ray-march cube or CPU fallback mesh is active.
function disposeImplicitView(view: ImplicitView): void {
  if (view.kind === "curve") {
    view.geometry.dispose()
    view.material.dispose()

    return
  }

  view.dispose()
}

// PMT ISSUE [261228]: upload the curve's line segments; same growable buffer trick as surfaces.
function updateImplicitCurveView(view: ImplicitCurveView, segments: readonly (readonly [readonly [number, number, number], readonly [number, number, number]])[], color: Color): boolean {
  if (segments.length === 0) return false
  const needed = segments.length * 2 * 3

  if (view.position.array.length < needed) {
    let size = Math.max(needed, 2048)

    while (size < needed) size *= 2
    view.position = new BufferAttribute(new Float32Array(size), 3)
    view.geometry.setAttribute("position", view.position)
  }

  // SAFETY: createImplicitCurveView builds the attribute from Float32Array and this function only swaps it for a
  // fresh Float32Array, so the typed-array view is always safe.
  const array = view.position.array as Float32Array
  let cursor = 0

  for (const [first, second] of segments) {
    array[cursor++] = first[0]
    array[cursor++] = first[1]
    array[cursor++] = first[2]
    array[cursor++] = second[0]
    array[cursor++] = second[1]
    array[cursor++] = second[2]
  }

  view.geometry.setDrawRange(0, segments.length * 2)
  view.position.needsUpdate = true
  view.geometry.computeBoundingSphere()
  view.material.color.copy(color)

  return true
}

type EvaluatedPoint = {
  readonly line: number
  readonly x: number
  readonly y: number
  readonly z: number
  readonly name: string | undefined
  readonly color: number
}

type PointView = {
  readonly dot: Mesh<SphereGeometry, MeshStandardMaterial>
  readonly material: MeshStandardMaterial
  label: Sprite | undefined
  labelKey: string | undefined
  labelAspect: number
}

// PMT ISSUE [261228]: an implicit equation reuses its GPU object across playback ticks. A plane curve keeps one
// LineSegments with a growable position buffer; a three-variable isosurface keeps one Mesh with growable buffers.
type ImplicitCurveView = {
  readonly kind: "curve"
  readonly object: LineSegments<BufferGeometry, LineBasicMaterial>
  geometry: BufferGeometry
  material: LineBasicMaterial
  position: BufferAttribute
}

type ImplicitSurfaceView = {
  readonly kind: "surface"
  // PMT ISSUE [261228]: the material is swapped between the ray-march ShaderMaterial and the CPU fallback mesh, so it
  // is typed by its common three.js base instead of the standard material alone.
  object: Mesh<BufferGeometry, Material>
  geometry: BufferGeometry
  material: MeshStandardMaterial
  positions: BufferAttribute
  normals: BufferAttribute
  // PMT ISSUE [261228]: key of the currently bound ray-march shader; empty when the CPU mesh is active.
  shaderKey: string
  // PMT ISSUE [261228]: shared domain cube for the ray-march mesh, reused across shader swaps and restored when
  // switching back to the CPU path.
  marching: BoxGeometry | undefined
  // PMT ISSUE [261228]: active ray-march material while the shader path is in use; undefined on the CPU fallback.
  shader: ShaderMaterial | undefined
  dispose: () => void
}

type ImplicitView = ImplicitCurveView | ImplicitSurfaceView

// PMT ISSUE [261228]: map a point on an implicit equation's parameter plane to its 3D position. A two-variable
// equation lives in the plane through the origin (`z = 0`, `y = 0` or `x = 0`); a three-variable one is an
// isosurface over all of space and never uses this projection.
function implicitPoint(
  plane: Implicit["plane"],
  u: number,
  v: number,
): readonly [number, number, number] {
  if (plane === "xz") return [u, 0, v]

  if (plane === "yz") return [0, u, v]

  return [u, v, 0]
}

// PMT ISSUE [261228]: sample a two-variable implicit equation's expression over its plane axes and map its zero
// crossings into 3D line segments.
function implicitCurve(
  equation: Plot3DForm,
  environment: Plot3DEnvironment,
): readonly (readonly [readonly [number, number, number], readonly [number, number, number]])[] {
  const plane = equation.plane ?? "xy"

  const grid = contourSegments(-DOMAIN, DOMAIN, -DOMAIN, DOMAIN, SURFACE_STEPS, SURFACE_STEPS, (u, v) =>
    environment.evaluateConstraint(equation.field, ...implicitPoint(plane, u, v)),
  )

  return grid.map(([a, b]) => [implicitPoint(plane, a.u, a.v), implicitPoint(plane, b.u, b.v)])
}

// PMT ISSUE [261228]: a constrained explicit graph is rendered through the same continuous zero-set path as an
// implicit equation. This removes the chord approximation of parameter-plane clipping at steep `sqrt` boundaries.
function constrainedGraphSurface(
  surface: Surface,
  environment: Plot3DEnvironment,
  userFunctions: Plot3D["userFunctions"],
): ImplicitSurfaceEntry | undefined {
  const shader = compileConstrainedGraphGLSL(surface.axis, surface.expr, surface.constraints, userFunctions)

  if (!shader) return undefined
  const evaluate = (x: number, y: number, z: number): number => environment.evaluateConstraint(surface.field, x, y, z)

  const corners = [-DOMAIN, DOMAIN].flatMap((x) =>
    [-DOMAIN, DOMAIN].flatMap((y) => [-DOMAIN, DOMAIN].map((z) => Math.abs(evaluate(x, y, z)))),
  )

  const scale = corners.filter((value) => Number.isFinite(value)).reduce((max, value) => Math.max(max, value), 1)
  const values = new Map<string, number>()

  for (const name of shader.uniforms) values.set(name, environment.number(name))

  const empty = new Float32Array(0)

  return { kind: "surface", line: surface.line, color: surface.color, shader, values, positions: empty, normals: empty, scale }
}

// PMT ISSUE [261228]: a three-variable implicit equation (`x^2 + y^2 + z^2 = 4`) is an isosurface. Its expression
// compiles to a GLSL ray-marching shader; expressions the shader cannot compile fall back to CPU surface nets over
// the shared domain. The corner samples give the field magnitude that scales the shader's march step.
function implicitSurface(
  equation: Plot3DForm,
  environment: Plot3DEnvironment,

  userFunctions: Plot3D["userFunctions"],
): ImplicitSurfaceEntry {
  const evaluate = (x: number, y: number, z: number): number => environment.evaluateConstraint(equation.field, x, y, z)

  const shader = compileImplicitGLSL(equation.field, userFunctions)

  const corners = [-DOMAIN, DOMAIN].flatMap((x) =>
    [-DOMAIN, DOMAIN].flatMap((y) => [-DOMAIN, DOMAIN].map((z) => Math.abs(evaluate(x, y, z)))),
  )

  const scale = corners.filter((value) => Number.isFinite(value)).reduce((max, value) => Math.max(max, value), 1)
  const values = new Map<string, number>()

  for (const name of shader?.uniforms ?? []) values.set(name, environment.number(name))

  const empty = new Float32Array(0)

  if (shader) {
    return { kind: "surface", line: equation.line, color: equation.color, shader, values, positions: empty, normals: empty, scale }
  }

  const { positions, normals } = isosurface(-DOMAIN, DOMAIN, SURFACE_STEPS, evaluate)

  return { kind: "surface", line: equation.line, color: equation.color, shader, values, positions, normals, scale }
}


export function createPlot3DScene(canvas: HTMLCanvasElement): Plot3DScene {
  // PMT ISSUE [261228]: request the discrete GPU on dual-GPU machines instead of letting the browser pick the low-power
  // adapter; playback redraws every frame, so the stronger GPU matters.
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" })

  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
  const scene = new Scene()
  const camera = new PerspectiveCamera(FOV, 1, 0.1, 2000)
  const cosElevation = Math.cos(INITIAL_ELEVATION)

  // PMT ISSUE [261225]: math plots put z up, so the orbit controls' pole follows z instead of three's default y.
  camera.up.set(0, 0, 1)
  camera.position.set(
    INITIAL_DISTANCE * cosElevation * Math.cos(INITIAL_AZIMUTH),
    INITIAL_DISTANCE * cosElevation * Math.sin(INITIAL_AZIMUTH),
    INITIAL_DISTANCE * Math.sin(INITIAL_ELEVATION),
  )

  const controls = new OrbitControls(camera, canvas)

  controls.enableDamping = false
  controls.target.set(0, 0, 0)

  scene.add(new AmbientLight(0xffffff, 1.5))
  const keyLight = new DirectionalLight(0xffffff, 2)
  const fillLight = new DirectionalLight(0xffffff, 0.8)

  keyLight.position.set(8, -10, 14)
  fillLight.position.set(-10, 8, 6)
  scene.add(keyLight, fillLight)

  const frameGroup = new Group()
  const dataGroup = new Group()

  scene.add(frameGroup, dataGroup)

  // PMT ISSUE [261228]: cached render resources that survive each frame; maps are keyed by source line so edits reuse
  // the same mesh and only add or drop what changed.
  const labelCache = new Map<string, LabelAsset>()
  const surfaceViews = new Map<number, SurfaceView>()
  const implicitViews = new Map<number, ImplicitView>()
  const pointViews = new Map<number, PointView>()
  const dotGeometry = new SphereGeometry(1, 16, 12)

  let frameId = 0
  let fitDistance = INITIAL_DISTANCE
  let manualZoom = false
  let frameKey = ""
  let paletteKey = ""
  // PMT ISSUE [261225]: remember the last backing-store size so a repeated resize callback does not clear the canvas.
  let viewWidth = 0
  let viewHeight = 0

  const render = () => {
    frameId = 0
    renderer.render(scene, camera)
  }

  const requestRender = () => {
    if (frameId !== 0) return
    frameId = requestAnimationFrame(render)
  }

  controls.addEventListener("change", requestRender)

  // PMT ISSUE [261225]: orbit drags reuse the 2D graph's grabbing cursor attribute so both panes feel the same.
  const startOrbit = () => canvas.setAttribute("data-dragging", "")

  const endOrbit = () => canvas.removeAttribute("data-dragging")

  controls.addEventListener("start", startOrbit)
  controls.addEventListener("end", endOrbit)

  // PMT ISSUE [261225]: wheel and button zooms take over from automatic fitting until the user resets the view.
  const markManualZoom = () => {
    manualZoom = true
  }

  canvas.addEventListener("wheel", markManualZoom, { passive: true })

  // PMT ISSUE [261225]: frame geometry is rebuilt with the shared palette colours.
  const rebuildFrame = (palette: PlotPalette, zMax: number) => {
    disposeGroup(frameGroup)
    const gridPositions: number[] = []

    for (let value = -DOMAIN; value <= DOMAIN; value++) {
      if (value === 0) continue
      gridPositions.push(-DOMAIN, value, 0, DOMAIN, value, 0, value, -DOMAIN, 0, value, DOMAIN, 0)
    }

    const gridGeometry = new BufferGeometry()

    gridGeometry.setAttribute("position", new Float32BufferAttribute(gridPositions, 3))
    frameGroup.add(
      new LineSegments(
        gridGeometry,
        new LineBasicMaterial({ color: toColor(palette.grid, "#9ca3af"), transparent: true, opacity: 0.55 }),
      ),
    )

    const horizontalTicks = axisTicks(-DOMAIN, DOMAIN, 5)
    const verticalTicks = axisTicks(-zMax, zMax, 5)

    const axisPositions = [
      -DOMAIN, 0, 0, DOMAIN, 0, 0,
      0, -DOMAIN, 0, 0, DOMAIN, 0,
      0, 0, -zMax, 0, 0, zMax,
    ]

    for (const value of horizontalTicks) {
      if (value === 0) continue
      axisPositions.push(value, -0.08, 0, value, 0.08, 0, -0.08, value, 0, 0.08, value, 0)
    }

    for (const value of verticalTicks) {
      if (value === 0) continue
      axisPositions.push(-0.08, 0, value, 0.08, 0, value)
    }

    const axisGeometry = new BufferGeometry()

    axisGeometry.setAttribute("position", new Float32BufferAttribute(axisPositions, 3))
    frameGroup.add(
      new LineSegments(
        axisGeometry,
        new LineBasicMaterial({ color: toColor(palette.axis, "#6b7280"), transparent: true, opacity: 0.85 }),
      ),
    )

    // PMT ISSUE [261225]: label world sizes follow the fitted camera distance so tick numbers stay readable at any
    // vertical range instead of shrinking when the surface is tall.
    const tickSize = fitDistance * 0.03
    const nameSize = fitDistance * 0.05
    const font = palette.font

    const addLabel = (text: string, x: number, y: number, z: number, size: number) => {
      const label = makeLabel(labelAsset(labelCache, text, palette.tick, font), size)

      label.position.set(x, y, z)
      frameGroup.add(label)
    }

    // PMT ISSUE [261225]: tick numbers sit one label-width outside their axis so they never sit on the grid lines.
    const labelGap = tickSize * 1.35

    for (const value of horizontalTicks) {
      if (value === 0) continue
      const label = formatTick(value)

      addLabel(label, value, -labelGap, 0, tickSize)
      addLabel(label, labelGap, value, 0, tickSize)
    }

    for (const value of verticalTicks) {
      if (value === 0) continue
      addLabel(formatTick(value), labelGap, 0, value, tickSize)
    }

    addLabel("x", DOMAIN + nameSize * 1.1, 0, 0, nameSize)
    addLabel("y", 0, DOMAIN + nameSize * 1.1, 0, nameSize)
    addLabel("z", 0, 0, zMax + nameSize * 1.1, nameSize)
  }

  const removePointLabel = (view: PointView) => {
    if (!view.label) return
    dataGroup.remove(view.label)
    disposeMaterial(view.label.material)
    view.label = undefined
    view.labelKey = undefined
  }

  // PMT ISSUE [261228]: keep the data meshes alive across updates and only patch buffer contents, so playback does
  // not destroy and recreate WebGL resources every frame.
  const updateData = (
    samples: readonly SurfaceEntry[],
    implicits: readonly ImplicitEntry[],
    points: readonly EvaluatedPoint[],
    zMax: number,
    palette: PlotPalette,
    environment: Plot3DEnvironment,
  ) => {
    const activeSurfaces = new Set<number>()

    for (const entry of samples) {
      activeSurfaces.add(entry.line)
      let view = surfaceViews.get(entry.line)

      if (!view) {
        view = createSurfaceView()
        surfaceViews.set(entry.line, view)
        dataGroup.add(view.mesh)
      }

      // PMT ISSUE [261228]: a restricted surface clips its parameter cells against its bounds and refits the fitted
      // vertical range from only the kept corner heights, so one hidden/clipped face cannot stretch the camera.
      const color = seriesColor(palette, entry.color)

      if (entry.cells === undefined) {
        view.mesh.visible = updateSurfaceView(view, entry.samples, zMax, color, environment)

        continue
      }

      view.mesh.visible = updateClippedSurface(view, entry.samples, zMax, color, entry.cells, environment)
    }

    for (const [line, view] of surfaceViews) {
      if (activeSurfaces.has(line)) continue
      dataGroup.remove(view.mesh)
      view.geometry.dispose()
      view.material.dispose()
      surfaceViews.delete(line)
    }

    const activeImplicits = new Set<number>()

    for (const entry of implicits) {
      activeImplicits.add(entry.line)
      let view = implicitViews.get(entry.line)
      const color = seriesColor(palette, entry.color)

      // PMT ISSUE [261228]: the same line can switch between curve and isosurface as the user edits, so a view whose
      // kind no longer matches is replaced instead of mis-updated.
      if (view && view.kind !== entry.kind) {
        dataGroup.remove(view.object)
        disposeImplicitView(view)
        implicitViews.delete(entry.line)
        view = undefined
      }

      if (!view) {
        view = entry.kind === "surface" ? createImplicitSurfaceView() : createImplicitCurveView()
        implicitViews.set(entry.line, view)
        dataGroup.add(view.object)
      }

      if (entry.kind === "surface" && view.kind === "surface") {
        view.object.visible = updateImplicitSurfaceView(view, entry, color, camera, keyLight, fillLight)
      } else if (entry.kind === "curve" && view.kind === "curve") {
        view.object.visible = updateImplicitCurveView(view, entry.segments, color)
      }
    }

    for (const [line, view] of implicitViews) {
      if (activeImplicits.has(line)) continue
      dataGroup.remove(view.object)
      disposeImplicitView(view)
      implicitViews.delete(line)
    }

    const radius = fitDistance * 0.006
    const labelSize = fitDistance * 0.035
    const activePoints = new Set<number>()

    for (const point of points) {
      activePoints.add(point.line)
      let view = pointViews.get(point.line)

      if (!view) {
        const material = new MeshStandardMaterial({ roughness: 0.5, metalness: 0 })

        view = {
          dot: new Mesh(dotGeometry, material),
          material,
          label: undefined,
          labelKey: undefined,
          labelAspect: 1,
        }
        pointViews.set(point.line, view)
        dataGroup.add(view.dot)
      }

      view.dot.position.set(point.x, point.y, point.z)
      view.dot.scale.setScalar(radius)
      view.material.color.copy(seriesColor(palette, point.color))

      if (!point.name) {
        removePointLabel(view)
        continue
      }

      const labelKey = `${point.name}\u0000${palette.tick}\u0000${palette.font}`

      if (view.labelKey !== labelKey || !view.label) {
        removePointLabel(view)
        const asset = labelAsset(labelCache, point.name, palette.tick, palette.font)
        const label = makeLabel(asset, labelSize)

        view.label = label
        view.labelKey = labelKey
        view.labelAspect = asset.aspect
        dataGroup.add(label)
      }

      view.label?.position.set(point.x, point.y, point.z + labelSize * 0.9)
      view.label?.scale.set(view.labelAspect * labelSize, labelSize, 1)
    }

    for (const [line, view] of pointViews) {
      if (activePoints.has(line)) continue
      dataGroup.remove(view.dot)
      view.material.dispose()
      removePointLabel(view)
      pointViews.delete(line)
    }
  }

  // PMT ISSUE [261225]: the fitted distance frames the whole [-5, 5] x [-5, 5] x [-zMax, zMax] box, so tall surfaces
  // such as `z = x^2 + y^2` fit without clipping and flat ones are not lost in empty space.
  const fitCamera = (zMax: number) => {
    const radius = Math.hypot(DOMAIN, DOMAIN, zMax)
    // PMT ISSUE [261225]: framing a sphere in a perspective frustum needs its angular *sine*; tan left the corners
    // of tall boxes clipped.
    const distance = (radius / Math.sin((FOV * Math.PI) / 360)) * 1.04

    fitDistance = distance
    controls.minDistance = distance * 0.25
    controls.maxDistance = distance * 4

    if (manualZoom) return
    const offset = camera.position.clone().sub(controls.target)

    if (offset.lengthSq() < 1e-6) {
      offset.set(
        cosElevation * Math.cos(INITIAL_AZIMUTH),
        cosElevation * Math.sin(INITIAL_AZIMUTH),
        Math.sin(INITIAL_ELEVATION),
      )
    }

    offset.setLength(distance)
    camera.position.copy(controls.target).add(offset)
    controls.update()
  }

  const paletteSignature = (palette: PlotPalette) =>
    [palette.series.join("|"), palette.grid, palette.axis, palette.tick, palette.background, palette.font].join(
      "\u0000",
    )

  const fitZ = (values: readonly number[]): number => {
    if (values.length === 0) return DOMAIN
    const sorted = values.map(Math.abs).sort((a, b) => a - b)
    const picked = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * Z_PERCENTILE))] ?? DOMAIN

    return Math.min(SAMPLE_CAP, Math.max(DOMAIN, picked * 1.1))
  }

  const update: Plot3DScene["update"] = (plot, environment, palette, hidden) => {
    // PMT ISSUE [261225]: hidden rows are excluded before sampling and fitting, so a hidden surface does not stretch
    // the vertical range and its points cannot be seen or dragged.
    // PMT ISSUE [261228]: z surfaces are sampled first because they fit the vertical range that vertical surfaces
    // then fill along z; vertical surfaces never push the z range themselves.
    const visible = plot.surfaces.filter((surface) => !hidden.has(surface.line))
    // PMT ISSUE [261228]: a constrained graph is drawn by the continuous zero-set shader, not the parameter-plane
    // chord mesh; only unrestricted graphs keep the sampled grid path.

    const constrained = visible
      .map((surface) => ({ surface, entry: surface.constraints.length > 0 ? constrainedGraphSurface(surface, environment, plot.userFunctions) : undefined }))
      .filter((pair): pair is { readonly surface: Surface; readonly entry: ImplicitSurfaceEntry } => pair.entry !== undefined)

    const constrainedLines = new Set(constrained.map((pair) => pair.surface.line))
    const meshSurfaces = visible.filter((surface) => !constrainedLines.has(surface.line))

    const stacked = meshSurfaces
      .filter((surface) => surface.axis === "z")
      .map((surface) => {
        const samples = sampleSurface(surface.expr, surface.axis, environment)

        return {
          line: surface.line,
          surface,
          samples,
          color: surface.color,
          cells: clipSurfaceCells(surface, samples, environment),
        }
      })

    const evaluatedPoints: EvaluatedPoint[] = []

    for (const point of plot.points.filter((entry) => !hidden.has(entry.line))) {
      const value = environment.value(point.expr)

      if (!isPointValue(value) || value.coords.length !== 3) continue
      const [x, y, z] = value.coords

      if (x === undefined || y === undefined || z === undefined) continue

      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue
      evaluatedPoints.push({ line: point.line, x, y, z, name: point.name, color: point.color })
    }

    const heights: number[] = []

    for (const entry of stacked) {
      if (entry.cells) {
        heights.push(...clippedHeights(entry.surface, entry.cells, environment))

        continue
      }

      for (let index = 0; index < entry.samples.heights.length; index++) {
        if (entry.samples.valid[index]) heights.push(entry.samples.heights[index] ?? 0)
      }
    }

    for (const point of evaluatedPoints) heights.push(point.z)
    const zMax = fitZ(heights)

    // PMT ISSUE [261228]: vertical surfaces sample after the z range is fitted, so they span the full z axis.
    const samples = [
      ...stacked,
      ...meshSurfaces
        .filter((surface) => surface.axis !== "z")
        .map((surface) => {
          const samples = sampleSurface(surface.expr, surface.axis, environment, zMax)

          return {
            line: surface.line,
            surface,
            samples,
            color: surface.color,
            cells: clipSurfaceCells(surface, samples, environment),
          }
        }),
    ]

    // PMT ISSUE [261228]: every non-graph form is a zero set of its field. Two-axis fields draw as plane curves and
    // three-axis fields as ray-marched isosurfaces, so the renderer has one formula pipeline instead of a separate
    // implicit branch per shape.
    const implicitEntries: readonly ImplicitEntry[] = [
      ...constrained.map((pair) => pair.entry),
      ...plot.forms
        .filter((form) => form.graphAxis === undefined && !hidden.has(form.line))
        .map((form): ImplicitEntry => {
          if (form.variables.length === 3) return implicitSurface(form, environment, plot.userFunctions)

          return { kind: "curve", line: form.line, color: form.color, segments: implicitCurve(form, environment) }
        }),
    ]

    for (const entry of implicitEntries) {
      if (entry.kind !== "curve") continue

      for (const [, second] of entry.segments) heights.push(second[2])
    }

    const nextPaletteKey = paletteSignature(palette)

    if (nextPaletteKey !== paletteKey) {
      paletteKey = nextPaletteKey
      frameKey = ""
    }

    fitCamera(zMax)
    const nextFrameKey = `${paletteKey}\u0000${zMax}`

    if (nextFrameKey !== frameKey) {
      frameKey = nextFrameKey
      rebuildFrame(palette, zMax)
    }

    updateData(
      samples,
      implicitEntries,
      evaluatedPoints,
      zMax,
      palette,
      environment,
    )
    requestRender()
  }

  const setSize: Plot3DScene["setSize"] = (width, height) => {
    if (width <= 0 || height <= 0) return
    const nextWidth = Math.round(width)
    const nextHeight = Math.round(height)

    if (nextWidth === viewWidth && nextHeight === viewHeight) return
    viewWidth = nextWidth
    viewHeight = nextHeight
    renderer.setSize(nextWidth, nextHeight, false)
    camera.aspect = nextWidth / nextHeight
    camera.updateProjectionMatrix()

    // PMT ISSUE [261225]: ResizeObserver runs after layout but before paint, and `setSize` clears the canvas. Drawing
    // synchronously here keeps the first frame at the new width filled; deferring to rAF painted one blank frame and
    // made the sidebar drag flicker.
    if (frameId !== 0) {
      cancelAnimationFrame(frameId)
      frameId = 0
    }

    renderer.render(scene, camera)
  }

  const zoom: Plot3DScene["zoom"] = (factor) => {
    manualZoom = true
    const target = controls.target
    const offset = camera.position.clone().sub(target)
    const next = Math.min(controls.maxDistance, Math.max(controls.minDistance, offset.length() * factor))

    offset.setLength(next)
    camera.position.copy(target).add(offset)
    controls.update()
    requestRender()
  }

  const reset: Plot3DScene["reset"] = () => {
    manualZoom = false
    controls.target.set(0, 0, 0)
    camera.position.set(
      fitDistance * cosElevation * Math.cos(INITIAL_AZIMUTH),
      fitDistance * cosElevation * Math.sin(INITIAL_AZIMUTH),
      fitDistance * Math.sin(INITIAL_ELEVATION),
    )
    controls.update()
    requestRender()
  }

  const dispose: Plot3DScene["dispose"] = () => {
    if (frameId !== 0) cancelAnimationFrame(frameId)
    frameId = 0
    canvas.removeEventListener("wheel", markManualZoom)
    controls.removeEventListener("change", requestRender)
    // PMT ISSUE [261225]: drop the drag-cursor listeners with the rest of the controls.
    controls.removeEventListener("start", startOrbit)
    controls.removeEventListener("end", endOrbit)
    controls.dispose()
    disposeGroup(frameGroup)
    disposeGroup(dataGroup)

    // PMT ISSUE [261228]: cached label textures outlive the sprites that referenced them, so release them once here.
    for (const asset of labelCache.values()) asset.texture.dispose()

    labelCache.clear()

    for (const view of implicitViews.values()) disposeImplicitView(view)
    labelCache.clear()
    surfaceViews.clear()
    implicitViews.clear()
    pointViews.clear()
    dotGeometry.dispose()
    renderer.dispose()
  }

  requestRender()

  return { update, setSize, zoom, reset, dispose }
}
