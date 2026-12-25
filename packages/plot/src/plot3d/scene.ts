// PMT ISSUE [261225]: Three.js scene for the plot3d block. The engine stays pure; this module turns a parsed Plot3D
// into a Z-up scene with sampled lit surfaces, axes, grid, labels and space points, and owns orbit controls and GPU
// resource disposal.
import {
  AmbientLight,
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
import { DOMAIN, isPointValue, type Plot3D, type Plot3DEnvironment } from "./engine"

export type ScenePalette = {
  readonly series: readonly string[]
  readonly grid: string
  readonly axis: string
  readonly tick: string
  readonly background: string
  readonly font: string
}

export type Plot3DScene = {
  update: (plot: Plot3D, environment: Plot3DEnvironment, palette: ScenePalette) => void
  setSize: (width: number, height: number) => void
  zoom: (factor: number) => void
  reset: () => void
  dispose: () => void
}

// PMT ISSUE [261225]: a 48-segment grid reads as a smooth surface while staying cheap to rebuild on slider ticks.
const SURFACE_STEPS = 48

// PMT ISSUE [261225]: clip exploding surfaces (`1/(x-y)`, `e^{x y}`) so one bad sample cannot blow up the scene.
const Z_LIMIT = DOMAIN * 1.6

const FALLBACK_SERIES = ["#3b82f6", "#10b981", "#ef4444", "#f59e0b", "#06b6d4", "#9ca3af"]

const AZIMUTH = -Math.PI / 3

const ELEVATION = Math.PI / 7

const DISTANCE = 19

const MIN_DISTANCE = 6

const MAX_DISTANCE = 80

function parseRgb(value: string): readonly [number, number, number] | undefined {
  const text = value.trim()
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

  if (!functional) return undefined

  return [Number(functional[1]), Number(functional[2]), Number(functional[3])]
}

function toColor(value: string, fallback: string): Color {
  const rgb = parseRgb(value) ?? parseRgb(fallback)

  if (!rgb) return new Color(FALLBACK_SERIES[0])

  return new Color(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255)
}

function seriesColor(palette: ScenePalette, index: number): Color {
  const fallback = FALLBACK_SERIES[index % FALLBACK_SERIES.length] ?? FALLBACK_SERIES[0] ?? "#3b82f6"
  const value = palette.series[index % Math.max(1, palette.series.length)] ?? fallback

  return toColor(value, fallback)
}

// PMT ISSUE [261225]: axis numbers and names are billboarded canvas sprites so they stay legible from every orbit angle.
function makeLabel(text: string, color: string, font: string, size: number): Sprite {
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
  const material = new SpriteMaterial({ map: texture, transparent: true, depthTest: false, depthWrite: false })
  const sprite = new Sprite(material)
  const aspect = canvas.width / Math.max(1, canvas.height)

  sprite.scale.set(aspect * size, size, 1)
  // PMT ISSUE [261225]: labels draw after the surfaces so axis numbers and point names never hide behind a sheet.
  sprite.renderOrder = 10

  return sprite
}

function disposeMaterial(material: Material | readonly Material[]): void {
  const list = Array.isArray(material) ? material : [material]

  for (const entry of list) {
    if (entry instanceof SpriteMaterial) entry.map?.dispose()
    entry.dispose()
  }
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

// PMT ISSUE [261225]: a surface mesh samples the expression on a shared grid and drops cells with non-finite or
// out-of-range heights, so poles and asymptotes leave holes instead of canvas-spanning spikes.
function buildSurface(
  expr: Plot3D["surfaces"][number]["expr"],
  environment: Plot3DEnvironment,
  color: Color,
): Mesh | undefined {
  const count = SURFACE_STEPS + 1
  const step = (DOMAIN * 2) / SURFACE_STEPS
  const heights = new Float32Array(count * count)
  const valid = new Uint8Array(count * count)

  for (let j = 0; j < count; j++) {
    const y = -DOMAIN + j * step

    for (let i = 0; i < count; i++) {
      const x = -DOMAIN + i * step
      const z = environment.surfaceAt(expr, x, y)
      const index = j * count + i

      if (Number.isFinite(z) && Math.abs(z) <= Z_LIMIT) {
        heights[index] = z
        valid[index] = 1
      }
    }
  }

  const positions = new Float32Array(count * count * 3)

  for (let j = 0; j < count; j++) {
    for (let i = 0; i < count; i++) {
      const index = j * count + i

      positions[index * 3] = -DOMAIN + i * step
      positions[index * 3 + 1] = -DOMAIN + j * step
      positions[index * 3 + 2] = valid[index] ? (heights[index] ?? 0) : 0
    }
  }

  const indices: number[] = []

  for (let j = 0; j < SURFACE_STEPS; j++) {
    for (let i = 0; i < SURFACE_STEPS; i++) {
      const a = j * count + i
      const b = a + 1
      const c = a + count
      const d = c + 1

      if (!valid[a] || !valid[b] || !valid[c] || !valid[d]) continue
      indices.push(a, c, b, b, c, d)
    }
  }

  if (indices.length === 0) return undefined
  const geometry = new BufferGeometry()

  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  const material = new MeshStandardMaterial({
    color,
    side: DoubleSide,
    roughness: 0.85,
    metalness: 0,
  })

  return new Mesh(geometry, material)
}

export function createPlot3DScene(canvas: HTMLCanvasElement): Plot3DScene {
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true })

  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
  const scene = new Scene()
  const camera = new PerspectiveCamera(45, 1, 0.1, 400)

  // PMT ISSUE [261225]: math plots put z up, so the orbit controls' pole follows z instead of three's default y.
  camera.up.set(0, 0, 1)
  const cosElevation = Math.cos(ELEVATION)

  camera.position.set(
    DISTANCE * cosElevation * Math.cos(AZIMUTH),
    DISTANCE * cosElevation * Math.sin(AZIMUTH),
    DISTANCE * Math.sin(ELEVATION),
  )

  const controls = new OrbitControls(camera, canvas)

  controls.enableDamping = false
  controls.minDistance = MIN_DISTANCE
  controls.maxDistance = MAX_DISTANCE
  controls.target.set(0, 0, 0)

  scene.add(new AmbientLight(0xffffff, 2.1))
  const keyLight = new DirectionalLight(0xffffff, 2.4)

  keyLight.position.set(8, -10, 14)
  scene.add(keyLight)
  const fillLight = new DirectionalLight(0xffffff, 0.9)

  fillLight.position.set(-10, 8, 6)
  scene.add(fillLight)

  const frameGroup = new Group()
  const dataGroup = new Group()

  scene.add(frameGroup, dataGroup)

  let frameId = 0

  const render = () => {
    frameId = 0
    renderer.render(scene, camera)
  }

  const requestRender = () => {
    if (frameId !== 0) return
    frameId = requestAnimationFrame(render)
  }

  controls.addEventListener("change", requestRender)

  let paletteKey = ""

  const rebuildFrame = (palette: ScenePalette) => {
    disposeGroup(frameGroup)
    const gridPositions: number[] = []

    for (let value = -DOMAIN; value <= DOMAIN; value++) {
      if (value === 0) continue
      gridPositions.push(-DOMAIN, value, 0, DOMAIN, value, 0, value, -DOMAIN, 0, value, DOMAIN, 0)
    }

    const gridGeometry = new BufferGeometry()

    gridGeometry.setAttribute("position", new Float32BufferAttribute(gridPositions, 3))
    const gridMaterial = new LineBasicMaterial({
      color: toColor(palette.grid, "#9ca3af"),
      transparent: true,
      opacity: 0.55,
    })

    frameGroup.add(new LineSegments(gridGeometry, gridMaterial))

    const ticks = axisTicks(-DOMAIN, DOMAIN, 5)
    const axisPositions = [
      -DOMAIN, 0, 0, DOMAIN, 0, 0,
      0, -DOMAIN, 0, 0, DOMAIN, 0,
      0, 0, -DOMAIN, 0, 0, DOMAIN,
    ]

    for (const value of ticks) {
      if (value === 0) continue
      axisPositions.push(value, -0.08, 0, value, 0.08, 0, -0.08, value, 0, 0.08, value, 0, -0.08, 0, value, 0.08, 0, value)
    }

    const axisGeometry = new BufferGeometry()

    axisGeometry.setAttribute("position", new Float32BufferAttribute(axisPositions, 3))
    const axisMaterial = new LineBasicMaterial({
      color: toColor(palette.axis, "#6b7280"),
      transparent: true,
      opacity: 0.85,
    })

    frameGroup.add(new LineSegments(axisGeometry, axisMaterial))

    const tickColor = palette.tick
    const font = palette.font

    for (const value of ticks) {
      if (value === 0) continue
      const label = formatTick(value)
      const onX = makeLabel(label, tickColor, font, 0.32)
      const onY = makeLabel(label, tickColor, font, 0.32)
      const onZ = makeLabel(label, tickColor, font, 0.32)

      onX.position.set(value, -0.42, 0)
      onY.position.set(0.42, value, 0)
      onZ.position.set(0.42, 0, value)
      frameGroup.add(onX, onY, onZ)
    }

    const nameX = makeLabel("x", tickColor, font, 0.56)
    const nameY = makeLabel("y", tickColor, font, 0.56)
    const nameZ = makeLabel("z", tickColor, font, 0.56)

    nameX.position.set(DOMAIN + 0.55, 0, 0)
    nameY.position.set(0, DOMAIN + 0.55, 0)
    nameZ.position.set(0, 0, DOMAIN + 0.55)
    frameGroup.add(nameX, nameY, nameZ)
  }

  const rebuildData = (plot: Plot3D, environment: Plot3DEnvironment, palette: ScenePalette) => {
    disposeGroup(dataGroup)

    for (const surface of plot.surfaces) {
      const mesh = buildSurface(surface.expr, environment, seriesColor(palette, surface.color))

      if (mesh) dataGroup.add(mesh)
    }

    for (const point of plot.points) {
      const value = environment.value(point.expr)

      if (!isPointValue(value) || value.coords.length !== 3) continue
      const [x, y, z] = value.coords

      if (x === undefined || y === undefined || z === undefined) continue

      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue
      const color = seriesColor(palette, point.color)
      const dot = new Mesh(
        new SphereGeometry(0.11, 16, 12),
        new MeshStandardMaterial({ color, roughness: 0.5, metalness: 0 }),
      )

      dot.position.set(x, y, z)
      dataGroup.add(dot)

      if (point.name) {
        const label = makeLabel(point.name, palette.tick, palette.font, 0.4)

        label.position.set(x, y, z + 0.32)
        dataGroup.add(label)
      }
    }
  }

  const paletteSignature = (palette: ScenePalette) =>
    [palette.series.join("|"), palette.grid, palette.axis, palette.tick, palette.background, palette.font].join("\u0000")

  const update: Plot3DScene["update"] = (plot, environment, palette) => {
    const nextKey = paletteSignature(palette)

    if (nextKey !== paletteKey) {
      paletteKey = nextKey
      rebuildFrame(palette)
    }

    rebuildData(plot, environment, palette)
    requestRender()
  }

  const setSize: Plot3DScene["setSize"] = (width, height) => {
    if (width <= 0 || height <= 0) return
    renderer.setSize(width, height, false)
    camera.aspect = width / height
    camera.updateProjectionMatrix()
    requestRender()
  }

  const zoom: Plot3DScene["zoom"] = (factor) => {
    const target = controls.target
    const offset = camera.position.clone().sub(target)
    const next = Math.min(MAX_DISTANCE, Math.max(MIN_DISTANCE, offset.length() * factor))

    offset.setLength(next)
    camera.position.copy(target).add(offset)
    controls.update()
    requestRender()
  }

  const reset: Plot3DScene["reset"] = () => {
    controls.target.set(0, 0, 0)
    camera.position.set(
      DISTANCE * cosElevation * Math.cos(AZIMUTH),
      DISTANCE * cosElevation * Math.sin(AZIMUTH),
      DISTANCE * Math.sin(ELEVATION),
    )
    controls.update()
    requestRender()
  }

  const dispose: Plot3DScene["dispose"] = () => {
    if (frameId !== 0) cancelAnimationFrame(frameId)
    frameId = 0
    controls.removeEventListener("change", requestRender)
    controls.dispose()
    disposeGroup(frameGroup)
    disposeGroup(dataGroup)
    renderer.dispose()
  }

  requestRender()

  return { update, setSize, zoom, reset, dispose }
}
