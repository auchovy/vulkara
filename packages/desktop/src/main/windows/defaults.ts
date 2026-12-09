import { resolveThemeVariant } from "@vulkara/ui/theme/resolve"
import type { DesktopTheme } from "@vulkara/ui/theme/types"
import { desktopZoomFactor, desktopZoomLevels } from "@vulkara/app/desktop-menu"
import { nativeTheme, type BrowserWindowConstructorOptions } from "electron"
import { Predicate } from "effect"
import oc2ThemeJson from "../../../../ui/src/theme/themes/oc-2.json"
import { BACKGROUND_COLOR_KEY, ZOOM_LEVEL_KEY } from "../storage/keys"
import { getStore } from "../storage/store"

// Frame defaults shared by the early window (created on ready, before the renderer exists) and the
// full window setup in appearance.ts, so both draw the same frame.

// SAFETY: oc-2.json is the bundled default theme, which the UI package loads as a DesktopTheme too.
const oc2Theme = oc2ThemeJson as DesktopTheme

// The Windows overlay that draws the caption buttons: 40px tall on screen, the band the reference desktop app gives
// its caption row. It is a screen measurement, not a CSS one, so `titlebarOverlay` divides it by the window zoom; the
// renderer reads the same band back through `env(titlebar-area-height)` and draws its strip at exactly that height.
export const titlebarHeight = 40

export function tone() {
  return nativeTheme.shouldUseDarkColors ? "dark" : "light"
}

// The colour the renderer reported on its last run, or the default theme's for the system tone, so
// a window shown before the renderer paints already has the right background. Resolving a palette
// costs tens of milliseconds before the first window, so it only happens when nothing is stored.
export function storedBackgroundColor() {
  const saved = savedBackgroundColor()

  if (saved !== undefined) return saved
  const dark = tone() === "dark"

  return resolveThemeVariant(dark ? oc2Theme.dark : oc2Theme.light, dark)["background-base"]
}

// The colour the renderer reported on its last run, if it ever did.
export function savedBackgroundColor() {
  const stored = getStore().get(BACKGROUND_COLOR_KEY)

  return Predicate.isString(stored) ? stored : undefined
}

// The zoom level chosen in settings or with Zoom In and Zoom Out, or 100% when none was saved.
export function storedZoomLevel() {
  const stored = getStore().get(ZOOM_LEVEL_KEY)

  return desktopZoomLevels.find((level) => level === stored) ?? 1
}

// The web contents zoom factor that level renders at. Chrome sizing takes this factor, never the level.
export function storedZoomFactor() {
  return desktopZoomFactor(storedZoomLevel())
}

export function titlebarOverlay(mode: "light" | "dark" = tone(), factor = 1) {
  return {
    // Transparent: the replica paints its own opaque titlebar across the top, and an opaque overlay would cover
    // everything under it, including the app menu and the tab strip. The window itself is opaque on Windows, so
    // nothing behind the chrome shows through.
    color: "#00000000",
    symbolColor: mode === "dark" ? "white" : "black",
    // Chromium scales the overlay by the window zoom, so the request is divided by it: a 135% window would otherwise
    // stretch the three buttons into a 54px band. The floor keeps the symbols inside the band.
    height: Math.max(24, Math.round(titlebarHeight / factor)),
  }
}

// macOS and Windows hide the titlebar; Windows draws its window controls in an overlay sized to the window zoom so
// the band stays 40px tall on screen.
export function platformFrame(mode: "light" | "dark", factor: number) {
  const frame: BrowserWindowConstructorOptions = {}

  if (process.platform === "darwin") {
    frame.titleBarStyle = "hidden"
    frame.trafficLightPosition = { x: 14, y: 14 }
    // The replica shell paints its own opaque surface. A window-level vibrancy material made WindowServer
    // composite a full-window blur on every frame, which cost more than the chrome gained from showing the
    // wallpaper through it.
    frame.backgroundColor = mode === "dark" ? "#141414" : "#f7f7f7"
  }

  if (process.platform === "win32") {
    frame.frame = false
    frame.titleBarStyle = "hidden"
    frame.titleBarOverlay = titlebarOverlay(mode, factor)
    // The replica shell is a square sheet on Windows, so Windows should not round the window underneath it.
    frame.roundedCorners = false
    // Windows stays opaque: its acrylic reads as a grey film over the desktop rather than glass, so the chrome paints
    // its own solid tint and the window never samples the wallpaper. The fallback colour is neutral on purpose: the
    // caption strip's tint is a neutral grey, and a slightly cool background showed through it as a blue cast on a
    // window whose chrome is otherwise neutral.
    frame.backgroundColor = mode === "dark" ? "#0c0c0e" : "#f5f5f5"
  }

  if (process.platform === "linux") {
    // Linux ships no system material: a transparent window would show the desktop unfiltered through the chrome,
    // so the shell gets the same opaque surface the other platforms use.
    frame.backgroundColor = mode === "dark" ? "#141414" : "#f7f7f7"
  }

  return frame
}
