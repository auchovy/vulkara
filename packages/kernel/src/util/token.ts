export * as Token from "./token.js"

// PMT ISSUE [261227]: token 估算规则统一由上下文模块的 Estimate 提供，core 保留兼容导出。
import { Estimate } from "@vulkara/context"

export const estimate = Estimate.estimate
