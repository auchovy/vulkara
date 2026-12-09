import { Effect } from "effect"
import mammoth from "mammoth"
import TurndownService from "turndown"
import { cleanMarkdown } from "./clean"
import { extractTables } from "./table"

/**
 * Converts a Word document through its semantic HTML, which keeps heading levels, bold runs and
 * table spans that a regex reader over `document.xml` gets wrong. Tables are serialized separately
 * so turndown cannot flatten them into a single line.
 */
export function docxToMarkdown(bytes: Uint8Array) {
  return Effect.tryPromise(async () => {
    if (!bytes.length) return ""

    const { value: html } = await mammoth.convertToHtml({ buffer: Buffer.from(bytes) })
    const tables = extractTables(html)
    const turndown = new TurndownService({ headingStyle: "atx" })

    return cleanMarkdown(tables.restore(turndown.turndown(tables.html)))
  }).pipe(Effect.orElseSucceed(() => ""))
}
