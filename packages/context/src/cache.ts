// PMT ISSUE [261227]: 把 prompt cache 断点策略（预算、自动放置、协议能力与模型族路由）从 packages/ai/src/cache-policy 收进上下文模块，ai 只负责落到 CacheHint 与消息类。
export * as Cache from "./cache.js"

/** Anthropic 与兼容网关封顶的显式缓存断点数量。 */
export const BREAKPOINT_CAP = 4

export type CacheMessages = "latest-user-message" | "latest-assistant" | { readonly tail: number }

export interface CachePolicyObject {
  readonly tools?: boolean
  readonly system?: boolean
  readonly messages?: CacheMessages
  readonly ttl?: string
}

export type CachePolicy = "auto" | "none" | CachePolicyObject

export interface CachePlan {
  readonly tools: boolean
  readonly system: boolean
  readonly messages?: CacheMessages
}

export interface CacheTarget {
  readonly route: string
  readonly modelID: string
  readonly cacheFormat?: string
  readonly cache?: CachePolicy | undefined
}

const AUTO: CachePlan = {
  tools: true,
  system: true,
  messages: { tail: 1 },
}

const NONE: CachePlan = { tools: false, system: false }

// 只允许协议线格式认识的行内断点；显式 cacheFormat 会绕过下面这张路由表。
const RESPECTS_INLINE_HINTS = new Set([
  "alibaba-chat",
  "alibaba-messages",
  "anthropic-messages",
  "anthropic-compatible-messages",
  "bedrock-mantle-messages",
  "cloudflare-ai-gateway-messages",
  "google-vertex-messages",
  "meta-messages",
  "minimax-messages",
  "moonshot-messages",
  "vercel-ai-gateway-messages",
  "zai-coding-messages",
  "bedrock-converse",
  "openrouter",
  "digitalocean",
])

// OpenRouter 与 Vercel AI Gateway 上游非 Anthropic/Qwen 不按断点缓存；Gemini 只用最后一个断点，尾部断点反而每步重写缓存。
// Qwen 忽略工具声明断点，并与系统提示一起缓存。
const QWEN: CachePlan = { tools: false, system: true, messages: { tail: 1 } }

const isAuto = (policy: CachePolicy | undefined) =>
  policy === undefined ||
  policy === "auto" ||
  (typeof policy === "object" &&
    policy.tools === undefined &&
    policy.system === undefined &&
    policy.messages === undefined)

const resolve = (policy: CachePolicy | undefined): CachePlan => {
  if (policy === "none") return NONE
  if (typeof policy === "object" && policy !== undefined && !isAuto(policy))
    return { tools: policy.tools === true, system: policy.system === true, messages: policy.messages }
  return AUTO
}

const gatewayPlan = (modelID: string): CachePlan => {
  // OpenRouter 用 `~anthropic/claude-sonnet-latest` 这类别名指向某个模型族的最新版本。
  const id = modelID.replace(/^~/, "")
  if (id.startsWith("anthropic/")) return AUTO
  if (id.startsWith("qwen/") || id.startsWith("alibaba/qwen")) return QWEN
  return NONE
}

/**
 * 选择本次请求的断点计划。
 *
 * 解析顺序与旧实现一致：
 * - `undefined` / `"auto"`：工具末项 + 系统段首尾 + 对话尾部。
 * - `"none"`：不自动放置，调用方手写断点仍保留。
 * - `{ ttl }`：自动放置，只带时长。
 * - 对象形式：严格按调用方声明。
 */
export const plan = (target: CacheTarget): CachePlan => {
  const auto = isAuto(target.cache)
  const resolved = resolve(target.cache)
  if (target.cacheFormat === "alibaba") return auto ? QWEN : { ...resolved, tools: false }
  if (target.cacheFormat === "anthropic") return resolved
  if (!RESPECTS_INLINE_HINTS.has(target.route)) return NONE
  if (!auto) return resolved
  if (target.route === "openrouter" || target.route === "vercel-ai-gateway-messages")
    return gatewayPlan(target.modelID)
  if (target.route === "alibaba-chat")
    return target.modelID.toLowerCase().startsWith("qwen") ? QWEN : NONE
  return AUTO
}

/** 该计划是否会放置行内断点，因而需要由请求携带缓存时长。 */
export const placesMarkers = (plan: CachePlan) => Boolean(plan.tools || plan.system || plan.messages)
