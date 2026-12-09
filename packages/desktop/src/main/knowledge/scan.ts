/**
 * Finds the knowledge documents inside imported folders and files, and turns each one into plain
 * Markdown text. Nothing here touches a library or a database: the caller decides what to keep, so
 * a scan can be tested and reused independently of storage.
 */

import { Effect, FileSystem, Option, Path } from "effect"
import { convertFile } from "./convert"

/** Anything larger is not a document worth reading into memory. */
const MAX_FILE_SIZE = 64 * 1024 * 1024

const MAX_FILES = 20_000

const MAX_DEPTH = 16

/** Folders that hold dependencies, build output or VCS data rather than knowledge. */
const SKIP_DIRECTORIES = new Set([
  "node_modules",
  "dist",
  "build",
  "out",
  "target",
  "vendor",
  "coverage",
  "__pycache__",
  ".venv",
  "venv",
  "Pods",
  "DerivedData",
  "$RECYCLE.BIN",
  "System Volume Information",
])

const DOCUMENT_EXTENSIONS = new Set(["doc", "docx", "pptx", "pdf"])

const SPREADSHEET_EXTENSIONS = new Set(["xlsx", "csv", "tsv"])

const TEXT_EXTENSIONS = new Set(["txt", "text", "md", "markdown", "mdx"])

/** Office lock files, editor backups, partial downloads and OS metadata are never library content. */
const NOISE_FILENAME =
  /^~\$|^(?:Thumbs\.db|desktop\.ini)$|\.(?:tmp|temp|bak|old|orig|part|partial|download|crdownload)$/i

export type KnowledgeFileKind = "document" | "spreadsheet" | "text"

/** One document found and converted during a scan. */
export type ScannedDocument = {
  /** Path inside the library; converted documents carry a `.md` extension. */
  path: string
  name: string
  size: number
  kind: KnowledgeFileKind
  /** Folder the document came from; empty for a file imported on its own. */
  root: string
  /** Absolute path of the original document, kept to describe where it came from. */
  source: string
  /** Modification time of the original file when it was read, so a later scan can tell it changed. */
  mtime: number
  /** Converted Markdown or plain text, cleaned of page furniture. */
  content: string
}

export type ScanProgress = {
  stage: "scan" | "convert"
  /** Directory being walked, or the document being converted. */
  current: string
  processed: number
  /** Known once scanning finished; zero while walking folders. */
  total: number
  skipped: number
}

export type ScanInput = {
  /** Folders and files chosen in any mix; each one is classified by what it is on disk. */
  paths: ReadonlyArray<string>
  /** A file picked on its own can still belong to an imported folder; its library path keeps the folder prefix. */
  roots?: Readonly<Record<string, string>>
}

/** Why a file found during a scan never became library content. */
export type DiscardReason = "unsupported" | "noise" | "tooLarge" | "empty"

export type SkippedDocument = {
  /** Absolute path of the file that was left out. */
  path: string
  name: string
  reason: DiscardReason
}

export type ScanResult = {
  documents: ReadonlyArray<ScannedDocument>
  /** Every file the walk found, including the ones an incremental scan did not read. */
  files: ReadonlyArray<ScannedFile>
  /** Every file that was left out, so the library can explain what it ignored. */
  skipped: ReadonlyArray<SkippedDocument>
  stats: { scanned: number; skipped: number }
}

export type ScanOptions = {
  onProgress?: (progress: ScanProgress) => Effect.Effect<void>
  /**
   * What the library last took, by absolute source. A changed-only scan reads just the files whose
   * size or modification time moved away from it; a file missing here counts as changed.
   */
  known?: ReadonlyMap<string, { size: number; mtime: number }>
  /** Read only what `known` says changed, so re-syncing a folder does not convert everything again. */
  changedOnly?: boolean
  /** A file the library already holds keeps its library path, so an update replaces it instead of adding one. */
  pathOf?: (file: ScannedFile) => string | undefined
  /** Library paths already taken, so a new file never lands on an existing document. */
  knownPaths?: Iterable<string>
  /** Files the library dropped on purpose; their source is still on disk, so a scan leaves them alone. */
  ignored?: ReadonlySet<string>
}

/** One file the walk found, before it was read. */
export type ScannedFile = {
  absolute: string
  root: string
  relative: string
  size: number
  /** Last modification time in milliseconds, so an incremental scan can skip a file that did not change. */
  mtime: number
  kind: KnowledgeFileKind
}

/**
 * Walks every imported folder and file, skips anything that is not a knowledge document, and
 * converts what is left to Markdown. Library paths carry the folder name, so two imported folders
 * may both hold a `README.md` without colliding.
 */
export function scanFiles(input: ScanInput, options: ScanOptions = {}) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const progress = (next: ScanProgress) => (options.onProgress ?? (() => Effect.void))(next)
    const found: Array<ScannedFile> = []
    const skipped: Array<SkippedDocument> = []
    const stats = { scanned: 0, skipped: 0 }

    const drop = (absolute: string, name: string, reason: DiscardReason) => {
      stats.skipped++
      skipped.push({ path: absolute, name, reason })
    }

    const walk = (directory: string, root: string, depth: number): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (depth > MAX_DEPTH || found.length >= MAX_FILES) return
        const names = yield* fs.readDirectory(directory).pipe(Effect.orElseSucceed(() => [] as Array<string>))

        // Sorted so the same folder always produces the same library paths.
        for (const name of names.sort()) {
          if (found.length >= MAX_FILES) return
          // Hidden entries are caches, VCS metadata or editor state rather than library content.
          if (name.startsWith(".")) continue
          const absolute = path.join(directory, name)
          if (options.ignored?.has(absolute)) continue
          const info = yield* fs.stat(absolute).pipe(Effect.option)
          if (info._tag === "None") continue

          if (info.value.type === "Directory") {
            if (SKIP_DIRECTORIES.has(name)) continue
            yield* walk(absolute, root, depth + 1)
            continue
          }
          if (info.value.type !== "File") continue

          stats.scanned++
          const kind = kindOf(name)

          if (NOISE_FILENAME.test(name) || !kind || Number(info.value.size) > MAX_FILE_SIZE) {
            drop(absolute, name, NOISE_FILENAME.test(name) ? "noise" : !kind ? "unsupported" : "tooLarge")
            yield* progress({ stage: "scan", current: name, processed: found.length, total: 0, skipped: stats.skipped })
            continue
          }

          found.push({
            absolute,
            root,
            relative: relativePath(root, absolute, path.sep),
            size: Number(info.value.size),
            mtime: Number(Option.getOrElse(info.value.mtime, () => new Date(0)).getTime()),
            kind,
          })
          yield* progress({ stage: "scan", current: name, processed: found.length, total: 0, skipped: stats.skipped })
        }
      })

    for (const target of input.paths) {
      if (found.length >= MAX_FILES) break
      if (options.ignored?.has(target)) continue
      const info = yield* fs.stat(target).pipe(Effect.option)
      if (info._tag === "None") continue

      if (info.value.type === "Directory") {
        yield* walk(target, target, 0)
        continue
      }
      if (info.value.type !== "File") continue

      stats.scanned++
      const kind = kindOf(target)

      if (NOISE_FILENAME.test(target) || !kind || Number(info.value.size) > MAX_FILE_SIZE) {
        drop(target, basename(target), NOISE_FILENAME.test(target) ? "noise" : !kind ? "unsupported" : "tooLarge")
        continue
      }
      // A file chosen on its own keeps the folder it was imported from, so re-importing it updates
      // that document instead of adding a second one at the top of the library.
      const root = input.roots?.[target] ?? ""
      found.push({
        absolute: target,
        root,
        relative: root ? relativePath(root, target, path.sep) : basename(target),
        size: Number(info.value.size),
        mtime: Number(Option.getOrElse(info.value.mtime, () => new Date(0)).getTime()),
        kind,
      })
    }

    // The walk found every supported file; a changed-only scan reads just the ones that moved since
    // the library last took them, which is what keeps a live sync from re-converting whole folders.
    const pending = options.changedOnly
      ? found.filter((file) => {
          const known = options.known?.get(file.absolute)

          return !known || known.size !== file.size || known.mtime !== file.mtime
        })
      : found

    const documents: Array<ScannedDocument> = []
    const taken = new Set(options.knownPaths ?? [])

    for (const [index, file] of pending.entries()) {
      const name = basename(file.absolute)
      yield* progress({
        stage: "convert",
        current: name,
        processed: index,
        total: pending.length,
        skipped: stats.skipped,
      })

      const content = yield* convertFile(fs, file.absolute)
      if (!content.trim()) {
        // A scanned PDF or a damaged Office file converts to nothing; the library says so instead
        // of silently losing it.
        drop(file.absolute, name, "empty")
        continue
      }

      const libraryPath = options.pathOf?.(file) ?? uniquePath(libraryPathOf(file.absolute, file.relative), taken)
      taken.add(libraryPath)
      documents.push({
        path: libraryPath,
        name: basename(libraryPath),
        size: file.size,
        kind: file.kind,
        root: file.root,
        source: file.absolute,
        mtime: file.mtime,
        content,
      })
    }

    yield* progress({
      stage: "convert",
      current: "",
      processed: pending.length,
      total: pending.length,
      skipped: stats.skipped,
    })

    return { documents, files: found, skipped, stats } satisfies ScanResult
  })
}

/** Converted documents are shown by their Markdown name; text files keep their own. */
function libraryPathOf(absolute: string, relative: string) {
  if (!isConverted(absolute)) return relative

  return `${relative.replace(/\.[^./]+$/, "")}.md`
}

function isConverted(absolute: string) {
  const extension = extensionOf(absolute)

  return (
    extension === "doc" || extension === "docx" || extension === "pptx" || extension === "pdf" || extension === "xlsx"
  )
}

export function kindOf(name: string): KnowledgeFileKind | undefined {
  const extension = extensionOf(name)
  if (DOCUMENT_EXTENSIONS.has(extension)) return "document"
  if (SPREADSHEET_EXTENSIONS.has(extension)) return "spreadsheet"
  if (TEXT_EXTENSIONS.has(extension)) return "text"
  return undefined
}

export function extensionOf(name: string) {
  const dot = name.lastIndexOf(".")
  return dot === -1 ? "" : name.slice(dot + 1).toLowerCase()
}

function basename(relative: string) {
  return relative.slice(Math.max(relative.lastIndexOf("/"), relative.lastIndexOf("\\")) + 1)
}

/** Keeps every document addressable even when converted names collide with real ones. */
export function uniquePath(candidate: string, taken: Set<string>) {
  if (!taken.has(candidate)) {
    taken.add(candidate)

    return candidate
  }

  const dot = candidate.lastIndexOf(".")
  const stem = dot === -1 ? candidate : candidate.slice(0, dot)
  const extension = dot === -1 ? "" : candidate.slice(dot)

  for (let index = 2; ; index++) {
    const next = `${stem} (${index})${extension}`
    if (taken.has(next)) continue
    taken.add(next)

    return next
  }
}

function relativePath(root: string, absolute: string, separator: string) {
  const relative = absolute
    .slice(root.length)
    .replace(/^[\\/]+/, "")
    .split(separator)
    .join("/")

  return [basename(root), relative].filter((part) => part.length > 0).join("/")
}
