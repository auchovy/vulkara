import type { Block, Projection } from "./markdown-stream"

export function completedProjection(text: string): Projection {
  return { text, blocks: [{ raw: text, src: text, mode: "full" }] }
}

export function pendingProjection(text: string, previous?: Projection): Projection {
  // Keep the last projection's block structure while it trails the latest text. An open live or code tail grows in
  // place; text after a settled block becomes the next block, matching where the projection will put it.
  if (previous && text.startsWith(previous.text)) {
    const last = previous.blocks[previous.blocks.length - 1]

    if (last) {
      const delta = text.slice(previous.text.length)
      const blocks = previous.blocks.slice()

      if (last.mode === "live") {
        // `src` may carry healed markup or reference definitions, so rebuild it from raw instead of appending past them.
        const raw = last.raw + delta
        blocks[blocks.length - 1] = { ...last, raw, src: raw }
      } else if (last.mode === "code" && !last.complete) {
        blocks[blocks.length - 1] = { ...last, raw: last.raw + delta, src: last.src + delta }
      } else if (delta) {
        blocks.push({ raw: delta, src: delta, mode: "live" })
      }

      return { text, blocks }
    }
  }

  return { text, blocks: text ? [{ raw: text, src: text, mode: "live" }] : [] }
}

export function canReusePendingBlock(
  current: (Pick<Block, "mode" | "raw"> & { src?: string }) | undefined,
  next: Block,
) {
  if (!current || current.mode !== next.mode || current.raw !== next.raw) return false

  return next.mode === "code" || (current.src ?? current.raw) === next.src
}
