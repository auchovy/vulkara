import { app } from "electron"

type Channel = "local" | "dev" | "beta" | "prod"

const raw = import.meta.env.VULKARA_CHANNEL

export const CHANNEL: Channel = raw === "local" || raw === "dev" || raw === "beta" || raw === "prod" ? raw : "dev"

export const VERSION = app.isPackaged ? app.getVersion() : (process.env.VULKARA_VERSION ?? app.getVersion())

const appNames = {
  local: "Vulkara Dev",
  dev: "Vulkara Dev",
  beta: "Vulkara Beta",
  prod: "Vulkara",
} as const satisfies Record<Channel, string>

const appIDs = {
  local: "changhong.vulkara.desktop.dev",
  dev: "changhong.vulkara.desktop.dev",
  beta: "changhong.vulkara.desktop.beta",
  prod: "changhong.vulkara.desktop",
} as const satisfies Record<Channel, string>

// Local renderer/server mode keeps the dev application identity.
// A sandbox overrides both through the environment; the bundle identity has to match, because macOS takes the
// Dock and app-switcher name from `Info.plist` and ignores `app.setName()`.
export const APP_NAME = app.isPackaged ? appNames[CHANNEL] : (process.env.VULKARA_DESKTOP_APP_NAME ?? "Vulkara Dev")

export const APP_ID = app.isPackaged
  ? appIDs[CHANNEL]
  : (process.env.VULKARA_DESKTOP_APP_ID ?? "changhong.vulkara.desktop.dev")

/**
 * The distribution service this build reads its plugin catalog from. It ships in the binary because a packaged app
 * launched from Finder inherits no environment of its own; `VULKARA_REGISTRY_URL` and `VULKARA_REGISTRY_TOKEN`
 * override both values, so a developer can point at a local distribution service without rebuilding.
 */
export const REGISTRY_URL = "https://distribution.tianhan.cc"

export const REGISTRY_TOKEN = "c4e17b33"

