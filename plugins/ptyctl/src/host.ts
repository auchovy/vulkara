/**
 * ptyctl 主机地址归一化。用户可能只填 `host:7718`，也可能填完整 URL；统一补成 `http://` 开头、去掉查询串和末尾斜杠。
 * 地址里不允许带用户名口令：鉴权只用加密保存的 Bearer 令牌。
 */
export function normalizeHost(input: unknown): string | undefined {
  if (typeof input !== "string") return undefined
  const trimmed = input.trim()
  if (!trimmed) return undefined

  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`
  let url: URL
  try {
    url = new URL(withScheme)
  } catch {
    return undefined
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined
  if (!url.hostname || url.username || url.password) return undefined

  const pathname = url.pathname.replace(/\/+$/, "")
  return `${url.origin}${pathname}`
}
