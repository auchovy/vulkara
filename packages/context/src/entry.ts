// PMT ISSUE [261226]: 只保留装配、预算与门禁实际消费的条目类型；未使用的账本、声明与工具类型随旧模型删除。
/** 内核的统一内容单元：一个注入来源渲染出的那段文本。 */
export interface ContextEntry {
  readonly id: string
  readonly text: string
  readonly source: string
}
