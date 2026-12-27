// PMT ISSUE [261226]: 移除未实现的旧 API 桩后，not_implemented 违规码不再有来源。
// PMT ISSUE [261226]: 只保留当前唯一会上抛的门禁违规码，删除无来源的 prefix_drift 与 budget_exceeded。
export type ViolationCode =
  /** 外部供给试图改写冻结段。 */
  | "frozen_slot"

/** 上下文纪律违反。按不变式设计，这代表 bug 而非运行时业务错误，应作为 defect 上抛。 */
export class ContextViolation extends Error {
  readonly code: ViolationCode

  constructor(code: ViolationCode, detail: string) {
    super(`context violation [${code}]: ${detail}`)
    this.name = "ContextViolation"
    this.code = code
  }
}
