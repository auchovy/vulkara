/**
 * 归一化消息 metadata 中由模型写下的步骤标题：只接受 trim 后非空的字符串，其余情况视为没有标题。
 * 解析器与 UI/回放共用这一条规则。
 */
export function normalizeStepTitle(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined

  const title = value.trim()

  return title === "" ? undefined : title
}
