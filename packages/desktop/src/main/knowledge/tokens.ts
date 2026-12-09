export * as KnowledgeTokens from "./tokens.js"

/** Latin words plus CJK bigrams — mirrors `Knowledge.queryTokens` on the server, which is
 *  enough to rank passages without a tokenizer dependency. */
export function queryTokens(query: string) {
  const normalized = query.toLocaleLowerCase()
  const words = normalized.split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 1)
  const cjk = Array.from(normalized.replace(/[^\u3400-\u9fff]/gu, ""))
  const bigrams = cjk.flatMap((character, index) => {
    const next = cjk[index + 1]
    return next === undefined ? [] : [character + next]
  })
  return [...new Set([...words, ...bigrams])]
}
