import type { BufferAttribute, Vector3 } from "three"
import { hasHardwareWebGL, isSoftwareRenderer, warmShaderPrograms, yieldTask } from "./warm"

// 插件是一个原子：核是清单 METAINF，六颗电子绕核运行，对应包里其余六部分。
// 拆开时电子离开轨道，落成六角形排布的部件图标；合并时收回轨道。
const parts = [
  { mark: "package.json", icon: "pkg", orbit: 0, offset: 0, angle: 30, side: "right" },
  { mark: "server", icon: "server", orbit: 1, offset: 0.4, angle: 90, side: "right" },
  { mark: "gui", icon: "gui", orbit: 2, offset: 0, angle: 150, side: "left" },
  { mark: "tui", icon: "tui", orbit: 0, offset: Math.PI, angle: 210, side: "left" },
  { mark: "rpc", icon: "rpc", orbit: 1, offset: Math.PI + 0.4, angle: 270, side: "right" },
  { mark: "skills", icon: "skills", orbit: 2, offset: Math.PI, angle: 330, side: "right" },
]

const orbits = [
  { radius: 1.16, speed: 0.62, euler: [1.18, 0.24, 0.42] },
  { radius: 1.34, speed: -0.48, euler: [0.98, -0.38, -0.36] },
  { radius: 1.5, speed: 0.4, euler: [1.44, 0.5, 0.92] },
] as const

const spreadRadius = 1.3
const iconHalf = 0.35

const canvas = document.querySelector<HTMLCanvasElement>("[data-unpack]")

// 拆包只是增强项：拿不到 WebGL 就留 CSS 的红色光晕。
if (canvas) lazyStart(canvas)

// 接近视口且滚动停下后再创建 WebGL 上下文，且只初始化一次。
function lazyStart(canvas: HTMLCanvasElement) {
  let controller: { setVisible(visible: boolean): void } | null = null
  let started = false
  let near = false
  let idle = 0
  let loaded = document.readyState === "complete"

  const begin = async () => {
    if (started || !near) return
    started = true
    if (!hasHardwareWebGL()) {
      observer.disconnect()
      removeEventListener("scroll", schedule)
      clearTimeout(idle)
      canvas.hidden = true
      return
    }
    try {
      controller = await start(canvas)
    } catch {
      observer.disconnect()
      removeEventListener("scroll", schedule)
      clearTimeout(idle)
      canvas.hidden = true
      return
    }
    controller.setVisible(near)
  }

  // 滚动期间不做 WebGL 与 PMREM 初始化；页面 load 后等主线程空闲再启动，
  // 避免首屏还在解析和布局时就开始编译着色器。
  const schedule = () => {
    clearTimeout(idle)
    if (started || !near || !loaded) return
    idle = window.setTimeout(() => {
      idle = 0
      if ("requestIdleCallback" in window) window.requestIdleCallback(begin, { timeout: 1200 })
      else void begin()
    }, 120)
  }

  if (!loaded) {
    addEventListener(
      "load",
      () => {
        loaded = true
        schedule()
      },
      { once: true },
    )
  }

  addEventListener("scroll", schedule, { passive: true })

  const observer = new IntersectionObserver(
    (entries) => {
      near = entries.some((entry) => entry.isIntersecting)
      if (started) {
        controller?.setVisible(near)
        return
      }
      if (near) schedule()
      else clearTimeout(idle)
    },
    { rootMargin: "200px 0px", threshold: 0 },
  )
  observer.observe(canvas)
}

async function start(canvas: HTMLCanvasElement) {
  const {
    ACESFilmicToneMapping,
    AdditiveBlending,
    AmbientLight,
    BufferAttribute,
    BufferGeometry,
    CanvasTexture,
    DirectionalLight,
    Euler,
    Group,
    IcosahedronGeometry,
    Line,
    LineBasicMaterial,
    LineSegments,
    Mesh,
    MeshBasicMaterial,
    MeshStandardMaterial,
    PerspectiveCamera,
    PlaneGeometry,
    Points,
    PointsMaterial,
    Quaternion,
    Scene,
    SphereGeometry,
    Sprite,
    SpriteMaterial,
    SRGBColorSpace,
    TorusGeometry,
    Vector3,
    WebGLRenderer,
    WireframeGeometry,
  } = await import("three")
  const orbitQuats = orbits.map(({ euler: [x, y, z] }) => new Quaternion().setFromEuler(new Euler(x, y, z)))
  const textureOf = (surface: HTMLCanvasElement | null) => {
    if (!surface) return null
    const texture = new CanvasTexture(surface)
    texture.colorSpace = SRGBColorSpace
    return texture
  }
  const glowTexture = () => textureOf(glowSurface())
  const markTexture = (kind: string) => textureOf(markSurface(kind))
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches
  const figure = canvas.closest<HTMLElement>(".unpack")
  const marks = new Map<string, HTMLElement>(
    [...document.querySelectorAll<HTMLElement>("[data-mark]")].map((element) => [
      element.dataset.mark ?? "",
      element,
    ]),
  )
  const widths = new Map<HTMLElement, number>()
  // 画布尺寸和标注宽度只在 resize / 字体就绪时量一次，逐帧只读缓存。
  const size = { width: 0, height: 0 }
  const measure = () => {
    size.width = canvas.clientWidth
    size.height = canvas.clientHeight
    for (const element of marks.values()) widths.set(element, element.offsetWidth)
  }

  const renderer = new WebGLRenderer({
    canvas,
    alpha: true,
    antialias: false,
    powerPreference: "default",
    failIfMajorPerformanceCaveat: true,
  })
  if (isSoftwareRenderer(renderer)) {
    renderer.dispose()
    renderer.forceContextLoss()
    throw new Error("WebGL software renderer")
  }
  renderer.debug.checkShaderErrors = false
  renderer.setPixelRatio(Math.min(Math.max(devicePixelRatio, 1), innerWidth < 860 ? 1 : 1.25))
  renderer.toneMapping = ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.08
  renderer.setClearColor(0x000000, 0)
  await yieldTask()

  const scene = new Scene()

  const camera = new PerspectiveCamera(32, 1, 0.1, 80)
  camera.position.set(0, 0.35, 7)

  const system = new Group()
  scene.add(system)

  const nucleusMaterial = new MeshStandardMaterial({
    color: 0x241a16,
    metalness: 0.92,
    roughness: 0.3,
    flatShading: true,
    emissive: 0x521304,
    emissiveIntensity: 0.85,
  })
  const core = new Group()
  const nucleus = new Mesh(new IcosahedronGeometry(0.44, 1), nucleusMaterial)
  const coreShell = new LineSegments(
    new WireframeGeometry(new IcosahedronGeometry(0.66, 1)),
    new LineBasicMaterial({
      color: 0xff5a33,
      transparent: true,
      opacity: 0.36,
      blending: AdditiveBlending,
      depthWrite: false,
    }),
  )
  core.add(nucleus, coreShell)
  system.add(core)

  // 三条倾斜的椭圆轨道。
  const orbitMaterial = new MeshBasicMaterial({
    color: 0xff5a33,
    transparent: true,
    opacity: 0.4,
    blending: AdditiveBlending,
    depthWrite: false,
  })
  const orbitRings = orbits.map((orbit, index) => {
    const pivot = new Group()
    pivot.quaternion.copy(orbitQuats[index] ?? new Quaternion())
    const ring = new Mesh(new TorusGeometry(orbit.radius, 0.006, 6, 220), orbitMaterial)
    pivot.add(ring)
    system.add(pivot)
    return ring
  })

  // 电子：一颗亮核加一圈光晕，拆开时缩放消失并换成部件图标。
  const electronGeo = new SphereGeometry(0.062, 16, 16)
  const electronMaterial = new MeshBasicMaterial({ color: 0xffd2b8, toneMapped: false })
  const haloMaterial = new SpriteMaterial({
    map: glowTexture(),
    color: 0xff7a4d,
    transparent: true,
    opacity: 0.8,
    blending: AdditiveBlending,
    depthWrite: false,
  })
  const trailMaterial = new SpriteMaterial({
    map: haloMaterial.map,
    color: 0xff8a5c,
    transparent: true,
    opacity: 0.34,
    blending: AdditiveBlending,
    depthWrite: false,
  })

  const iconPlane = new PlaneGeometry(iconHalf * 2, iconHalf * 2)
  const linkMaterial = new LineBasicMaterial({
    color: 0xff7a52,
    transparent: true,
    opacity: 0,
    blending: AdditiveBlending,
    depthWrite: false,
  })
  const pulseMaterial = new SpriteMaterial({
    map: glowTexture(),
    color: 0xffb08a,
    transparent: true,
    opacity: 0.75,
    blending: AdditiveBlending,
    depthWrite: false,
  })

  const items = parts.map((part, index) => {
    const angle = (part.angle * Math.PI) / 180
    const target = new Vector3(Math.cos(angle) * spreadRadius, Math.sin(angle) * spreadRadius, 0)
    const direction = target.clone().normalize()
    const edge = iconHalf / Math.max(Math.abs(direction.x), Math.abs(direction.y))
    const end = target.clone().addScaledVector(direction, -edge)
    const startPoint = direction.clone().multiplyScalar(0.58)

    const electron = new Group()
    electron.add(new Mesh(electronGeo, electronMaterial))
    if (haloMaterial.map) {
      const halo = new Sprite(haloMaterial)
      halo.scale.setScalar(0.5)
      electron.add(halo)
    }
    system.add(electron)

    // 电子身后的两点拖尾，让绕核运动有方向感。
    const trails = [0.14, 0.28].map((lag, step) => {
      const sprite = new Sprite(trailMaterial)
      sprite.visible = false
      system.add(sprite)
      return { sprite, lag, base: 0.3 - step * 0.11 }
    })

    // 拆开后只留部件图标本身，不再垫一块方形底板。
    const iconMaterial = new MeshBasicMaterial({
      map: markTexture(part.icon),
      transparent: true,
      depthWrite: false,
      toneMapped: false,
    })
    const icon = new Group()
    icon.add(new Mesh(iconPlane, iconMaterial))
    icon.scale.setScalar(0.001)
    system.add(icon)

    const linkGeometry = new BufferGeometry()
    linkGeometry.setAttribute("position", new BufferAttribute(new Float32Array(6), 3))
    const link = new Line(linkGeometry, linkMaterial)
    system.add(link)

    const pulse = new Sprite(pulseMaterial)
    pulse.scale.setScalar(0.16)
    pulse.visible = false
    system.add(pulse)

    return {
      part,
      index,
      target,
      direction,
      startPoint,
      end,
      electron,
      trails,
      icon,
      link,
      pulse,
      element: marks.get(part.mark),
    }
  })

  const coreMark = marks.get("METAINF")

  const glowMaterial = new SpriteMaterial({
    map: glowTexture(),
    color: 0xff5a33,
    transparent: true,
    opacity: 0.24,
    blending: AdditiveBlending,
    depthWrite: false,
  })
  const glow = new Sprite(glowMaterial)
  glow.position.z = -2.4
  glow.scale.setScalar(5.6)
  scene.add(glow)

  const count = 160
  const positions = new Float32Array(count * 3)
  for (let index = 0; index < count; index++) {
    const radius = 2.2 + Math.random() * 2.4
    const theta = Math.random() * Math.PI * 2
    const phi = Math.acos(2 * Math.random() - 1)
    positions[index * 3] = radius * Math.sin(phi) * Math.cos(theta)
    positions[index * 3 + 1] = radius * Math.cos(phi)
    positions[index * 3 + 2] = radius * Math.sin(phi) * Math.sin(theta)
  }
  const dustGeometry = new BufferGeometry()
  dustGeometry.setAttribute("position", new BufferAttribute(positions, 3))
  const dust = new Points(
    dustGeometry,
    new PointsMaterial({
      size: 0.022,
      color: 0xff7a52,
      transparent: true,
      opacity: 0.55,
      blending: AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    }),
  )
  scene.add(dust)

  scene.add(new AmbientLight(0x4a3a32, 1.25))
  const key = new DirectionalLight(0xff9a70, 3.2)
  key.position.set(4, 3, 5)
  const rimLight = new DirectionalLight(0xffb08a, 1.1)
  rimLight.position.set(-5, -1, 4)
  scene.add(key, rimLight)

  const temp = new Vector3()
  const orbitPos = new Vector3()
  const project = new Vector3()
  const edgePoint = new Vector3()
  const reach = new Vector3()
  const drift = { x: 0, y: 0 }
  const target = { x: 0, y: 0 }
  const split = 1.6
  const apart = 3.6
  const hold = 7.6
  const shut = 9.2
  const period = 12.2
  const stagger = 0.06

  const draw = (open: number, time: number) => {
    system.rotation.y = Math.sin(time * 0.24) * 0.05 + drift.x * 0.22
    system.rotation.x = drift.y * 0.1
    dust.rotation.y = time * 0.03

    core.rotation.y = time * 0.24
    core.rotation.x = -0.1
    core.scale.setScalar(1 + open * 0.1 + Math.sin(time * 1.4) * 0.02)
    coreShell.rotation.y = -time * 0.18
    nucleusMaterial.emissiveIntensity = 0.85 + open * 0.25

    orbitMaterial.opacity = 0.4 * (1 - open)
    for (const ring of orbitRings) ring.visible = open < 0.995

    linkMaterial.opacity = 0.42 * open
    glowMaterial.opacity = 0.24 + open * 0.26
    glow.scale.setScalar(5.6 + open * 2.2)

    for (const item of items) {
      const orbit = orbits[item.part.orbit]
      const phase = orbit.speed * time + item.part.offset
      orbitPos.set(Math.cos(phase) * orbit.radius, Math.sin(phase) * orbit.radius, 0)
      orbitPos.applyQuaternion(orbitQuats[item.part.orbit] ?? new Quaternion())

      // 部件按次序陆续飞出，弧线高一点再落到平面。
      const start = item.index * stagger
      const progress = Math.min(Math.max((open - start) / (1 - 5 * stagger), 0), 1)
      const eased = progress * progress * (3 - 2 * progress)

      temp.copy(orbitPos).lerp(item.target, eased)
      temp.z += Math.sin(eased * Math.PI) * 0.3
      temp.y += Math.sin(time * 0.9 + item.index) * 0.014 * eased

      const electronShown = eased < 0.995
      item.electron.visible = electronShown
      item.electron.position.copy(temp)
      item.electron.scale.setScalar(Math.max(1 - eased, 0.001))

      for (const trail of item.trails) {
        trail.sprite.visible = electronShown
        if (!electronShown) continue
        const behind = phase - orbit.speed * trail.lag
        orbitPos.set(Math.cos(behind) * orbit.radius, Math.sin(behind) * orbit.radius, 0)
        orbitPos.applyQuaternion(orbitQuats[item.part.orbit] ?? new Quaternion())
        trail.sprite.position.copy(orbitPos)
        trail.sprite.scale.setScalar(trail.base * (1 - eased))
      }

      item.icon.position.copy(temp)
      item.icon.scale.setScalar(Math.max(eased, 0.001))
      item.icon.rotation.y = Math.sin(time * 0.45 + item.index * 1.3) * 0.1 * eased + drift.x * 0.12 * eased
      item.icon.rotation.x = -drift.y * 0.08 * eased

      // 连接核与部件的短线，随部件一起伸长。
      const attribute = item.link.geometry.getAttribute("position") as BufferAttribute
      reach.copy(item.end).lerp(item.startPoint, 1 - eased)
      attribute.setXYZ(0, item.startPoint.x, item.startPoint.y, item.startPoint.z)
      attribute.setXYZ(1, reach.x, reach.y, reach.z)
      attribute.needsUpdate = true
      item.link.visible = eased > 0.01

      // 展开后沿连线从核向部件流动的光点。
      const travel = (time * 0.32 + item.index * 0.17) % 1
      item.pulse.visible = eased > 0.92
      item.pulse.position.copy(item.startPoint).lerp(reach, travel)
    }

    camera.position.z = 6.7 + open * 3.15
    camera.position.x = drift.x * 0.22
    camera.position.y = 0.35 + drift.y * 0.16
    camera.lookAt(0, 0, 0)

    renderer.render(scene, camera)
    placeMarks(open)
  }

  const placeMarks = (open: number) => {
    const shown = open > 0.55
    if (figure && shown !== figure.classList.contains("is-open")) {
      figure.classList.toggle("is-open", shown)
    }
    if (open < 0.05) return

    const width = size.width
    const height = size.height
    if (!width || !height) return

    const toScreen = (point: Vector3) => {
      project.copy(point).applyMatrix4(system.matrixWorld).project(camera)
      return [(project.x * 0.5 + 0.5) * width, (-project.y * 0.5 + 0.5) * height] as const
    }

    for (const item of items) {
      if (!item.element) continue
      const [cx, cy] = toScreen(item.icon.position)
      edgePoint.copy(item.icon.position)
      edgePoint.x += iconHalf
      const [ex] = toScreen(edgePoint)
      const half = Math.abs(ex - cx)
      const boxWidth = widths.get(item.element) ?? 0

      if (item.part.side === "left") {
        const x = cx - half - 12 - boxWidth
        item.element.style.transform = `translate3d(${x.toFixed(1)}px, ${cy.toFixed(1)}px, 0)`
      } else {
        const x = cx + half + 12
        item.element.style.transform = `translate3d(${x.toFixed(1)}px, ${cy.toFixed(1)}px, 0)`
      }
    }

    if (coreMark) {
      const [cx] = toScreen(temp.set(0, 0, 0))
      const [, bottom] = toScreen(edgePoint.set(0, -0.66, 0))
      const boxWidth = widths.get(coreMark) ?? 0
      coreMark.style.transform = `translate3d(${(cx - boxWidth / 2).toFixed(1)}px, ${(bottom + 15).toFixed(1)}px, 0)`
    }
  }

  let began = performance.now()
  let running = false
  let inView = false
  let ready = false
  let last = 0
  let lastTick = 0

  const frame = () => {
    const now = performance.now()
    // 30fps 节流：慢速轨道动画不需要每帧重绘。
    if (now - lastTick < 32) return
    lastTick = now
    const time = (now - began) / 1000
    const phase = time % period

    drift.x += (target.x - drift.x) * 0.05
    drift.y += (target.y - drift.y) * 0.05

    last = smooth(phase, split, apart) - smooth(phase, hold, shut)
    draw(last, time)
  }

  const setRunning = (value: boolean) => {
    if (value === running) return
    running = value
    if (value) began = performance.now()
    renderer.setAnimationLoop(value ? frame : null)
  }

  const layout = () => {
    measure()
    const width = size.width
    const height = size.height
    if (width === 0 || height === 0) return

    camera.aspect = width / height
    camera.updateProjectionMatrix()
    renderer.setSize(width, height, false)
    if (ready && reduce) draw(1, 0)
  }

  addEventListener(
    "pointermove",
    (event: PointerEvent) => {
      target.x = (event.clientX / innerWidth) * 2 - 1
      target.y = (event.clientY / innerHeight) * 2 - 1
    },
    { passive: true },
  )

  new ResizeObserver(layout).observe(canvas)

  // 字体就绪只会改变标注宽度，量一次即可，不用重启渲染循环。
  document.fonts?.ready.then(() => {
    measure()
    if (ready && reduce) draw(1, 0)
  })

  const applyRunning = () => setRunning(ready && inView && !document.hidden && !reduce)
  document.addEventListener("visibilitychange", applyRunning)

  layout()
  // 着色器分帧预热完再开始绘制，避免首次 render 同步链接程序造成顿帧。
  warmShaderPrograms(renderer, camera, scene).then(() => {
    ready = true
    if (reduce) draw(1, 0)
    applyRunning()
  })

  return {
    setVisible(visible: boolean) {
      inView = visible
      applyRunning()
    },
  }
}

// 拆与合都走同一段缓动，中间保持展开，合上后留一段静止。
function smooth(value: number, from: number, to: number) {
  const t = Math.min(Math.max((value - from) / (to - from), 0), 1)
  return t * t * (3 - 2 * t)
}

// 拆包后漂浮的部件图标，画在 512×512 的画布上。
function markSurface(kind: string) {
  const size = 512
  const surface = document.createElement("canvas")
  surface.width = surface.height = size
  const context = surface.getContext("2d")
  if (!context) return null

  context.strokeStyle = "rgba(255, 178, 142, 0.96)"
  context.fillStyle = "rgba(255, 178, 142, 0.96)"
  context.lineWidth = 24
  context.lineCap = "round"
  context.lineJoin = "round"

  const roundRect = (x: number, y: number, width: number, height: number, radius: number) => {
    context.beginPath()
    context.moveTo(x + radius, y)
    context.arcTo(x + width, y, x + width, y + height, radius)
    context.arcTo(x + width, y + height, x, y + height, radius)
    context.arcTo(x, y + height, x, y, radius)
    context.arcTo(x, y, x + width, y, radius)
    context.closePath()
  }
  const text = (value: string, fontSize: number) => {
    context.font = `600 ${fontSize}px ui-monospace, "SF Mono", monospace`
    context.textAlign = "center"
    context.textBaseline = "middle"
    context.fillText(value, size / 2, size / 2 + fontSize * 0.04)
  }

  switch (kind) {
    case "pkg":
      text("{ }", 218)
      break
    case "server": {
      const rows = [120, 226, 332]
      for (const y of rows) {
        roundRect(92, y, 328, 72, 18)
        context.stroke()
        context.beginPath()
        context.arc(144, y + 36, 12, 0, Math.PI * 2)
        context.fill()
      }
      break
    }
    case "gui":
      roundRect(84, 112, 344, 288, 36)
      context.stroke()
      context.beginPath()
      context.moveTo(94, 190)
      context.lineTo(418, 190)
      context.stroke()
      for (let dot = 0; dot < 3; dot++) {
        context.beginPath()
        context.arc(134 + dot * 46, 152, 12, 0, Math.PI * 2)
        context.fill()
      }
      break
    case "tui":
      text(">_", 206)
      break
    case "rpc":
      context.beginPath()
      context.arc(148, 256, 56, 0, Math.PI * 2)
      context.stroke()
      context.beginPath()
      context.arc(364, 256, 56, 0, Math.PI * 2)
      context.stroke()
      context.beginPath()
      context.moveTo(208, 256)
      context.lineTo(304, 256)
      context.stroke()
      break
    case "skills":
      roundRect(138, 92, 236, 328, 28)
      context.stroke()
      for (const [row, width] of [
        [0, 132],
        [1, 100],
        [2, 132],
      ] as [number, number][]) {
        const y = 188 + row * 68
        context.beginPath()
        context.moveTo(188, y)
        context.lineTo(188 + width, y)
        context.stroke()
      }
      break
  }

  return surface
}

function glowSurface() {
  const size = 256
  const surface = document.createElement("canvas")
  surface.width = surface.height = size
  const context = surface.getContext("2d")
  if (!context) return null

  const gradient = context.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2)
  gradient.addColorStop(0, "rgba(255, 130, 90, 0.95)")
  gradient.addColorStop(0.35, "rgba(255, 72, 32, 0.32)")
  gradient.addColorStop(1, "rgba(255, 60, 20, 0)")
  context.fillStyle = gradient
  context.fillRect(0, 0, size, size)
  return surface
}
