import type { Platform } from "@vulkara/app/desktop"
import type { ElectronAPI } from "../api-types"
import type { DiagnosticsMainSnapshot } from "../../shared/diagnostics"
import type { UpdateState } from "../../shared/ipc-rpc/update"
import { setPinchZoomEnabled, setZoomLevel, webviewZoom, zoomLevel } from "../window/zoom"
import { windowFullscreen } from "../window/fullscreen"
import { DragCancelEvent } from "../../shared/ipc-transport"
import { createPluginBridge } from "../plugins"
import { createDesktopFiles } from "./files"
import { createDesktopFonts } from "./fonts"
import { createDesktopMenuAction } from "./menu"
import { createDesktopNotify } from "./notifications"
import { createDesktopStorage } from "./storage"

export type DesktopWindowState = {
  id: string
  version: string
}

/**
 * The desktop platform plus readings the shared `Platform` type does not declare yet. Consumers that
 * only know `Platform` keep working; diagnostics reads this by its narrower type.
 */
export type DesktopPlatform = Platform & {
  readDiagnosticsMain(): Promise<DiagnosticsMainSnapshot>
  updateCheck(): Promise<UpdateState>
  updateDownload(): Promise<UpdateState>
  updateOpen(): Promise<boolean>
}

export function createDesktopPlatform(api: ElectronAPI, windowState: DesktopWindowState): DesktopPlatform {
  const os = desktopOS()

  return {
    platform: "desktop",
    os,
    version: windowState.version,
    windowID: windowState.id,
    ...createDesktopFiles(api, os),
    ...createDesktopFonts(),
    ...createDesktopStorage(api),
    exportDebugLogs: () => api.exportDebugLogs(),
    writeDiagnostics: (input) => api.writeDiagnostics(input),
    readDiagnosticsMain: () => api.readDiagnosticsMain(),
    updateCheck: () => api.updateCheck(),
    updateDownload: () => api.updateDownload(),
    updateOpen: () => api.updateOpen(),
    setForceFocus: (enabled) => api.setForceFocus(enabled),
    recordFatalRendererError: (error) => api.recordFatalRendererError(error),
    restart: async () => api.relaunch(),
    notify: createDesktopNotify(api),
    fetch: (input, init) => {
      if (input instanceof Request) return fetch(input)

      return fetch(input, init)
    },
    webviewZoom,
    zoomLevel,
    setZoomLevel,
    windowFullscreen,
    requestMicrophone: () => api.requestMicrophone(),
    setVoiceCallActive: (active) => api.setVoiceCallActive(active),
    setTrafficLightsPosition: (position) => api.setTrafficLightsPosition(position),
    setTitlebarControls: (color) => api.setTitlebarControls(color),
    getPinchZoomEnabled: () => api.getPinchZoomEnabled(),
    setPinchZoomEnabled,
    getSpellcheckEnabled: () => api.getSpellcheckEnabled(),
    setSpellcheckEnabled: (enabled) => api.setSpellcheckEnabled(enabled),
    onDragCancel: (callback) => {
      window.addEventListener(DragCancelEvent, callback)

      return () => window.removeEventListener(DragCancelEvent, callback)
    },
    runDesktopMenuAction: createDesktopMenuAction(api),
    setDesktopMenuToggle: (toggle, enabled) => api.setMenuToggle(toggle, enabled),
    showContextMenu: (items, position) => api.showContextMenu(items, position),
    pickKnowledgeSources: () => api.pickKnowledgeSources(),
    importKnowledgePaths: (input) => api.importKnowledgePaths(input),
    knowledgeImportStatus: (libraryID) => api.knowledgeImportStatus(libraryID),
    onKnowledgeImportProgress: (callback) => api.onKnowledgeImportProgress(callback),
    resumeKnowledgeSync: () => api.resumeKnowledgeSync(),
    markKnowledgeSynced: (input) => api.markKnowledgeSynced(input),
    forgetKnowledgeFiles: (input) => api.forgetKnowledgeFiles(input),
    onKnowledgeLocalChanges: (callback) => api.onKnowledgeLocalChanges(callback),
    checkAppExists: async (appName) => {
      return api.checkAppExists(appName)
    },
    plugins: createPluginBridge(),
  }
}

function desktopOS() {
  if (navigator.userAgent.includes("Mac")) return "macos"

  if (navigator.userAgent.includes("Windows")) return "windows"

  if (navigator.userAgent.includes("Linux")) return "linux"

  return undefined
}
