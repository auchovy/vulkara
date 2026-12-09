/**
 * The vector recipe, kept free of runtime imports so a non-Bun host (workerd, plain Node) can
 * read the constants without pulling in the subprocess client.
 */

/** Model + pooling + normalization + query-prefix recipe. The version is stamped on every vector,
 *  so a stored vector from another model is never scored against a query from this one. */
export type Recipe = {
  readonly model: string
  readonly dimensions: number
  readonly version: string
}

/**
 * The model the installer prefers. Its 110 MB file exceeds what git accepts, so the build download
 * brings it in and a missing file falls back to `FALLBACK` instead of disabling retrieval.
 */
export const PRIMARY: Recipe = {
  model: "bge-base-zh-v1.5",
  dimensions: 768,
  version: "bge-base-zh-v1.5-cls-l2-zh-query-prefix-1",
}

/** Committed to the repo so a clone works offline; the 25 MB file is the safety net for the primary. */
export const FALLBACK: Recipe = {
  model: "bge-small-zh-v1.5",
  dimensions: 512,
  version: "bge-small-zh-v1.5-cls-l2-zh-query-prefix-1",
}

export const RECIPES: readonly Recipe[] = [PRIMARY, FALLBACK]

/** The recipe a model path names; a path that matches none is not ours to score against. */
export function recipeFor(modelPath: string): Recipe | undefined {
  return RECIPES.find((recipe) => modelPath.includes(recipe.model))
}

/** The primary recipe's names, kept for callers that do not participate in the fallback. */
export const DIMENSIONS = PRIMARY.dimensions

export const MODEL = PRIMARY.model

export const RECIPE = PRIMARY.version

/** BGE Chinese retrieval expects this instruction prefix on queries, not on passages. */
export const QUERY_PREFIX = "为这个句子生成表示以用于检索相关文章："
