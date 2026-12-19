/**
 * The vector recipe, kept free of runtime imports so a non-Bun host (workerd, plain Node) can
 * read the constants without pulling in the subprocess client.
 */

/** The bundled model: bge-small-zh-v1.5 Q8_0, committed under `resources/embedding`. */
export const MODEL = "bge-small-zh-v1.5"

export const DIMENSIONS = 512

/** Model + pooling + normalization + query-prefix recipe. The version is stamped on every vector,
 *  so a stored vector from another model is never scored against a query from this one. */
export const RECIPE = "bge-small-zh-v1.5-cls-l2-zh-query-prefix-1"

/** The recipe a model path names; a path that matches none is not ours to score against. */
export function recipeFor(modelPath: string) {
  return modelPath.includes(MODEL) ? { model: MODEL, dimensions: DIMENSIONS, version: RECIPE } : undefined
}

/** BGE Chinese retrieval expects this instruction prefix on queries, not on passages. */
export const QUERY_PREFIX = "为这个句子生成表示以用于检索相关文章："
