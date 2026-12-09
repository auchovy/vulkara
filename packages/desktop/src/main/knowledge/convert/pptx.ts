import { Effect } from "effect"
import { cleanMarkdown } from "./clean"
import { rowsToMarkdown } from "./table"

/** One zip member, narrowed to the fields reading a slide needs. */
type Entry = { filename: string; directory: boolean; getData?: (writer: unknown) => Promise<unknown> }

/** Converts every slide of a presentation, in slide order, into Markdown separated by rules. */
export function pptxToMarkdown(bytes: Uint8Array) {
  return Effect.tryPromise(async () => {
    if (!bytes.length) return ""

    const { BlobReader, TextWriter, ZipReader } = await import("@zip.js/zip.js")
    const reader = new ZipReader(new BlobReader(new Blob([new Uint8Array(bytes)])))

    try {
      const entries = (await reader.getEntries()) as unknown as ReadonlyArray<Entry>
      const slides = entries
        .filter((entry) => !entry.directory && /^ppt\/slides\/slide\d+\.xml$/.test(entry.filename))
        .sort((left, right) => slideNumber(left.filename) - slideNumber(right.filename))
      const parts: string[] = []

      for (const slide of slides) {
        if (!slide.getData) continue
        const markdown = slideToMarkdown(String(await slide.getData.call(slide, new TextWriter())))
        if (markdown) parts.push(markdown)
      }

      return parts.join("\n\n---\n\n")
    } finally {
      await reader.close()
    }
  }).pipe(Effect.orElseSucceed(() => ""))
}

/** Converts one slide's XML: every paragraph becomes a line, tables keep their cells. */
function slideToMarkdown(xml: string) {
  const blocks: Array<string> = []

  for (const match of xml.matchAll(/<a:tbl\b[\s\S]*?<\/a:tbl>|<a:p\b[\s\S]*?<\/a:p>/g)) {
    const block = match[0]
    if (block.startsWith("<a:tbl")) {
      const rows = [...block.matchAll(/<a:tr\b[^>]*>([\s\S]*?)<\/a:tr>/g)].map((row) =>
        [...row[1]!.matchAll(/<a:tc\b[^>]*>([\s\S]*?)<\/a:tc>/g)].map((cell) => collectTag(cell[1]!, "a:t").trim()),
      )
      const table = rowsToMarkdown(rows)
      if (table) blocks.push(table)
      continue
    }

    const text = collectTag(block, "a:t").replace(/\s+/g, " ").trim()
    if (text) blocks.push(text)
  }

  return cleanMarkdown(blocks.join("\n\n"))
}

function slideNumber(name: string) {
  return Number(/\d+/.exec(name.slice(name.lastIndexOf("/") + 1))?.[0] ?? 0)
}

function collectTag(xml: string, tag: string) {
  const pattern = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "g")

  return decodeXml([...xml.matchAll(pattern)].map((match) => match[1]!).join(""))
}

const XML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }

function decodeXml(value: string) {
  return value.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (entity, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) return String.fromCodePoint(Number.parseInt(body.slice(2), 16))
    if (body.startsWith("#")) return String.fromCodePoint(Number.parseInt(body.slice(1), 10))
    return XML_ENTITIES[body] ?? entity
  })
}
