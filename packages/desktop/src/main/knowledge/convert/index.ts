import { Effect, FileSystem } from "effect"
import { csvToMarkdown } from "./csv"
import { docToText } from "./doc"
import { docxToMarkdown } from "./docx"
import { pdfToText } from "./pdf"
import { pptxToMarkdown } from "./pptx"
import { xlsxToMarkdown } from "./xlsx"

/**
 * Reads one supported document and returns its Markdown or plain text. This is the only entry point
 * the scan uses, so a format backend can be replaced without touching how files are found.
 * Unreadable files yield "".
 */
export function convertFile(fs: FileSystem.FileSystem, absolute: string) {
  return Effect.gen(function* () {
    const bytes = yield* fs.readFile(absolute).pipe(Effect.orElseSucceed(() => new Uint8Array()))
    const extension = extensionOf(absolute)

    if (extension === "docx") return yield* docxToMarkdown(bytes)
    if (extension === "pptx") return yield* pptxToMarkdown(bytes)
    if (extension === "xlsx") return yield* xlsxToMarkdown(bytes)
    if (extension === "pdf") return yield* Effect.promise(() => pdfToText(absolute, bytes))
    if (extension === "doc") return yield* Effect.promise(() => docToText(absolute))
    if (extension === "csv" || extension === "tsv")
      return csvToMarkdown(new TextDecoder().decode(bytes), extension === "tsv" ? "\t" : ",")

    return new TextDecoder().decode(bytes)
  }).pipe(Effect.orElseSucceed(() => ""))
}

function extensionOf(name: string) {
  const dot = name.lastIndexOf(".")

  return dot === -1 ? "" : name.slice(dot + 1).toLowerCase()
}
