import type { IconName } from "@vulkara/ui/icons/catalog"
import { createContext, useContext, type ParentProps } from "solid-js"

export type ReadMarkdownImage = (path: string, signal: AbortSignal) => Promise<Blob | undefined>

/**
 * Open a local file path linked from markdown. The path is decoded and may be relative or absolute.
 *
 * `alternate` is true when the click held the platform shortcut modifier (Command on macOS, Control elsewhere),
 * asking for the link's alternative destination instead of the default one.
 */
export type OpenMarkdownLocalFile = (path: string, alternate?: boolean) => void

/**
 * Whether an inline-code path names a file that exists. Inline code is styled as a file link only when this says yes;
 * without it, inline code stays plain.
 */
export type MarkdownLocalFileExists = (path: string) => boolean | Promise<boolean>

// PMT ISSUE [261231]: structured subset of the desktop host's native menu, so session-ui never imports the app.
export type MarkdownContextMenuItem = {
  id: string
  label: string
  // PMT ISSUE [261231]: desktop menu glyph key, resolved by the main process' menu icon table.
  icon?: string
}

// PMT ISSUE [261231]: host-supplied path menu rows (open in terminal, reveal in file manager) so markdown can offer
// them beside Copy full path without knowing the platform.
export type MarkdownPathAction = {
  readonly id: "open-terminal" | "open-file-manager"
  readonly label: string
  readonly icon: IconName
  readonly nativeIcon: string
  readonly run: (path: string) => void
}

export type MarkdownContextMenu = (
  items: MarkdownContextMenuItem[],
  position: { x: number; y: number },
) => string | undefined | Promise<string | undefined>

/** A complete fenced code block, as `MarkdownCodeBlocks` receives it. */
export type MarkdownCodeBlock = {
  // PMT ISSUE [261225]: plugins need a stable per-block identity, so two blocks with the same source keep separate state.
  /** Identity of the block in its Markdown document; the same block keeps it across reads when the document has a cache key. */
  readonly id: string
  /** The source between the fences, without the final line break. */
  readonly code: string
  /** The first word of the fence's info string, lowercased, e.g. `mermaid`. Empty without one. */
  readonly language: string
}

/** The languages that have content of their own; a new object whenever a block's content may change. */
export type MarkdownCodeBlockMatch = {
  /** Languages whose blocks `render` replaces once complete. */
  readonly render: ReadonlySet<string>
  /** Languages whose blocks get `actions` beside Copy once complete. */
  readonly actions: ReadonlySet<string>
}

/** A button beside a code block's Copy button. */
export type MarkdownCodeAction = {
  /** The button's icon. */
  readonly icon: IconName
  /** The accessible name and tooltip. */
  readonly title: string
  /** Runs when the user clicks the button. */
  run(block: MarkdownCodeBlock): void
}

/**
 * Content for fenced code blocks in place of the highlighted code, and buttons beside Copy. Markdown asks only for blocks
 * whose language `current` lists, and only once the closing fence arrived; every other block costs a set lookup.
 */
export type MarkdownCodeBlocks = {
  /** The languages with content. Reactive: markdown decorates its blocks again when it returns a new object. */
  readonly current: () => MarkdownCodeBlockMatch
  /**
   * Mounts content for a block into `target`. Returns the content's dispose, or undefined to keep the code. Calls
   * `fallback` when the content fails later; markdown then shows the code again.
   */
  readonly render: (target: HTMLElement, block: MarkdownCodeBlock, fallback: () => void) => (() => void) | undefined
  /** The buttons for a language, in order. Reactive. */
  readonly actions: (language: string) => readonly MarkdownCodeAction[]
}

const context = createContext<{
  readonly readImage?: ReadMarkdownImage
  readonly openLocalFile?: OpenMarkdownLocalFile
  readonly localFileExists?: MarkdownLocalFileExists
  readonly openSession?: (sessionID: string) => void
  readonly sessionTitle?: (sessionID: string) => string | undefined
  readonly openProject?: (directory: string) => void
  readonly projectExists?: (directory: string) => boolean
  readonly codeBlocks?: MarkdownCodeBlocks
  // PMT ISSUE [261231]: the desktop host injects Electron's native context menu; web keeps the in-page fallback.
  readonly showContextMenu?: MarkdownContextMenu
  // PMT ISSUE [261231]: markdown paths may be workspace-relative; the host resolves them to absolute paths for copy.
  readonly resolveLocalPath?: (path: string) => string
  // PMT ISSUE [261231]: extra path menu rows beside Copy full path, labelled and run by the host.
  readonly pathActions?: readonly MarkdownPathAction[]
}>()

export function MarkdownProvider(
  props: ParentProps<{
    readImage?: ReadMarkdownImage
    openLocalFile?: OpenMarkdownLocalFile
    localFileExists?: MarkdownLocalFileExists
    openSession?: (id: string) => void
    sessionTitle?: (id: string) => string | undefined
    openProject?: (directory: string) => void
    projectExists?: (directory: string) => boolean
    // PMT ISSUE [261231]: a desktop host passes Electron's native context menu through to markdown path links.
    showContextMenu?: MarkdownContextMenu
    // PMT ISSUE [261231]: resolves a workspace-relative markdown path to the absolute path "copy full path" writes.
    resolveLocalPath?: (path: string) => string
    // PMT ISSUE [261231]: extra path menu rows beside Copy full path, e.g. open in terminal and reveal in file manager.
    pathActions?: readonly MarkdownPathAction[]
    /** Content for code blocks; inherited when omitted. `false` turns it off below, e.g. inside such content. */
    codeBlocks?: MarkdownCodeBlocks | false
  }>,
) {
  const parent = useMarkdown()

  return (
    <context.Provider
      value={{
        get readImage() {
          return props.readImage
        },
        get openLocalFile() {
          return props.openLocalFile
        },
        get localFileExists() {
          return props.localFileExists ?? parent?.localFileExists
        },
        get openSession() {
          return props.openSession ?? parent?.openSession
        },
        get sessionTitle() {
          return props.sessionTitle ?? parent?.sessionTitle
        },
        get openProject() {
          return props.openProject ?? parent?.openProject
        },
        get projectExists() {
          return props.projectExists ?? parent?.projectExists
        },
        // PMT ISSUE [261231]: the desktop host injects Electron's native context menu; web keeps the in-page fallback.
        get showContextMenu() {
          return props.showContextMenu ?? parent?.showContextMenu
        },
        // PMT ISSUE [261231]: inherited like the other markdown handlers, so nested providers keep resolving paths.
        get resolveLocalPath() {
          return props.resolveLocalPath ?? parent?.resolveLocalPath
        },
        // PMT ISSUE [261231]: inherited like the other markdown handlers, so nested providers keep the extra path rows.
        get pathActions() {
          return props.pathActions ?? parent?.pathActions
        },
        get codeBlocks() {
          if (props.codeBlocks === false) return undefined

          return props.codeBlocks ?? parent?.codeBlocks
        },
      }}
    >
      {props.children}
    </context.Provider>
  )
}

export const useMarkdown = () => useContext(context)

/** Provides markdown handlers as they are, e.g. the ones a detached view keeps while another Location is selected. */
export const MarkdownContext = context
