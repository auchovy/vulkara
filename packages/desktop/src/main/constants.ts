import { app } from "electron"

type Channel = "local" | "dev" | "beta" | "prod"

const raw = import.meta.env.VULKARA_CHANNEL

export const CHANNEL: Channel = raw === "local" || raw === "dev" || raw === "beta" || raw === "prod" ? raw : "dev"

export const VERSION = app.isPackaged ? app.getVersion() : (process.env.VULKARA_VERSION ?? app.getVersion())

const appNames: Record<string, string> = {
  dev: "Vulkara Dev",
  beta: "Vulkara Beta",
  prod: "Vulkara",
}

const appIDs: Record<string, string> = {
  dev: "changhong.vulkara.desktop.dev",
  beta: "changhong.vulkara.desktop.beta",
  prod: "changhong.vulkara.desktop",
}

// Local renderer/server mode keeps the dev application identity.
export const APP_NAME = app.isPackaged ? appNames[CHANNEL] : "Vulkara Dev"

export const APP_ID = app.isPackaged ? appIDs[CHANNEL] : "changhong.vulkara.desktop.dev"
