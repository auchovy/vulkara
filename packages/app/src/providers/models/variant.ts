type AgentModel = {
  providerID: string
  modelID: string
}

type Agent = {
  model?: AgentModel
  variant?: string
}

type Model = AgentModel & {
  variants?: Record<string, unknown>
}

type VariantInput = {
  variants: string[]
  selected: string | null | undefined
  configured: string | undefined
  preferred?: string
}

export function getConfiguredAgentVariant(input: { agent: Agent | undefined; model: Model | undefined }) {
  if (!input.agent?.variant) return undefined

  if (!input.agent.model) return undefined

  if (!input.model?.variants) return undefined

  if (input.agent.model.providerID !== input.model.providerID) return undefined

  if (input.agent.model.modelID !== input.model.modelID) return undefined

  return input.agent.variant
}

export function resolveModelVariant(input: VariantInput) {
  const value = input.selected ?? input.preferred ?? input.configured

  if (value && value !== "default" && input.variants.includes(value)) return value

  // PMT ISSUE [261230]: 去掉 default 档，未选档位时默认落到 low；没有 low 的模型取第一个非 none 档
  return input.variants.includes("low") ? "low" : input.variants.find((id) => id !== "none")
}

export function cycleModelVariant(input: VariantInput) {
  if (input.variants.length === 0) return undefined

  const current = resolveModelVariant(input)
  const index = input.variants.indexOf(current ?? "")

  return input.variants[(index + 1) % input.variants.length]
}

const VARIANT_LABEL_KEYS = {
  none: "composer.variant.none",
  minimal: "composer.variant.minimal",
  low: "composer.variant.low",
  medium: "composer.variant.medium",
  high: "composer.variant.high",
  xhigh: "composer.variant.xhigh",
  max: "composer.variant.max",
  thinking: "composer.variant.thinking",
} as const

// PMT ISSUE [261230]: 卡片上的推理等级显示中文档位名，不显示英文档位 id
export function variantLabelKey(id: string) {
  if (!Object.hasOwn(VARIANT_LABEL_KEYS, id)) return undefined

  // SAFETY: Object.hasOwn confirms the key exists in the label map before indexing.
  return VARIANT_LABEL_KEYS[id as keyof typeof VARIANT_LABEL_KEYS]
}
