import { hasHardwareWebGL, isSoftwareRenderer, warmShaderPrograms, yieldTask } from "./warm"

const canvas = document.querySelector<HTMLCanvasElement>("[data-stage]")

// WebGL 是增强项：拿不到上下文就留 CSS 的静态光晕，别让页面其余部分跟着失败。
if (canvas) lazyStart(canvas)

// 首屏之外不提前创建 WebGL 上下文；接近视口且滚动停下后再初始化，并且只初始化一次。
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

  // 滚动期间不做 WebGL 初始化；页面 load 后等主线程空闲再建上下文和编译着色器，
  // 避免首屏解析、样式和布局还没结束就开始抢主线程。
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
    Group,
    IcosahedronGeometry,
    LineBasicMaterial,
    LineSegments,
    Mesh,
    MeshBasicMaterial,
    MeshStandardMaterial,
    PerspectiveCamera,
    Points,
    PointsMaterial,
    Scene,
    Sprite,
    SpriteMaterial,
    SRGBColorSpace,
    TetrahedronGeometry,
    TorusGeometry,
    WebGLRenderer,
    WireframeGeometry,
  } = await import("three")
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches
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
  renderer.toneMappingExposure = 1.15
  renderer.setClearColor(0x000000, 0)
  await yieldTask()

  const scene = new Scene()
  const camera = new PerspectiveCamera(34, 1, 0.1, 80)
  camera.position.set(0, 0.2, 6.6)

  // 整组一起漂移：滚动拉开相机，指针只推一点点角度，避免像在转一个模型查看器。
  const stage = new Group()
  scene.add(stage)

  const nucleus = new Mesh(
    new IcosahedronGeometry(1.02, 1),
    new MeshStandardMaterial({
      color: 0x241a16,
      metalness: 0.92,
      roughness: 0.3,
      flatShading: true,
      emissive: 0x521304,
      emissiveIntensity: 0.85,
    }),
  )
  stage.add(nucleus)

  const shell = (radius: number, color: number, opacity: number) =>
    new LineSegments(
      new WireframeGeometry(new IcosahedronGeometry(radius, 1)),
      new LineBasicMaterial({ color, transparent: true, opacity, blending: AdditiveBlending, depthWrite: false }),
    )

  const inner = shell(1.34, 0xff5a33, 0.38)
  const outer = shell(1.92, 0xff3d16, 0.16)
  stage.add(inner, outer)

  const arc = (radius: number, angle: number, color: number, opacity: number) =>
    new Mesh(
      new TorusGeometry(radius, 0.0085, 6, 220, angle),
      new MeshBasicMaterial({ color, transparent: true, opacity, blending: AdditiveBlending, depthWrite: false }),
    )

  const ringA = arc(1.72, Math.PI * 1.42, 0xff5a33, 0.7)
  ringA.rotation.set(1.15, 0.2, 0.4)
  const ringB = arc(2.16, Math.PI * 1.68, 0xffb59f, 0.32)
  ringB.rotation.set(-0.9, 0.55, 0.2)
  stage.add(ringA, ringB)

  const count = 640
  const positions = new Float32Array(count * 3)
  for (let index = 0; index < count; index++) {
    const radius = 2.1 + Math.random() * 2.9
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
      opacity: 0.65,
      blending: AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    }),
  )
  stage.add(dust)

  const shards = new Group()
  const shardGeometry = new TetrahedronGeometry(0.055, 0)
  const shardMaterial = new MeshBasicMaterial({ color: 0xff7a52, transparent: true, opacity: 0.85 })
  for (let index = 0; index < 14; index++) {
    const shard = new Mesh(shardGeometry, shardMaterial)
    const radius = 2.3 + Math.random() * 0.9
    const theta = Math.random() * Math.PI * 2
    const phi = Math.acos(2 * Math.random() - 1)
    shard.position.set(
      radius * Math.sin(phi) * Math.cos(theta),
      radius * Math.cos(phi),
      radius * Math.sin(phi) * Math.sin(theta),
    )
    shard.rotation.set(Math.random() * 3, Math.random() * 3, 0)
    shard.scale.setScalar(0.6 + Math.random() * 0.9)
    shards.add(shard)
  }
  stage.add(shards)

  const glowTexture = () => {
    const size = 256
    const surface = document.createElement("canvas")
    surface.width = surface.height = size
    const context = surface.getContext("2d")
    if (!context) return null

    const gradient = context.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2)
    gradient.addColorStop(0, "rgba(255, 130, 90, 0.95)")
    gradient.addColorStop(0.32, "rgba(255, 72, 32, 0.34)")
    gradient.addColorStop(1, "rgba(255, 60, 20, 0)")
    context.fillStyle = gradient
    context.fillRect(0, 0, size, size)
    const texture = new CanvasTexture(surface)
    texture.colorSpace = SRGBColorSpace
    return texture
  }

  const glow = new Sprite(
    new SpriteMaterial({
      map: glowTexture() ?? null,
      color: 0xff5a33,
      transparent: true,
      opacity: 0.62,
      blending: AdditiveBlending,
      depthWrite: false,
    }),
  )
  glow.position.z = -1.6
  glow.scale.setScalar(8.2)
  stage.add(glow)

  scene.add(new AmbientLight(0x4a3a32, 1.3))
  const key = new DirectionalLight(0xff9a70, 3.4)
  key.position.set(4, 3, 5)
  const rim = new DirectionalLight(0xffb08a, 1.1)
  rim.position.set(-5, -1, 4)
  scene.add(key, rim)

  const started = performance.now()
  const pointer = { x: 0, y: 0 }
  const drift = { x: 0, y: 0 }
  // 视口尺寸和滚动量只在事件里读，逐帧循环不触发布局计算。
  const viewport = { width: innerWidth, height: innerHeight, scrollY: 0 }
  const readViewport = () => {
    viewport.width = innerWidth
    viewport.height = innerHeight
    viewport.scrollY = window.scrollY
  }
  readViewport()
  addEventListener("scroll", readViewport, { passive: true })
  addEventListener("resize", readViewport, { passive: true })

  let baseY = 0
  let running = false
  let inView = false
  let ready = false
  let lastDraw = 0

  const frame = () => {
    const now = performance.now()
    // 30fps 足够这段慢速漂浮，减少一半 WebGL 绘制。
    if (now - lastDraw < 32) return
    lastDraw = now

    const time = (now - started) / 1000
    const scroll = Math.min(viewport.scrollY / viewport.height, 1.2)

    drift.x += (pointer.x - drift.x) * 0.045
    drift.y += (pointer.y - drift.y) * 0.045

    nucleus.rotation.y = time * 0.12 + drift.x * 0.9 + scroll * 0.35
    nucleus.rotation.x = -0.16 + drift.y * 0.55
    inner.rotation.y = -time * 0.19 + drift.x * 0.5
    inner.rotation.z = time * 0.05
    outer.rotation.y = time * 0.08 - drift.x * 0.3
    outer.rotation.x = time * 0.03
    ringA.rotation.z = time * 0.26
    ringB.rotation.z = -time * 0.17
    shards.rotation.y = time * 0.07 + drift.x * 0.4
    dust.rotation.y = time * 0.035
    dust.rotation.x = drift.y * 0.25

    stage.position.y = baseY + Math.sin(time * 0.55) * 0.05 - scroll * 0.28
    camera.position.z = (viewport.width < 860 ? 7.4 : 6.6) + scroll * 1.1
    renderer.render(scene, camera)
  }

  const setRunning = (value: boolean) => {
    if (value === running) return
    running = value
    renderer.setAnimationLoop(value ? frame : null)
  }

  const renderOnce = () => {
    if (running) return
    renderer.render(scene, camera)
  }

  const layout = () => {
    const width = canvas.clientWidth
    const height = canvas.clientHeight
    if (width === 0 || height === 0) return
    readViewport()

    const portrait = width < 860
    camera.aspect = width / height
    camera.position.z = portrait ? 7.4 : 6.6
    camera.updateProjectionMatrix()
    renderer.setSize(width, height, false)

    // 桌面把核心放在右侧偏上，和左侧文案错开；竖屏退到标题上方，缩小一号。
    const halfWidth = Math.tan((camera.fov * Math.PI) / 360) * camera.position.z * camera.aspect
    stage.position.x = portrait ? 0 : halfWidth * 0.44
    stage.scale.setScalar(portrait ? 0.8 : 0.96)
    baseY = portrait ? 1.5 : 0.06
    if (ready) renderOnce()
  }

  addEventListener(
    "pointermove",
    (event: PointerEvent) => {
      pointer.x = (event.clientX / viewport.width) * 2 - 1
      pointer.y = (event.clientY / viewport.height) * 2 - 1
    },
    { passive: true },
  )

  new ResizeObserver(layout).observe(canvas)

  const applyRunning = () => setRunning(ready && inView && !document.hidden && !reduce)
  document.addEventListener("visibilitychange", applyRunning)

  layout()
  // 着色器分帧预热完再开始绘制，避免首次 render 在主线程同步链接程序卡住首屏。
  warmShaderPrograms(renderer, camera, scene).then(() => {
    ready = true
    if (reduce) renderOnce()
    applyRunning()
  })

  return {
    setVisible(visible: boolean) {
      inView = visible
      applyRunning()
    },
  }
}

