// PMT ISSUE [261225]: Three.js scene for the plot3d block. The engine stays pure; this module turns a parsed Plot3D
// into a Z-up scene with sampled lit surfaces, axes, grid, labels and space points, and owns orbit controls and GPU
// resource disposal.
import {
  AmbientLight,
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
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  WebGLRenderer,
  type Material,
} from "three"
import { OrbitControls } from "three/addons/controls/OrbitControls.js"
import { axisTicks, formatTick } from "../core/syntax"
import type { PlotPalette } from "../shared/palette"
import { deriveForm, SAMPLE_CAP, type PlotMesh, type PlotSegments } from "./mesh"
import { DOMAIN, isPointValue, type Plot3D, type Plot3DEnvironment, type Plot3DForm } from "./engine"

export type Plot3DScene = {
  // PMT ISSUE [261225]: the 3D scene reads the shared PlotPalette, so it is not a second palette type to keep in sync.
  // `hidden` holds the one-based rows whose eye is off; those surfaces and points are skipped.
  update: (plot: Plot3D, environment: Plot3DEnvironment, palette: PlotPalette, hidden: ReadonlySet<number>) => void
  setSize: (width: number, height: number) => void
  zoom: (factor: number) => void
  reset: () => void
  dispose: () => void
}

// PMT ISSUE [261228]: a single sample above this height is a pole (`1/(x-y)`), not geometry; it is dropped so one
// asymptote cannot stretch the camera.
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
  context.fillRect(0, 0, 1, 1)
  const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data

  if (r === 1 && g === 2 && b === 3) return undefined

  return [r, g, b]
}

function toColor(value: string, fallback: string): Color {
  const rgb = parseRgb(value) ?? parseRgb(fallback) ?? [107, 114, 128]

  return new Color(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255)
}

function seriesColor(palette: PlotPalette, index: number): Color {
  const value = palette.series[index % palette.series.length] ?? FALLBACK_SERIES[index % FALLBACK_SERIES.length]!

  return toColor(value, FALLBACK_SERIES[index % FALLBACK_SERIES.length]!)
}

type LabelAsset = {
  readonly texture: CanvasTexture
  readonly aspect: number
}

function labelAsset(cache: Map<string, LabelAsset>, text: string, color: string, font: string): LabelAsset {
  const key = `${text}\u0000${color}\u0000${font}`
  const cached = cache.get(key)

  if (cached) return cached
  const fontSize = 64
  const canvas = document.createElement("canvas")
  const context = canvas.getContext("2d")!
  const dpr = Math.min(2, window.devicePixelRatio || 1)
  const textWidth = context.measureText(text).width || fontSize

  canvas.width = Math.max(16, Math.round((textWidth + 16) * dpr))
  canvas.height = Math.round(fontSize * 1.4 * dpr)
  context.scale(dpr, dpr)
  context.fillStyle = color
  context.font = `${fontSize}px ${font}`
  context.textAlign = "center"
  context.textBaseline = "middle"
  context.fillText(text, canvas.width / dpr / 2, canvas.height / dpr / 2)

  const texture = new CanvasTexture(canvas)

  texture.colorSpace = SRGBColorSpace
  const asset: LabelAsset = { texture, aspect: canvas.width / canvas.height }

  cache.set(key, asset)

  return asset
}

function makeLabel(asset: LabelAsset, size: number): Sprite {
  const material = new SpriteMaterial({ map: asset.texture, transparent: true, depthTest: false, depthWrite: false })
  const sprite = new Sprite(material)

  sprite.scale.set(asset.aspect * size, size, 1)

  return sprite
}

function disposeMaterial(material: Material | readonly Material[]): void {
  // PMT ISSUE [261228]: three's material field is typed as one material or an array; dispose each entry so a mesh
  // with multi-material groups releases every program and texture.
  if (material instanceof Array) {
    for (const entry of material) entry.dispose()

    return
  }

  material.dispose()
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

// PMT ISSUE [261228]: one view type for every formula. A solid formula renders `mesh`, a curve renders `segments`,
// and the same view can switch between them when the formula is edited; there is no per-formula renderer.
type FormulaView = {
  readonly mesh: Mesh<BufferGeometry, MeshStandardMaterial>
  readonly lines: LineSegments<BufferGeometry, LineBasicMaterial>
  readonly meshGeometry: BufferGeometry
  readonly meshMaterial: MeshStandardMaterial
  readonly lineGeometry: BufferGeometry
  readonly lineMaterial: LineBasicMaterial
  position: BufferAttribute
  positions: Float32Array
  normal: BufferAttribute
  normals: Float32Array
  index: BufferAttribute
  indices: Uint32Array
  linePosition: BufferAttribute
  linePositions: Float32Array
}

function createFormulaView(): FormulaView {
  const positions = new Float32Array(0)
  const normals = new Float32Array(0)
  const indices = new Uint32Array(0)
  const linePositions = new Float32Array(0)
  const meshGeometry = new BufferGeometry()

  const position = new BufferAttribute(positions, 3)
  const normal = new BufferAttribute(normals, 3)
  const index = new BufferAttribute(indices, 1)

  meshGeometry.setAttribute("position", position)
  meshGeometry.setAttribute("normal", normal)
  meshGeometry.setIndex(index)
  const meshMaterial = new MeshStandardMaterial({ side: DoubleSide, roughness: 0.82, metalness: 0 })
  const mesh = new Mesh(meshGeometry, meshMaterial)

  mesh.visible = false
  const lineGeometry = new BufferGeometry()
  const linePosition = new BufferAttribute(linePositions, 3)

  lineGeometry.setAttribute("position", linePosition)
  const lineMaterial = new LineBasicMaterial({ linewidth: 2 })
  const lines = new LineSegments(lineGeometry, lineMaterial)

  lines.visible = false

  return {
    mesh,
    lines,
    meshGeometry,
    meshMaterial,
    lineGeometry,
    lineMaterial,
    position,
    positions,
    normal,
    normals,
    index,
    indices,
    linePosition,
    linePositions,
  }
}

function growFloat(attribute: BufferAttribute, source: Float32Array, geometry: BufferGeometry, name: string): BufferAttribute {
  if (attribute.array.length < source.length) {
    let size = Math.max(source.length, 1024)

    while (size < source.length) size *= 2
    const grown = new BufferAttribute(new Float32Array(size), 3)

    grown.array.set(source)
    grown.needsUpdate = true
    geometry.setAttribute(name, grown)

    return grown
  }

  // SAFETY: the attribute is created with Float32Array in createFormulaView, so the array is always a float buffer.
  const target = attribute.array as Float32Array

  target.set(source)
  attribute.needsUpdate = true

  return attribute
}

function applyMesh(view: FormulaView, mesh: PlotMesh, color: Color): boolean {
  if (mesh.positions.length === 0) {
    view.mesh.visible = false

    return false
  }

  if (view.position.array.length < mesh.positions.length) {
    view.positions = new Float32Array(mesh.positions.length)
  }

  view.positions.set(mesh.positions)
  view.position = growFloat(view.position, view.positions, view.meshGeometry, "position")
  view.normal = growFloat(view.normal, mesh.normals, view.meshGeometry, "normal")

  if (view.indices.length < mesh.indices.length) {
    view.indices = new Uint32Array(mesh.indices.length)
  }

  view.indices.set(mesh.indices)
  view.index = new BufferAttribute(view.indices.slice(0, mesh.indices.length), 1)
  view.meshGeometry.setIndex(view.index)
  view.meshGeometry.setDrawRange(0, mesh.indices.length)
  view.meshGeometry.computeBoundingSphere()
  view.meshMaterial.color.copy(color)
  view.mesh.visible = true

  return true
}

function applySegments(view: FormulaView, segments: PlotSegments, color: Color): boolean {
  if (segments.positions.length === 0) {
    view.lines.visible = false

    return false
  }

  if (view.linePositions.length < segments.positions.length) {
    view.linePositions = new Float32Array(segments.positions.length)
  }

  view.linePositions.set(segments.positions)
  view.linePosition = growFloat(view.linePosition, view.linePositions, view.lineGeometry, "position")
  view.lineGeometry.setDrawRange(0, segments.positions.length / 3)
  view.lineGeometry.computeBoundingSphere()
  view.lineMaterial.color.copy(color)
  view.lines.visible = true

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
  const formulaViews = new Map<number, FormulaView>()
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
  // PMT ISSUE [261228]: one data entry per drawable formula. The scene derives vertices for every form and uploads
  // the same two view types; nothing branches on which kind of formula produced the buffer.
  const updateData = (
    forms: readonly { readonly form: Plot3DForm; readonly mesh: PlotMesh | undefined; readonly segments: PlotSegments | undefined }[],
    points: readonly EvaluatedPoint[],
    palette: PlotPalette,
  ) => {
    const active = new Set<number>()

    for (const [index, entry] of forms.entries()) {
      active.add(entry.form.line)
      let view = formulaViews.get(entry.form.line)

      if (!view) {
        view = createFormulaView()
        formulaViews.set(entry.form.line, view)
        dataGroup.add(view.mesh, view.lines)
      }

      const color = seriesColor(palette, entry.form.color ?? index)

      view.mesh.visible = false
      view.lines.visible = false

      if (entry.mesh) applyMesh(view, entry.mesh, color)

      if (entry.segments) applySegments(view, entry.segments, color)
    }

    for (const [line, view] of formulaViews) {
      if (active.has(line)) continue
      dataGroup.remove(view.mesh, view.lines)
      view.meshGeometry.dispose()
      view.meshMaterial.dispose()
      view.lineGeometry.dispose()
      view.lineMaterial.dispose()
      formulaViews.delete(line)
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
    const visibleForms = plot.forms.filter((form) => !hidden.has(form.line))

    const derived = visibleForms.map((form) => {
      const result = deriveForm(form, environment)

      return { form, mesh: result.mesh, segments: result.segments }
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

    for (const entry of derived) {
      if (entry.mesh) {
        for (let i = 2; i < entry.mesh.positions.length; i += 3) heights.push(entry.mesh.positions[i]!)
      }

      if (entry.segments) {
        for (let i = 2; i < entry.segments.positions.length; i += 3) heights.push(entry.segments.positions[i]!)
      }
    }

    for (const point of evaluatedPoints) heights.push(point.z)
    const zMax = fitZ(heights)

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

    updateData(derived, evaluatedPoints, palette)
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

    for (const view of formulaViews.values()) {
      view.meshGeometry.dispose()
      view.meshMaterial.dispose()
      view.lineGeometry.dispose()
      view.lineMaterial.dispose()
    }

    formulaViews.clear()
    pointViews.clear()
    dotGeometry.dispose()
    renderer.dispose()
  }

  requestRender()

  return { update, setSize, zoom, reset, dispose }
}
