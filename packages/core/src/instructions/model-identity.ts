export * as ModelIdentity from "./model-identity.js"

import { Assemble } from "@vulkara/context"
import type { Model } from "@vulkara/schema/model"
import { Instructions } from "./index.js"

/** Audit key the identity volatile part is tagged with in `context.sources`. */
// PMT ISSUE [261226]: 来源键由统一装配模块定义，避免快照、请求与领域模块各自写死字面量。
// PMT ISSUE [261226]: 来源键表改回 ContextAssemble.sourceKeys，删除未消费的来源元数据契约。
export const key = Instructions.Key.make(Assemble.sourceKeys.identity)

/**
 * The "# Your Model" block, byte-identical to the one the removed identity session hook spliced into the
 * prefix. It renders as a frozen volatile part (SessionModelRequest.volatileParts), not a ledger source:
 * a model switch is a snapshot invalidation key, so the block rebakes with the family prompt while the
 * instruction baseline stays untouched.
 */
export const identity = (model: { readonly name: string; readonly ref: Model.Ref }) =>
  ["# Your Model", `- Name: ${model.name}`, `- Provider ID: ${model.ref.providerID}`, `- Model ID: ${model.ref.id}`].join(
    "\n",
  )
