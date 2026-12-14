import { observeReducedMotion, prefersReducedMotion } from "@vulkara/ui/motion"
import { useTheme } from "@vulkara/ui/theme"
import { onCleanup, onMount, Show } from "solid-js"

type Vec3 = readonly [number, number, number]

type RGB = readonly [number, number, number]

type Rotation = (x: number, y: number, z: number) => Vec3

type Star = {
  position: Vec3
  size: number
  phase: number
  speed: number
}

type Palette = {
  far: RGB
  mid: RGB
  near: RGB
  star: RGB
  haze: RGB
  alpha: readonly [number, number, number]
  dark: boolean
}

const FIELD = 6.8

const Z_SQUASH = 0.48

const CAMERA_Z = 9

const TAU = Math.PI * 2

// A slow drift reads the same at 30 fps while leaving the rest of the interface half the frames.
const FRAME_MS = 1000 / 30

const DUST = Array.from({ length: 380 }, (_, index) => ({
  position: volumePosition(index, 1),
  size: 0.6 + random(index, 7) * 1.2,
}))

const STARS: readonly Star[] = Array.from({ length: 44 }, (_, index) => ({
  position: volumePosition(index, 31),
  size: 1.1 + random(index, 38) * 1.5,
  phase: random(index, 39) * TAU,
  speed: 0.6 + random(index, 40) * 0.9,
}))

/**
 * The home page's cosmos: the website hero's drifting dust field, softened into the interface's own muted tones.
 * It sits on the backdrop layer, so the welcome wordmark and controls stay untouched on top.
 */
export function HomeStarfield() {
  const theme = useTheme()

  return (
    <Show when={theme.mode() === "dark"}>
      <Starfield />
    </Show>
  )
}

function Starfield() {
  let canvas: HTMLCanvasElement | undefined

  onMount(() => {
    if (!canvas) return
    let cleanup: (() => void) | undefined

    const frame = requestAnimationFrame(() => {
      if (canvas) cleanup = startStarfield(canvas)
    })

    onCleanup(() => {
      cancelAnimationFrame(frame)
      cleanup?.()
    })
  })

  return (
    <canvas
      ref={canvas}
      data-component="home-starfield"
      aria-hidden="true"
      class="pointer-events-none absolute inset-0 z-0 size-full"
    />
  )
}

function startStarfield(canvas: HTMLCanvasElement) {
  const context = canvas.getContext("2d")

  if (!context) return () => {}

  let palette = readPalette()
  let sprite = createStarSprite(palette)

  const backdrop = (colors: Palette) =>
    // The haze is a static CSS wash under the canvas, so frames only pay for the drifting particles.
    `radial-gradient(ellipse at center, ${rgba(colors.haze, colors.dark ? 0.12 : 0.05)} 0%, ${rgba(colors.haze, colors.dark ? 0.04 : 0.015)} 50%, ${rgba(colors.haze, 0)} 100%)`

  canvas.style.backgroundImage = backdrop(palette)

  let width = 0
  let height = 0
  let running = false
  let visible = true
  let frame = 0
  let last = 0
  let elapsed = 0

  const applyPalette = () => {
    palette = readPalette()
    sprite = createStarSprite(palette)
    canvas.style.backgroundImage = backdrop(palette)
  }

  const render = (time: number) => {
    if (width === 0 || height === 0) return

    const rotation = makeRotation(0.08, time * 0.035, 0)
    const scale = Math.hypot(width, height) * 0.105
    const sizeScale = Math.max(0.8, Math.min(1.5, Math.min(width, height) / 820))

    context.clearRect(0, 0, width, height)

    const paths = [new Path2D(), new Path2D(), new Path2D()] as const

    for (const particle of DUST) {
      const rotated = rotation(particle.position[0], particle.position[1], particle.position[2])
      const depth = rotated[2] * Z_SQUASH

      if (depth >= CAMERA_Z - 0.6) continue

      const perspective = CAMERA_Z / (CAMERA_Z - depth)
      const px = width / 2 + rotated[0] * perspective * scale
      const py = height / 2 - rotated[1] * perspective * scale

      if (px < -8 || px > width + 8 || py < -8 || py > height + 8) continue

      const radius = Math.max(0.6, particle.size * perspective * sizeScale * 0.8)
      const path = paths[rotated[2] > 2.2 ? 2 : rotated[2] > -2.2 ? 1 : 0]

      path.moveTo(px + radius, py)
      path.arc(px, py, radius, 0, TAU)
    }

    context.fillStyle = rgba(palette.far, palette.alpha[0])
    context.fill(paths[0])
    context.fillStyle = rgba(palette.mid, palette.alpha[1])
    context.fill(paths[1])
    context.fillStyle = rgba(palette.near, palette.alpha[2])
    context.fill(paths[2])

    const previousOperation = context.globalCompositeOperation
    context.globalCompositeOperation = palette.dark ? "lighter" : "source-over"

    for (const star of STARS) {
      const rotated = rotation(star.position[0], star.position[1], star.position[2])
      const depth = rotated[2] * Z_SQUASH

      if (depth >= CAMERA_Z - 0.6) continue

      const perspective = CAMERA_Z / (CAMERA_Z - depth)
      const px = width / 2 + rotated[0] * perspective * scale
      const py = height / 2 - rotated[1] * perspective * scale
      const extent = star.size * perspective * sizeScale * 8.5

      if (px < -extent || px > width + extent || py < -extent || py > height + extent) continue

      const twinkle = 0.72 + 0.28 * Math.sin(time * star.speed + star.phase)

      context.globalAlpha = twinkle
      context.drawImage(sprite, px - extent / 2, py - extent / 2, extent, extent)
    }

    context.globalAlpha = 1
    context.globalCompositeOperation = previousOperation
  }

  const tick = (now: number) => {
    if (!running) return

    frame = requestAnimationFrame(tick)

    if (now - last < FRAME_MS) return

    const dt = last === 0 ? 0 : Math.min((now - last) / 1000, 0.1)

    last = now
    elapsed += dt
    render(elapsed)
  }

  const sync = () => {
    const shouldRun = visible && !document.hidden && !prefersReducedMotion() && width > 0 && height > 0

    if (shouldRun) {
      if (running) return

      running = true
      last = 0
      frame = requestAnimationFrame(tick)

      return
    }

    running = false

    if (frame) {
      cancelAnimationFrame(frame)
      frame = 0
    }

    render(elapsed)
  }

  const resize = () => {
    const nextWidth = canvas.clientWidth
    const nextHeight = canvas.clientHeight

    if (nextWidth === 0 || nextHeight === 0) return

    // Resizing the backing store wipes the bitmap, so a layout change would flash empty until the next frame. Keep
    // unchanged sizes untouched and repaint immediately when the size really moves. A backing pixel per CSS pixel is
    // plenty for soft particles and keeps the frame cheap.
    if (canvas.width === nextWidth && canvas.height === nextHeight) return

    width = nextWidth
    height = nextHeight
    canvas.width = nextWidth
    canvas.height = nextHeight
    render(elapsed)
  }

  const resizeObserver = new ResizeObserver(resize)

  resizeObserver.observe(canvas)

  const intersectionObserver = new IntersectionObserver((entries) => {
    visible = entries.some((entry) => entry.isIntersecting)
    sync()
  })

  intersectionObserver.observe(canvas)

  const themeObserver = new MutationObserver(() => {
    applyPalette()
    render(elapsed)
  })

  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-color-scheme"],
  })

  const onVisibilityChange = () => sync()
  const stopReducedMotion = observeReducedMotion(sync)

  document.addEventListener("visibilitychange", onVisibilityChange)

  resize()
  sync()

  return () => {
    running = false

    if (frame) cancelAnimationFrame(frame)

    resizeObserver.disconnect()
    intersectionObserver.disconnect()
    themeObserver.disconnect()
    stopReducedMotion()
    document.removeEventListener("visibilitychange", onVisibilityChange)
  }
}

function volumePosition(index: number, salt: number): Vec3 {
  return [
    (random(index, salt) * 2 - 1) * FIELD,
    (random(index, salt + 1) * 2 - 1) * FIELD,
    (random(index, salt + 2) * 2 - 1) * FIELD,
  ]
}

function makeRotation(x: number, y: number, z: number): Rotation {
  const cosX = Math.cos(x)
  const sinX = Math.sin(x)
  const cosY = Math.cos(y)
  const sinY = Math.sin(y)
  const cosZ = Math.cos(z)
  const sinZ = Math.sin(z)

  return (vx, vy, vz) => {
    const rzx = vx * cosZ - vy * sinZ
    const rzy = vx * sinZ + vy * cosZ
    const ryx = rzx * cosY + vz * sinY
    const ryz = -rzx * sinY + vz * cosY

    return [ryx, rzy * cosX - ryz * sinX, rzy * sinX + ryz * cosX]
  }
}

function mixRgb(from: RGB, to: RGB, amount: number): RGB {
  return [
    from[0] + (to[0] - from[0]) * amount,
    from[1] + (to[1] - from[1]) * amount,
    from[2] + (to[2] - from[2]) * amount,
  ]
}

function rgba(color: RGB, alpha: number) {
  return `rgb(${Math.round(color[0])} ${Math.round(color[1])} ${Math.round(color[2])} / ${alpha})`
}

function readPalette(): Palette {
  const style = getComputedStyle(document.documentElement)
  const dark = document.documentElement.dataset.colorScheme === "dark"
  const base = resolveColor(style, "--v2-text-text-base", [128, 128, 128])
  const muted = resolveColor(style, "--v2-text-text-muted", [128, 128, 128])
  const faint = resolveColor(style, "--v2-text-text-faint", [128, 128, 128])
  const accent = resolveColor(style, "--v2-state-fg-danger", [128, 128, 128])

  return {
    far: mixRgb(dark ? muted : faint, accent, dark ? 0.2 : 0.16),
    mid: mixRgb(muted, accent, dark ? 0.2 : 0.18),
    near: mixRgb(dark ? base : muted, accent, dark ? 0.16 : 0.2),
    star: mixRgb(dark ? base : muted, accent, dark ? 0.14 : 0.16),
    haze: mixRgb(muted, accent, dark ? 0.26 : 0.2),
    alpha: dark ? [0.34, 0.5, 0.72] : [0.32, 0.44, 0.6],
    dark,
  }
}

function resolveColor(style: CSSStyleDeclaration, property: string, fallback: RGB): RGB {
  return parseColor(style.getPropertyValue(property).trim()) ?? fallback
}

function parseColor(value: string): RGB | undefined {
  const hex = /^#([0-9a-f]{3,8})$/i.exec(value)

  if (hex) {
    const digits = hex[1] ?? ""

    if (digits.length === 3 || digits.length === 4) {
      const [r, g, b] = digits
        .split("")
        .slice(0, 3)
        .map((digit) => parseInt(digit + digit, 16))

      if (r !== undefined && g !== undefined && b !== undefined) return [r, g, b]
    }

    if (digits.length === 6 || digits.length === 8) {
      return [
        parseInt(digits.slice(0, 2), 16),
        parseInt(digits.slice(2, 4), 16),
        parseInt(digits.slice(4, 6), 16),
      ]
    }
  }

  const rgb = /^rgba?\(([^)]+)\)$/i.exec(value)

  if (!rgb) return

  const parts = (rgb[1] ?? "")
    .split(/[,\s/]+/)
    .filter(Boolean)
    .map(Number)

  if (parts.length < 3 || parts.some((part) => Number.isNaN(part))) return

  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0]
}

function createStarSprite(palette: Palette) {
  const sprite = document.createElement("canvas")
  const spriteContext = sprite.getContext("2d")

  sprite.width = 64
  sprite.height = 64

  if (!spriteContext) return sprite

  const gradient = spriteContext.createRadialGradient(32, 32, 0, 32, 32, 32)

  gradient.addColorStop(0, rgba(palette.star, 1))
  gradient.addColorStop(0.18, rgba(palette.star, 0.7))
  gradient.addColorStop(0.42, rgba(palette.star, palette.dark ? 0.24 : 0.16))
  gradient.addColorStop(1, rgba(palette.star, 0))
  spriteContext.fillStyle = gradient
  spriteContext.fillRect(0, 0, 64, 64)

  return sprite
}

function random(index: number, salt: number) {
  const value = Math.sin(index * 12.9898 + salt * 78.233) * 43758.5453

  return value - Math.floor(value)
}
