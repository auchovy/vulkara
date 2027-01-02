import { randomUUID } from "node:crypto"
import { app, BrowserWindow, screen } from "electron"
import { Effect, Path } from "effect"
import { openExternalURL } from "../files"
import { scoped } from "../native/logging"
import { DesktopPaths } from "../paths"
import { DesktopStorage } from "../storage"
import { getStore } from "../storage/store"
import { WINDOW_IDS_KEY } from "../storage/keys"
import { windowDataFile } from "../../shared/ipc-transport"
import { windowArguments } from "./bootstrap"
import {
  getBackgroundColor,
  getPinchZoomEnabled,
  setBackgroundColor,
  setDockIcon,
  setPinchZoomEnabled,
  setTitlebar,
  setTitlebarControls,
  setTrafficLightsPosition,
  setZoomLevel,
  updateTitlebar,
  windowAppearance,
  wireFocus,
  wireFullscreen,
  wireReload,
  wireZoom,
} from "./appearance"
// PMT [261231]: 小窗与主窗口共用焦点工具，并引入独立小窗创建模块。
import { focusWindow } from "./focus"
import { createMiniWindow } from "./mini"
import { registerRendererProtocol, setProtocolReporter } from "./protocol"
import { loadWindow } from "./scheme"
import { createWindowRegistry } from "./registry"
import { windowRecovery } from "./recovery"
import { createRevealDriver } from "./reveal-machine"
import { restoreEarlyWindow, type EarlyWindow } from "./early"
import { manageWindowState, readWindowState, resolveWindowState, windowStateKey } from "./window-state"
import { allowRendererPermissions, wireNavigationPolicy, wireRendererHeaders } from "./security"

const revealDrivers = new WeakMap<BrowserWindow, ReturnType<typeof createRevealDriver>>()

const displays = {
  all: () => screen.getAllDisplays().map((display) => display.bounds),
  primary: () => screen.getPrimaryDisplay().bounds,
  matching: (bounds: Electron.Rectangle) => screen.getDisplayMatching(bounds).bounds,
}

const registry = createWindowRegistry<BrowserWindow>({
  read: () => getStore().get(WINDOW_IDS_KEY),
  write: (ids) => getStore().set(WINDOW_IDS_KEY, ids),
})

const opened = new Set<(win: BrowserWindow, id: string) => void>()

let relaunchHandler = () => {
  setAppQuitting()
  app.relaunch()
  app.exit(0)
}

export {
  getBackgroundColor,
  getPinchZoomEnabled,
  registerRendererProtocol,
  setProtocolReporter,
  setBackgroundColor,
  setDockIcon,
  setPinchZoomEnabled,
  setTitlebar,
  setTitlebarControls,
  setTrafficLightsPosition,
  setZoomLevel,
  updateTitlebar,
}

export function setRelaunchHandler(handler: () => void) {
  const previous = relaunchHandler
  relaunchHandler = handler

  return () => {
    if (relaunchHandler === handler) relaunchHandler = previous
  }
}

export function setAppQuitting(quitting = true) {
  registry.setQuitting(quitting)
}

export function getLastFocusedWindow() {
  const focused = BrowserWindow.getFocusedWindow()

  if (focused) return focused
  const win = registry.lastFocused()

  if (!win || win.isDestroyed()) return null

  return win
}

export function getWindowByID(id: string) {
  const win = registry.get(id)

  if (!win || win.isDestroyed()) return null

  return win
}

/** The persistent id of an app window, or undefined for popups and other native windows. */
export function getWindowID(win: BrowserWindow) {
  // An open window's id stays in the persisted list until it closes.
  return registry.persisted().find((id) => registry.get(id) === win)
}

/** App windows that host the renderer, excluding popups and other native windows. */
export function getMainWindows() {
  return registry.list().filter((win) => !win.isDestroyed())
}

/** Runs for each app window as it registers, before its renderer loads. */
export function onMainWindow(listener: (win: BrowserWindow, id: string) => void) {
  opened.add(listener)

  return () => {
    opened.delete(listener)
  }
}

export function setWindowThemeReady(win: BrowserWindow) {
  revealDrivers.get(win)?.dispatch({ type: "theme.ready" })
}

export const mainWindows = Effect.fn("Window.make")(function* () {
  const path = yield* Path.Path
  const paths = yield* DesktopPaths.resolve
  const storage = yield* DesktopStorage.Service
  const runFork = Effect.runForkWith(yield* Effect.context())
  const wireWindowRecovery = yield* windowRecovery

  // The entry module created and showed the first restored window on ready; it is adopted here,
  // before any renderer loads, so the user never waited for the layers to see a window.
  const restore = () =>
    restoreEarlyWindow({
      ids: registry.persisted(),
      fallbackId: randomUUID(),
      openExternal: (url) => runFork(openExternalURL(url)),
    }).map((step) => create(step.id, step.kind === "adopt" ? step.entry : undefined))

  const create = (id: string = randomUUID(), early?: EarlyWindow) => {
    const state = early?.state ?? resolveWindowState(readWindowState(getStore(), id), { width: 1280, height: 800 }, displays)
    const appearance = windowAppearance(path, paths)

    const win =
      early?.win ??
      new BrowserWindow({
        x: state.x,
        y: state.y,
        width: state.width,
        height: state.height,
        show: false,
        autoHideMenuBar: true,
        ...appearance,
        webPreferences: {
          ...appearance.webPreferences,
          additionalArguments: windowArguments(id),
        },
      })

    // The early window was secured and loaded when it was created.
    if (!early) {
      allowRendererPermissions(win)
      wireNavigationPolicy(win, (url) => runFork(openExternalURL(url)))
      wireRendererHeaders(win)
      manageWindowState(win, getStore(), id, state, displays)
    }

    // A sandbox stays on its own Space and never pulls itself forward: the developer's dev window may be
    // fullscreen, and covering it or stealing its focus interrupts their work. It is still driven over CDP,
    // so it keeps drawing while another window covers it (the Chromium switches are in configure.ts).
    const sandbox = process.env.VULKARA_DESKTOP_SANDBOX === "1"

    if (sandbox) win.webContents.setBackgroundThrottling(false)

    // macOS needs `steal` to activate from another app, which is what pulls a covered window forward.
    const bringForward = () => {
      if (sandbox || app.isPackaged || process.env.VULKARA_TEST_ONBOARDING !== "1") return

      focusWindow(win, app)
    }

    const reveal = createRevealDriver({
      early: !!early,
      show: (reason) => {
        if (win.isDestroyed()) return

        if (sandbox) win.showInactive()
        else win.show()

        bringForward()
        runFork(Effect.logInfo("main window visible", reason === "ready" ? { window: id } : { window: id, reason }))
      },
    })

    revealDrivers.set(win, reveal)

    wireWindowRecovery(win, id, {
      relaunch: () => relaunchHandler(),
      reveal: () => reveal.dispatch({ type: "recovery.requested" }),
    })
    register(win, id)
    wireFullscreen(win)
    wireReload(win)
    wireFocus(win)

    if (!early) loadWindow(win, "index.html")
    wireZoom(win)

    // A development run exists to be inspected: every window opens its own detached DevTools window.
    // The desktop launcher runs unpackaged, so packaged builds never open one. A sandbox is scripted
    // instead, and a detached DevTools window would cover the app window and hide the page from the driver.
    if (!app.isPackaged && !sandbox && process.env.VULKARA_DESKTOP_DISABLE_DEVTOOLS !== "1")
      win.webContents.openDevTools({ mode: "detach" })

    if (early) {
      bringForward()
      runFork(Effect.logInfo("main window visible", { window: id, shownAt: early.shownAt }))
    }

    const contentReady = () => reveal.dispatch({ type: "content.ready" })

    win.once("ready-to-show", contentReady)

    if (process.platform === "linux") win.webContents.once("did-finish-load", contentReady)
    win.once("closed", () => {
      reveal.dispatch({ type: "window.closed" })
      revealDrivers.delete(win)
    })

    return win
  }

  const register = (win: BrowserWindow, id: string) => {
    registry.register(id, win)
    win.on("focus", () => registry.focused(id))
    // Windows emits session-end, but not before-quit, during shutdown and logoff.
    win.on("session-end", () => registry.setQuitting())
    win.on("closed", () => {
      if (!registry.closed(id)) return
      runFork(
        Effect.gen(function* () {
          yield* Effect.try(() => storage.state.clear(windowDataFile(id)))
          yield* Effect.try(() => getStore().delete(windowStateKey(id)))
        }).pipe(
          Effect.catch((error) => scoped("window", Effect.logError("failed to clean window state", { id, error }))),
        ),
      )
    })
    opened.forEach((listener) => listener(win, id))
  }

  // PMT [261231]: 小窗常驻：启动时预建隐藏，快捷键只负责显示聚焦；关闭只隐藏，不进 registry。
  let mini: { win: BrowserWindow; show: () => void; hide: () => void } | undefined

  const ensureMini = () => {
    if (mini && !mini.win.isDestroyed()) return mini

    const created = createMiniWindow({
      path,
      paths,
      displays,
      openExternal: (url) => runFork(openExternalURL(url)),
      isQuitting: () => registry.isQuitting(),
    })

    mini = created
    created.win.on("closed", () => {
      if (mini === created) mini = undefined
    })

    return created
  }

  const prepareMini = () => {
    ensureMini()
  }

  const openMini = () => {
    const created = ensureMini()

    // PMT [261231]: 快捷键改为切换显隐：小窗可见时再次按下直接隐藏。
    if (created.win.isVisible() && !created.win.isMinimized()) {
      created.hide()

      return created.win
    }

    created.show()
    focusWindow(created.win, app)

    return created.win
  }

  // PMT [261231]: 暴露 openMini 与 prepareMini 给生命周期注册快捷键并在启动时预热小窗。
  return { create, restore, openMini, prepareMini }
})
