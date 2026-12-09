/**
 * The providers this client offers, in this order. It ranks the lists and also filters what the connect dialog and
 * the provider settings page present: a provider outside this set stays reachable only through a connection the user
 * already has or a custom provider their configuration declares, so offering another one means adding it here.
 */
export const popularProviders = [
  "opencode-go",
  "anthropic",
  "openai",
  "google",
  "deepseek",
  "github-copilot",
  "zhipuai",
  "alibaba",
  "alibaba-cn",
  "moonshotai",
  "moonshotai-cn",
]

/** Whether a provider belongs to the pinned set rather than to the rest of the catalog. */
export function isPopularProvider(id: string) {
  return popularProviders.includes(id)
}

/** Sort rank for a provider: the pinned order first, then everything else at the same rank. */
export function providerRank(id: string) {
  const index = popularProviders.indexOf(id)

  return index < 0 ? Number.MAX_SAFE_INTEGER : index
}
