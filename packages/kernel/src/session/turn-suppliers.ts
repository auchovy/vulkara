export * as SessionTurnSuppliers from "./turn-suppliers.js"

import { Budget } from "@vulkara/context"
import { MAX_STEPS_PROMPT } from "./runner/max-steps.js"

/** A tail supplier's identity and UTF-8 byte ceiling. */
// PMT ISSUE [261226]: 删除无消费方的供给者注册表，只保留真实生效的预算声明。
export interface SupplierBudget {
  readonly id: string
  readonly budget: number
}

/** A tail supplier: its identity, UTF-8 byte ceiling and the text it supplies. */
export interface TailSupplier extends SupplierBudget {
  readonly text: string
}

// PMT ISSUE [261226]: 预算注释直接说明记忆通道的转换口径，不再使用通用层编号措辞。
/** The memory channel's UTF-8 byte envelope: its char cap converted through worst-case 3 bytes per char. */
// PMT ISSUE [261226]: 删除未使用的默认常量与注册表类型。
export const memoryChannel = (maxInjectedChars: number): SupplierBudget => ({
  id: "memory",
  // The memory subsystem packs in characters; the cap converts through its worst-case
  // three bytes per character so a legitimately packed CJK block always fits.
  budget: maxInjectedChars * 3,
})

// PMT ISSUE [261226]: MAX_STEPS 直接携带预算，不再经过注册表包装。
/** The MAX_STEPS text and its exact UTF-8 byte budget; editing max-steps.ts must update the budget. */
export const MAX_STEPS: TailSupplier = {
  id: "max-steps",
  budget: Budget.measureBytes(MAX_STEPS_PROMPT),
  text: MAX_STEPS_PROMPT,
}
