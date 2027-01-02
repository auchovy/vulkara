import { BrowserWindow, screen, type BrowserWindowConstructorOptions } from "electron"
import type { Path } from "effect"
import type { DesktopPaths } from "../paths"
import { getStore } from "../storage/store"
import { windowAppearance } from "./appearance"
import { windowArguments } from "./bootstrap"
import { loadWindow } from "./scheme"
import { allowRendererPermissions, wireNavigationPolicy, wireRendererHeaders } from "./security"
import { manageWindowState, readWindowState, type Displays, type WindowState } from "./window-state"

// PMT [261231]: 小窗是独立 BrowserWindow，用固定 id `mini` 持久化自身尺寸位置；不进入 WINDOW_IDS_KEY，
// 避免被当成主窗口恢复成 1280x800，也不会被 close-to-tray 接管。
export const MINI_WINDOW_ID = "mini"

const miniDefaults = { width: 420, height: 640 }

// PMT [261231]: 首次打开的小窗贴近主屏右侧工作区，而不是默认左上角。
function miniState(saved: Partial<WindowState> | undefined): WindowState {
  const { x, y, width, height } = saved ?? {}

  if (x !== undefined && y !== undefined && width !== undefined && height !== undefined && width > 0 && height > 0)
    return { ...saved, x, y, width, height }

  const area = screen.getPrimaryDisplay().workArea

  return {
    x: Math.round(area.x + area.width - miniDefaults.width - 24),
    y: Math.round(area.y + 80),
    width: miniDefaults.width,
    height: miniDefaults.height,
  }
}

export function createMiniWindow(deps: {
  path: Path.Path
  paths: DesktopPaths.Resolved
  displays: Displays
  openExternal: (url: string) => void
  // PMT [261231]: 小窗常驻，仅退出时允许真正关闭，其余关闭一律隐藏。
  isQuitting: () => boolean
}) {
  const stored = getStore()
  const saved = readWindowState(stored, MINI_WINDOW_ID)
  const state = miniState(saved)
  const appearance = windowAppearance(deps.path, deps.paths)

  // PMT [261231]: 小窗用自绘顶栏，不显示系统标题栏和 Windows 原生 caption 覆盖层。
  const frame: BrowserWindowConstructorOptions =
    process.platform === "darwin" ? { titleBarStyle: "hidden" } : { frame: false, titleBarOverlay: false }

  const win = new BrowserWindow({
    x: state.x,
    y: state.y,
    width: state.width,
    height: state.height,
    show: false,
    autoHideMenuBar: true,
    resizable: true,
    // PMT [261231]: 小窗是专用轻量界面，限制最大宽度避免拖宽后跳出小窗布局。
    minWidth: 320,
    maxWidth: 767,
    minHeight: 400,
    minimizable: true,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    ...appearance,
    ...frame,
    webPreferences: {
      ...appearance.webPreferences,
      additionalArguments: windowArguments(MINI_WINDOW_ID, "mini"),
    },
  })

  // PMT [261231]: macOS 隐藏红黄绿原生按钮，统一由小窗顶栏的图钉/最小化/关闭按钮控制。
  if (process.platform === "darwin") win.setWindowButtonVisibility(false)

  // PMT [261231]: 小窗需要稳定压在其它应用之上，用 floating 层级而不是普通置顶。
  win.setAlwaysOnTop(true, "floating")

  allowRendererPermissions(win)
  wireNavigationPolicy(win, deps.openExternal)
  wireRendererHeaders(win)
  // PMT [261231]: 小窗常驻，close 拦截为 hide；只有应用退出时放行真正关闭。
  manageWindowState(win, stored, MINI_WINDOW_ID, state, deps.displays, true)

  // PMT [261231]: 小窗启动预建但不显示，避免每次唤起重建；等 ready 后再响应 show 请求。
  let ready = false
  let pendingShow = false

  const show = () => {
    if (win.isDestroyed()) return

    if (!ready) {
      pendingShow = true

      return
    }

    win.show()
  }

  // PMT [261231]: 再次按快捷键切换显隐时只隐藏，不销毁常驻小窗。
  const hide = () => {
    if (win.isDestroyed()) return

    pendingShow = false
    win.hide()
  }

  win.once("ready-to-show", () => {
    ready = true

    if (!pendingShow || win.isDestroyed()) return

    pendingShow = false
    win.show()
  })

  // PMT [261231]: 关闭小窗只隐藏，避免销毁后每次唤起都要重建 renderer；退出时放行。
  win.on("close", (event) => {
    if (deps.isQuitting()) return

    event.preventDefault()
    win.hide()
  })

  // PMT [261231]: dev 模式下渲染器打包完成前 dev server 只回打包占位页，常驻小窗如果提前加载会永久停在占位页；
  // 等真实应用文档就绪后再 load，保证预热的小窗永远不出现 Vite 加载页。
  const devUrl = process.env.ELECTRON_RENDERER_URL

  if (!devUrl) {
    loadWindow(win, "index.html")
  } else {
    const url = new URL("index.html", devUrl).toString()
    // PMT [270102]: 用结构化响应头判断占位页，并限制等待次数，超时记录错误而不是永久轮询。
    const maxAttempts = 400
    let attempts = 0

    const waitForRenderer = (): void => {
      if (win.isDestroyed()) return

      if (attempts >= maxAttempts) {
        console.error("[mini] renderer bundle did not become ready in time", { url })

        return
      }

      attempts++

      fetch(url, { headers: { Accept: "text/html" } })
        .then((response) => {
          if (win.isDestroyed()) return

          if (response.ok && response.headers.get("x-vulkara-bundling") !== "1") {
            void win.loadURL(url)

            return
          }

          setTimeout(waitForRenderer, 300)
        })
        .catch(() => setTimeout(waitForRenderer, 300))
    }

    waitForRenderer()
  }

  return { win, show, hide }
}
