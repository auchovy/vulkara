import { stripSessionLinks } from "@vulkara/util/session-mention"

/**
 * Whether prose carries markdown that only the full renderer can show. A product-written session mention
 * (`[@title](@session:…)`) is not treated as markdown: routing a prompt through the markdown renderer would drop
 * every mention's color and click target, because that renderer knows nothing about them.
 */
export function hasMarkdownSyntax(text: string) {
  const prose = stripSessionLinks(text)

  return (
    /(?:^|\n)\s*(?:`{3,}|~{3,}|#{1,6}\s|>\s|[-+*]\s|\d+\.\s)/.test(prose) ||
    /`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~|\[[^\]\n]+\]\([^)\n]+\)/.test(prose)
  )
}
