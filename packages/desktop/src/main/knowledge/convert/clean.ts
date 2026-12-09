/** Anything longer is an export rather than a document worth embedding. */
const MAX_TEXT_LENGTH = 200_000

const PAGE_NOISE = [
  /^[-–—]\s*\d+\s*[-–—]$/,
  /^\d{1,3}\s*\/\s*\d{1,3}$/,
  /^page\s*\d{1,3}(\s*(?:of|\/)\s*\d{1,3})?$/i,
  /^第\s*\d{1,3}\s*页(?:\s*[,，]?\s*共\s*\d{1,3}\s*页)?$/,
  /^\d{1,3}\s*页$/,
]

/** A table-of-contents line: a title, dot leaders and a page number. */
const TOC_LINE = /(?:\.{3,}|…{2,})\s*\d{1,4}$/

/** Removes page-number and table-of-contents lines, trailing whitespace and runs of blank lines. */
export function cleanMarkdown(markdown: string) {
  return markdown
    .replace(/[\u200b-\u200d\ufeff]/g, "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .filter((line) => {
      const text = line.trim()
      if (!text) return true
      if (TOC_LINE.test(text)) return false
      // Page numbers are short; anything longer that starts with a digit is real content.
      return !(text.length <= 24 && PAGE_NOISE.some((pattern) => pattern.test(text)))
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, MAX_TEXT_LENGTH)
}
