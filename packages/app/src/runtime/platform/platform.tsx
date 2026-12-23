import { createSimpleContext } from "@vulkara/ui/context"
import type { AsyncStorage, SyncStorage } from "@solid-primitives/storage"
import type { Accessor } from "solid-js"
import type { DesktopMenuAction, DesktopMenuToggle, DesktopZoomLevel } from "@/shell/commands/desktop-menu"
import type { DraftStore } from "@/runtime/persistence/drafts"
import type { Bridge } from "@vulkara/vkx/gui/host"

type PickerPaths = string | string[] | null

type OpenDirectoryPickerOptions = { title?: string; multiple?: boolean }

type OpenAttachmentPickerOptions = {
  title?: string
  multiple?: boolean
  accept?: string[]
  extensions?: string[]
  defaultPath?: string
}

type OpenFilePathPickerOptions = { title?: string; multiple?: boolean; extensions?: string[] }

type SaveFilePickerOptions = { title?: string; defaultPath?: string }

/** One entry of a native context menu; a chosen entry reports its `id`. */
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

/** One kept document's text, read by the main process once and uploaded to the server. */
export type KnowledgeDocument = {
  path: string
  name: string
  size: number
  kind: "document" | "spreadsheet" | "text"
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

/**
 * The identity of a document the library already holds. The server owns the list, so the renderer
 * passes it in and the main process never keeps a copy of its own.
 */
export type KnownDocument = {
  path: string
  /** Absolute path of the original file, so a file at a known source is updated, not deduplicated. */
  source: string
  hash: string
  signature: string
  length: number
}

/** Changed local files for one library, read by the desktop main process and uploaded from here. */
export type KnowledgeLocalChange = {
  libraryID: string
  /** Folders and files the documents came from. */
  sources: string[]
  documents: KnowledgeDocument[]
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

/** One file an import left out, so the library can explain what it skipped. */
export type KnowledgeDiscard = {
  reason: KnowledgeDiscardReason
  /** Absolute path of the original file. */
  path: string
  name: string
  /** Library path of the document this one duplicated or nearly matched. */
  matched?: string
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

type PlatformName = "web" | "desktop"

type DesktopOS = "macos" | "windows" | "linux"

export type FatalRendererErrorLog = {
  error: string
  url: string
  version?: string
  platform: PlatformName
  os?: DesktopOS
}

/**
 * The main process's half of a diagnostics dump. The renderer reads only `clock`, to put both processes on one
 * timeline; every other section goes to `diagnostics.section("main", ...)` as captured.
 */
export type MainDiagnosticsSnapshot = {
  clock: { wall: number; uptime: number; capturedAt: string }
}

/** What the desktop build can move to. The web build has no installer of its own, so it never reports one. */
export type UpdateInfo = {
  status: "idle" | "available" | "downloading" | "ready" | "error"
  version?: string
  /** Whole percent while downloading; absent when the transfer reported no length. */
  percent?: number
  error?: string
}

type PlatformBase = {
  requestMicrophone?(): Promise<boolean>
  setVoiceCallActive?(active: boolean): Promise<void>
  /** App version */
  version?: string

  /** Re-reads the store for a newer release (desktop only) */
  updateCheck?(): Promise<UpdateInfo>

  /** Downloads the offered installer, reporting progress through the same state (desktop only) */
  updateDownload?(): Promise<UpdateInfo>

  /** Hands a finished download to the system installer (desktop only) */
  updateOpen?(): Promise<boolean>

  /** Names of the fonts installed on this system; the web build leaves this undefined (desktop only) */
  listSystemFonts?(): Promise<readonly string[]>

  /** Open a web or mail URL in the default system application */
  openExternal(url: string): void

  /** Open an authentication page, reporting whether the browser could be launched. */
  openBrowser?(url: string): Promise<boolean>

  /** Open a local path in a local app (desktop only) */
  openPath?(path: string, app?: string): Promise<void>

  /** Open a local file URL in its default app (desktop only) */
  openLocalFile?(url: string): void

  /** Reveal a local path in the system file manager; false when the path does not exist (desktop only) */
  revealPath?(path: string): Promise<boolean>

  /** Restart the app  */
  restart(): Promise<void>

  /** Send a system notification */
  notify(title: string, description?: string, onClick?: () => void): Promise<void>

  /** Open a native attachment picker and read selected files sequentially (desktop only) */
  openAttachmentPickerDialog?<Value>(
    opts: OpenAttachmentPickerOptions,
    onFile: (file: File) => Promise<Value>,
  ): Promise<void>

  /** Open a native file picker and return the selected paths without reading the files (desktop only) */
  openFilePathPickerDialog?(opts: OpenFilePathPickerOptions): Promise<string[] | null>

  /** Resolve the native source path for a desktop File. */
  getPathForFile?(file: File): string

  /** Read the full paths of files copied to the OS clipboard (desktop only). */
  readClipboardFilePaths?(): Promise<string[]>

  /** Observe native drag cancellation that does not reach the renderer event loop. */
  onDragCancel?(callback: () => void): () => void

  /** Open a native save file dialog and write content to the selected path (desktop only) */
  saveFile?(opts: SaveFilePickerOptions, content: string): Promise<boolean>

  /** Storage mechanism, defaults to localStorage */
  storage?: (name?: string) => SyncStorage | AsyncStorage

  /** Prompt drafts, history, and their blobs. */
  draftStore?: DraftStore

  /** Fetch override */
  fetch?: typeof fetch

  /** Webview zoom level (desktop only) */
  webviewZoom?: Accessor<number>

  /** Saved interface zoom level; a pinch can move `webviewZoom` off it (desktop only) */
  zoomLevel?: Accessor<DesktopZoomLevel>

  /** Save an interface zoom level and apply it to every window (desktop only) */
  setZoomLevel?(level: DesktopZoomLevel): Promise<void>

  /** Whether the native desktop window is fullscreen */
  windowFullscreen?: Accessor<boolean>

  /** Move the native macOS traffic lights' top-left corner, in window points (desktop only) */
  setTrafficLightsPosition?(position: { x: number; y: number }): Promise<void>

  /** Color the native window controls for a titlebar in custom colors; omit the color to follow the theme again (desktop only) */
  setTitlebarControls?(color: string | undefined): Promise<void>

  /** Get whether native pinch/Ctrl-scroll zoom gestures are enabled (desktop only) */
  getPinchZoomEnabled?(): Promise<boolean> | boolean

  /** Allow native pinch/Ctrl-scroll zoom gestures (desktop only) */
  setPinchZoomEnabled?(enabled: boolean): Promise<void> | void

  /** Get whether the native spellchecker underlines misspelled words (desktop only) */
  getSpellcheckEnabled?(): Promise<boolean>

  /** Turn the native spellchecker on or off (desktop only) */
  setSpellcheckEnabled?(enabled: boolean): Promise<void>

  /** Run a desktop-only menu action from the app chrome */
  runDesktopMenuAction?(action: DesktopMenuAction): Promise<void> | void

  /** Keep a native menu's checkbox in step with the UI toggle it mirrors (desktop only) */
  setDesktopMenuToggle?(toggle: DesktopMenuToggle, enabled: boolean): Promise<void> | void

  /** Show a native context menu at the pointer and resolve the chosen entry's id (desktop only) */
  showContextMenu?(items: ContextMenuItem[], position?: { x: number; y: number }): Promise<string | undefined>
  /** Choose folders and files together for a library import (desktop only) */
  pickKnowledgeSources?(): Promise<{ paths: string[] }>

  /** Import folders and files into a library; the kept text goes straight to the server (desktop only) */
  importKnowledgePaths?(input: {
    libraryID: string
    paths: string[]
    /** What the server already holds, so a first import on this machine still recognises its content. */
    known: ReadonlyArray<KnownDocument>
  }): Promise<{
    documents: ReadonlyArray<KnowledgeDocument>
    stats: KnowledgeImportStats
    discards: ReadonlyArray<KnowledgeDiscard>
  }>
  knowledgeImportStatus?(libraryID: string): Promise<{ progress: KnowledgeImportProgress | null }>
  onKnowledgeImportProgress?(callback: (progress: KnowledgeImportProgress) => void): () => void

  /** Watch every imported library and return what changed while the app was closed (desktop only) */
  resumeKnowledgeSync?(): Promise<{ libraries: KnowledgeLocalChange[] }>

  /** Report the files the server now holds, so the local record stops treating them as pending (desktop only) */
  markKnowledgeSynced?(input: { libraryID: string; paths: string[] }): Promise<{ synced: number }>

  /** Keep a removed document's source file from being imported again (desktop only) */
  forgetKnowledgeFiles?(input: { libraryID: string; paths: string[] }): Promise<{ removed: number }>

  /** A watched local file changed and is ready to upload (desktop only) */
  onKnowledgeLocalChanges?(callback: (change: KnowledgeLocalChange) => void): () => void

  /** Check if an editor app exists (desktop only) */
  checkAppExists?(appName: string): Promise<boolean>

  /** Read image from clipboard (desktop only) */
  readClipboardImage?(): Promise<File | null>

  /** Write text to the native clipboard (desktop only) */
  writeClipboardText?(text: string): Promise<void>

  /** Export collected diagnostic logs (desktop only) */
  exportDebugLogs?(): Promise<string>

  /** Write a renderer diagnostics dump and return its absolute path (desktop only) */
  writeDiagnostics?(input: { name: string; content: string }): Promise<string>

  /** Read the main-process half of a diagnostics dump (desktop only, dev builds) */
  readDiagnosticsMain?(): Promise<MainDiagnosticsSnapshot>

  /** Force focus styles on interactive elements through desktop devtools (desktop only) */
  setForceFocus?(enabled: boolean): Promise<void>

  /** Record a fatal renderer error in platform logs (desktop only) */
  recordFatalRendererError?(error: FatalRendererErrorLog): Promise<void>

  /** GUI plugin bridge to the main-process plugin host (desktop only). */
  plugins?: Bridge
}

export type Platform = PlatformBase &
  (
    | { platform: "web"; os?: never; windowID?: never }
    | {
        platform: "desktop"
        os?: DesktopOS
        /** Stable platform window identity for window-scoped persistence */
        windowID: string
        openDirectoryPickerDialog(opts?: OpenDirectoryPickerOptions): Promise<PickerPaths>
      }
  )

export const { use: usePlatform, provider: PlatformProvider } = createSimpleContext({
  name: "Platform",
  init: (props: { value: Platform }) => {
    return props.value
  },
})
