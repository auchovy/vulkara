import { Option, Schema } from "effect"
import type { BrowserWindow, Rectangle } from "electron"
import type { SettingsStore } from "../storage/store"

// Remembers a window's bounds and maximized / fullscreen flags across launches, one settings row per window, so
// existing profiles restore where they were.

export type WindowState = {
  x?: number
  y?: number
  width: number
  height: number
  displayBounds?: Rectangle
  isMaximized?: boolean
  isFullScreen?: boolean
}

export type Displays = {
  all: () => Rectangle[]
  primary: () => Rectangle
  matching: (bounds: Rectangle) => Rectangle
}

const StateFile = Schema.Struct({
  x: Schema.optional(Schema.Int),
  y: Schema.optional(Schema.Int),
  width: Schema.optional(Schema.Int),
  height: Schema.optional(Schema.Int),
  displayBounds: Schema.optional(
    Schema.Struct({ x: Schema.Int, y: Schema.Int, width: Schema.Int, height: Schema.Int }),
  ),
  isMaximized: Schema.optional(Schema.Boolean),
  isFullScreen: Schema.optional(Schema.Boolean),
})

// Every launch opens maximized on every channel, so a saved window size never decides how the client
// opens. `maximize` is not fullscreen: macOS keeps the traffic lights and stops at the Dock, Windows
// matches the maximize button. The saved bounds still earn their keep for one thing only: Electron
// maximizes onto the display under the window's normal bounds, so a multi-monitor profile still opens
// on the screen it was last on. A saved fullscreen mode is a state the user chose, so it wins.
export function resolveWindowState(
  saved: Partial<WindowState> | undefined,
  defaults: { width: number; height: number },
  displays: Displays,
): WindowState {
  const placement = placeWindowState(saved, defaults, displays)

  return placement.isFullScreen ? placement : { ...placement, isMaximized: true }
}

// Bounds are only trusted when they still fit on one of the current displays; otherwise the window
// falls back to the default size on the primary display. The flags are kept in every fallback so
// `manageWindowState` restores the same mode on the same screen.
function placeWindowState(
  saved: Partial<WindowState> | undefined,
  defaults: { width: number; height: number },
  displays: Displays,
): WindowState {
  if (!saved) return { width: defaults.width, height: defaults.height }

  if (!hasBounds(saved)) {
    return saved.isMaximized || saved.isFullScreen
      ? { ...saved, width: defaults.width, height: defaults.height }
      : { width: defaults.width, height: defaults.height }
  }

  const savedDisplay = saved.displayBounds

  if (!savedDisplay) return saved
  const all = displays.all()

  // Normal bounds are only recorded while the window is restored, so a window maximized on another
  // display keeps x/y on the display it was restored on. maximize() uses the display under the normal
  // bounds, so move them onto the saved display while it is still connected.
  const target =
    saved.isMaximized || saved.isFullScreen ? all.find((bounds) => sameBounds(bounds, savedDisplay)) : undefined

  if (target && !within(saved, target)) {
    const width = Math.min(saved.width, target.width)
    const height = Math.min(saved.height, target.height)

    return {
      ...saved,
      x: target.x + Math.floor((target.width - width) / 2),
      y: target.y + Math.floor((target.height - height) / 2),
      width,
      height,
    }
  }

  if (all.some((bounds) => within(saved, bounds))) return saved
  const primary = displays.primary()

  return {
    width: defaults.width,
    height: defaults.height,
    x: primary.x,
    y: primary.y,
    displayBounds: primary,
    isMaximized: saved.isMaximized,
    isFullScreen: saved.isFullScreen,
  }
}

export function windowStateKey(id: string) {
  return `windowState:${id}`
}

export function readWindowState(store: SettingsStore, id: string) {
  return Option.getOrUndefined(Schema.decodeUnknownOption(StateFile)(store.get(windowStateKey(id))))
}

// Tracks the window until it closes and writes the final state then. Bounds are recorded while
// the window is in its normal state so a maximized window restores to its previous size.
export function manageWindowState(
  win: BrowserWindow,
  store: SettingsStore,
  id: string,
  initial: WindowState,
  displays: Displays,
  // PMT [261231]: 小窗关闭被拦截为隐藏而非销毁，不会触发 closed，需要每次 close 就落盘尺寸。
  persistOnClose = false,
) {
  const state = { ...initial }

  if (state.isMaximized) win.maximize()

  if (state.isFullScreen) win.setFullScreen(true)
  let timer: ReturnType<typeof setTimeout> | undefined

  const update = () => {
    if (win.isDestroyed()) return
    const bounds = win.getBounds()

    if (!win.isMaximized() && !win.isMinimized() && !win.isFullScreen()) {
      state.x = bounds.x
      state.y = bounds.y
      state.width = bounds.width
      state.height = bounds.height
    }

    state.isMaximized = win.isMaximized()
    state.isFullScreen = win.isFullScreen()
    state.displayBounds = displays.matching(bounds)
  }

  const changed = () => {
    clearTimeout(timer)
    timer = setTimeout(update, 100)
  }

  // PMT [270102]: 关闭与隐藏前落盘共用同一份序列化逻辑。
  const save = () => {
    // JSON drops the unset optional fields, and the store keeps JSON values only.
    store.set(windowStateKey(id), JSON.parse(JSON.stringify(state)))
  }

  const closed = () => {
    clearTimeout(timer)
    win.off("resize", changed)
    win.off("move", changed)
    win.off("close", update)
    win.off("closed", closed)
    save()
  }

  win.on("resize", changed)
  win.on("move", changed)
  // PMT [261231]: 隐藏式关闭时提前保存尺寸位置，避免只隐藏不销毁导致恢复不到上次位置。
  // PMT [270102]: 落盘逻辑抽成 save，避免与 closed 重复序列化。
  win.on(
    "close",
    persistOnClose
      ? () => {
          update()
          save()
        }
      : update,
  )
  win.on("closed", closed)
}

function hasBounds(state: Partial<WindowState>): state is WindowState & Required<Pick<WindowState, "x" | "y">> {
  return state.x !== undefined && state.y !== undefined && (state.width ?? 0) > 0 && (state.height ?? 0) > 0
}

function within(state: WindowState & { x: number; y: number }, bounds: Rectangle) {
  return (
    state.x >= bounds.x &&
    state.y >= bounds.y &&
    state.x + state.width <= bounds.x + bounds.width &&
    state.y + state.height <= bounds.y + bounds.height
  )
}

function sameBounds(a: Rectangle, b: Rectangle) {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}
