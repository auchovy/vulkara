import type {
  Camera,
  Line,
  LineSegments,
  Material,
  Mesh,
  Object3D,
  Points,
  Scene,
  Sprite,
  WebGLRenderer,
} from "three"

type Drawable = Mesh | Line | LineSegments | Points | Sprite
type Marked = {
  isLight?: boolean
  isMesh?: boolean
  isLine?: boolean
  isPoints?: boolean
  isSprite?: boolean
}

const materialKey = (material: Material) => {
  const shader = material as Material & { map?: unknown; flatShading?: boolean }
  return [
    material.type,
    material.toneMapped,
    material.side,
    material.vertexColors,
    shader.map ? 1 : 0,
    shader.flatShading ? 1 : 0,
    material.alphaTest > 0,
  ].join("|")
}

// 逐帧预热一个着色器程序：一次编译全部材质会在主线程同步链接，卡住上百毫秒。
export async function warmShaderPrograms(renderer: WebGLRenderer, camera: Camera, scene: Scene) {
  const { Scene } = await import("three")
  const lights: Object3D[] = []
  scene.traverseVisible((object) => {
    if ((object as Marked).isLight) lights.push(object)
  })

  const samples = new Map<string, Drawable>()
  scene.traverse((object) => {
    const marked = object as Marked
    if (!(marked.isMesh || marked.isLine || marked.isPoints || marked.isSprite)) return
    const drawable = object as unknown as Drawable
    const material = Array.isArray(drawable.material) ? undefined : drawable.material
    if (!material) return
    const key = materialKey(material)
    if (!samples.has(key)) samples.set(key, drawable)
  })

  for (const source of samples.values()) {
    await yieldTask()
    const staging = new Scene()
    for (const light of lights) staging.add(light.clone())
    staging.add(source.clone())
    renderer.compile(staging, camera)
  }
  await renderer.compileAsync(scene, camera)
}

const softwareRenderer = /swiftshader|llvmpipe|software|basic render/i

// 无 GPU 时浏览器会把 WebGL 退回 SwiftShader 之类的软件光栅，在 CPU 上全屏绘制会打满主线程。
// 先用临时画布预检硬件 WebGL：拿不到就别进 three，WebGLRenderer 构造失败时会再建一次
// 软渲染上下文并往控制台打 console.error。
export function hasHardwareWebGL() {
  try {
    const probe = document.createElement("canvas")
    const gl = probe.getContext("webgl2", { failIfMajorPerformanceCaveat: true })
    if (!gl) return false
    const info = gl.getExtension("WEBGL_debug_renderer_info")
    const gpu = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : ""
    gl.getExtension("WEBGL_lose_context")?.loseContext()
    return !softwareRenderer.test(gpu)
  } catch {
    return false
  }
}

// 个别浏览器忽略 failIfMajorPerformanceCaveat，构造后再按渲染器名兜底。
export function isSoftwareRenderer(renderer: WebGLRenderer) {
  const gl = renderer.getContext()
  const info = gl.getExtension("WEBGL_debug_renderer_info")
  if (!info) return false
  return softwareRenderer.test(String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)))
}

export const yieldTask = () =>
  new Promise<void>((resolve) => {
    if (document.hidden) resolve()
    else setTimeout(resolve, 16)
  })
