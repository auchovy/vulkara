import type { DesktopMenuAction, DesktopMenuToggle, DesktopZoomLevel } from "@vulkara/app/desktop-menu"
import type { DesktopNativeBundle } from "@vulkara/app/i18n/desktop-native"
import type { UpdateState } from "../shared/ipc-rpc/update"
import type { WindowBootstrap } from "../shared/window-bootstrap"
import type { DiagnosticsMainSnapshot } from "../shared/diagnostics"
import type {
  ClipboardImage,
  DirectoryPickerOptions,
  FatalRendererError,
  FilePickerOptions,
  PickedFiles,
  SaveFilePickerOptions,
  ServerReadyData,
  TitlebarTheme,
} from "../shared/ipc-contract"

/** One entry of a native context menu shown by the main process. */
export type ContextMenuItem = {
  id?: string
  label?: string
  type?: "normal" | "separator"
  enabled?: boolean
  /** Electron accelerator shown at the trailing edge of the row, e.g. "Alt+CmdOrCtrl+R". */
  accelerator?: string
  /** Key into the desktop menu glyph table, e.g. "pencil" for Rename. */
  icon?: string
  /** Nested rows; the entry shows a submenu instead of acting as a click target. */
  submenu?: ContextMenuItem[]
}

/** One kept document's text, read by the main process and uploaded to the server. */
export type KnowledgeDocument = {
  path: string
  name: string
  kind: "document" | "spreadsheet" | "text"
  size: number
  /** Folder the document was imported from; empty for a file imported on its own. */
  root: string
  /** Absolute path of the original document, kept to show where it came from. */
  source: string
  /** Whitespace-insensitive digest of the text, so a later import skips the same content. */
  hash: string
  /** 64-bit SimHash as 16 hex characters, used to catch near-duplicates. */
  signature: string
  /** Length of the normalised text, so short fingerprints are not treated as similar. */
  length: number
  text: string
}

/** What one import looked at, kept and dropped. */
export type KnowledgeImportStats = {
  scanned: number
  kept: number
  /** Files whose content already existed in the library. */
  duplicates: number
  /** Files whose content nearly matched an existing document. */
  similar: number
  /** Non-documents, empty files and documents whose text could not be read. */
  skipped: number
}

/** Why one file was left out of a library. */
export type KnowledgeDiscardReason = "duplicate" | "similar" | "unsupported" | "noise" | "tooLarge" | "empty"

export type KnowledgeDiscard = {
  reason: KnowledgeDiscardReason
  /** Absolute path of the original file. */
  path: string
  name: string
  /** Library path of the document this one duplicated or nearly matched. */
  matched?: string
}

/** The identity of a document the library already holds; the server owns that list. */
export type KnownDocument = {
  path: string
  /** Absolute path of the original file, so a file at a known source is updated instead of deduplicated. */
  source: string
  hash: string
  signature: string
  length: number
}

/** Changed local files for one library, read by the main process and uploaded by the renderer. */
export type KnowledgeLocalChange = {
  libraryID: string
  /** Folders and files the documents came from. */
  sources: string[]
  documents: KnowledgeDocument[]
}

export type KnowledgeImportResult = {
  documents: ReadonlyArray<KnowledgeDocument>
  stats: KnowledgeImportStats
  discards: ReadonlyArray<KnowledgeDiscard>
}

/** One step of an import, reported while it runs. */
export type KnowledgeImportProgress = {
  libraryID: string
  /** `scan` walks folders, `convert` reads documents, `dedupe` compares them, `done` ends the run. */
  stage: "scan" | "convert" | "dedupe" | "done"
  /** Folder being walked, or the document being read. */
  current: string
  processed: number
  /** Zero while a folder is still being walked. */
  total: number
  kept: number
  duplicates: number
  similar: number
  skipped: number
}

export type ElectronAPI = {
  awaitInitialization(): Promise<ServerReadyData>
  updateCheck(): Promise<UpdateState>
  updateDownload(): Promise<UpdateState>
  updateOpen(): Promise<boolean>
  reconnectService(signal?: AbortSignal): Promise<ServerReadyData>
  onSidecarChanged(cb: (data: ServerReadyData) => void): () => void
  readyDeepLinks(): void
  acknowledgeDeepLinks(attempt: number): void
  isFirstLaunchOnboardingPending(): Promise<boolean>
  finishFirstLaunchOnboarding(createDefaultProject: boolean): Promise<string | null>
  checkAppExists(appName: string): Promise<boolean>
  resolveAppPath(appName: string): Promise<string | null>
  storeItems(name: string): Promise<{ items: Record<string, string>; revision: number }>
  storeUpdate(name: string, insert: Record<string, string>, remove: string[]): Promise<number>
  storeClear(name: string): Promise<void>
  onStoreChanged(
    cb: (name: string, insert: Record<string, string>, remove: string[], revision: number) => void,
  ): () => void
  draftGet(key: string): Promise<string | null>
  draftSet(key: string, value: string, strict: boolean): Promise<string[]>
  draftDelete(key: string): Promise<void>
  draftBlobPut(data: ArrayBuffer): Promise<string>
  draftBlobGet(id: string): Promise<ArrayBuffer | null>
  getWindowID(): string
  getWindowBootstrap(): WindowBootstrap
  themeReady(): Promise<void>
  onMenuCommand(cb: (id: string) => void): () => void
  onDeepLink(cb: (delivery: { attempt: number; urls: string[] }) => void): () => void
  openDirectoryPicker(opts?: DirectoryPickerOptions): Promise<string | string[] | null>
  openFilePicker(opts?: FilePickerOptions): Promise<PickedFiles | null>
  readPickedFile(token: string, path: string): Promise<ArrayBuffer>
  releasePickedFiles(token: string): Promise<void>
  getPathForFile(file: File): string
  saveFile(opts: SaveFilePickerOptions, content: string): Promise<boolean>
  openExternal(url: string): void
  openBrowser(url: string): Promise<boolean>
  openLocalFile(url: string): void
  openPath(path: string, app?: string): Promise<string | undefined>
  revealPath(path: string): Promise<boolean>
  readClipboardImage(): Promise<ClipboardImage | null>
  readClipboardFilePaths(): Promise<string[]>
  writeClipboardText(text: string): Promise<void>
  getWindowFocused(): Promise<boolean>
  requestMicrophone(): Promise<boolean>
  setVoiceCallActive(active: boolean): Promise<void>
  getWindowFullscreen(): Promise<boolean>
  onWindowFullscreenChanged(cb: (fullscreen: boolean) => void): () => void
  setWindowFocus(): Promise<void>
  showWindow(): Promise<void>
  relaunch(): void
  getZoomFactor(): Promise<number>
  setZoomFactor(factor: number): Promise<void>
  getPinchZoomEnabled(): Promise<boolean>
  setPinchZoomEnabled(enabled: boolean): Promise<void>
  onPinchZoomEnabledChanged(cb: (enabled: boolean) => void): () => void
  getZoomLevel(): Promise<DesktopZoomLevel>
  setZoomLevel(level: DesktopZoomLevel): Promise<void>
  onZoomChanged(cb: (zoom: { factor: number; level: DesktopZoomLevel }) => void): () => void
  setTitlebar(theme: TitlebarTheme): Promise<void>
  setTitlebarControls(color: string | undefined): Promise<void>
  setTrafficLightsPosition(position: { x: number; y: number }): Promise<void>
  // PMT [261231]: 小窗顶栏的置顶/最小化/关闭控制。
  getWindowAlwaysOnTop(): Promise<boolean>
  setWindowAlwaysOnTop(alwaysOnTop: boolean): Promise<boolean>
  minimizeWindow(): Promise<void>
  closeWindow(): Promise<void>
  runDesktopMenuAction(action: DesktopMenuAction): Promise<void>
  setMenuToggle(toggle: DesktopMenuToggle, enabled: boolean): Promise<void>
  showContextMenu(items: ContextMenuItem[], position?: { x: number; y: number }): Promise<string | undefined>
  pickKnowledgeSources(): Promise<{ paths: string[] }>
  importKnowledgePaths(input: {
    libraryID: string
    paths: string[]
    known: ReadonlyArray<KnownDocument>
  }): Promise<KnowledgeImportResult>
  knowledgeImportStatus(libraryID: string): Promise<{ progress: KnowledgeImportProgress | null }>
  onKnowledgeImportProgress(cb: (progress: KnowledgeImportProgress) => void): () => void
  /** Watch every imported library and return whatever changed while the app was closed (desktop only) */
  resumeKnowledgeSync(): Promise<{ libraries: KnowledgeLocalChange[] }>
  /** Report the files the server now holds, so the local record stops treating them as pending (desktop only) */
  markKnowledgeSynced(input: { libraryID: string; paths: string[] }): Promise<{ synced: number }>
  /** A document left the library; keep later scans from importing its source file again (desktop only) */
  forgetKnowledgeFiles(input: { libraryID: string; paths: string[] }): Promise<{ removed: number }>
  /** A watched local file changed and is ready to upload (desktop only) */
  onKnowledgeLocalChanges(cb: (change: KnowledgeLocalChange) => void): () => void
  setBackgroundColor(color: string): Promise<void>
  exportDebugLogs(): Promise<string>
  /** Write a renderer diagnostics dump under the app's diagnostics folder; resolves with its absolute path. */
  writeDiagnostics(input: { name: string; content: string }): Promise<string>
  /** Read the main-process capture that a dump carries under `sections.main`. */
  readDiagnosticsMain(): Promise<DiagnosticsMainSnapshot>
  setForceFocus(enabled: boolean): Promise<void>
  getSpellcheckEnabled(): Promise<boolean>
  setSpellcheckEnabled(enabled: boolean): Promise<void>
  recordFatalRendererError(error: FatalRendererError): Promise<void>
  setNativeTranslations(bundle: DesktopNativeBundle): Promise<void>
}
