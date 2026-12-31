/**
 * 设置读写与连接解析。主机地址存用户配置，令牌只存加密凭据；所有返回给 GUI 或工具的结构都不含令牌原文。
 */
import { listProjects, type Connection } from "./client.js"
import { normalizeHost } from "./host.js"
import type { Ptyctl } from "./rpc.js"

export const HOST_KEY = "host"
export const TOKEN_KEY = "token"

const SETTINGS_PATH = "设置 → PTY控制台"

export interface Runtime {
  readonly config: {
    get(): Promise<Record<string, unknown>>
    update(patch: Record<string, unknown>): Promise<void>
  }
  readonly secrets: {
    get(key: string): Promise<string | undefined>
    set(key: string, value: string): Promise<void>
    delete(key: string): Promise<void>
  }
}

export type SaveOutcome = { readonly settings: Ptyctl.Settings } | { readonly error: string }

export async function readSettings(runtime: Runtime): Promise<Ptyctl.Settings> {
  const config = await runtime.config.get()
  const host = normalizeHost(config[HOST_KEY]) ?? ""
  const token = await runtime.secrets.get(TOKEN_KEY)
  return { host, hasToken: token !== undefined && token.length > 0 }
}

export async function saveSettings(runtime: Runtime, input: Ptyctl.SaveInput): Promise<SaveOutcome> {
  if (!input.host.trim()) return { error: "请填写 ptyctl 主机地址。" }
  const host = normalizeHost(input.host)
  if (host === undefined) return { error: "ptyctl 主机地址格式不正确，应形如 http://10.0.0.5:7718。" }

  const token = input.token?.trim()
  // PMT [261231]: 令牌进 HTTP Authorization 头，只允许可打印 ASCII；全角字符、空格、换行都会让 fetch 直接抛 invalid value。
  if (token !== undefined && !/^[\x21-\x7e]+$/.test(token)) return { error: "访问令牌只能包含可打印的 ASCII 字符，不能有空格、换行或中文。" }

  await runtime.config.update({ [HOST_KEY]: host })
  if (token) await runtime.secrets.set(TOKEN_KEY, token)
  return { settings: await readSettings(runtime) }
}

export async function connectionOf(runtime: Runtime): Promise<Connection> {
  const config = await runtime.config.get()
  const host = normalizeHost(config[HOST_KEY])
  if (host === undefined) throw new Error(`还没有配置 ptyctl 主机地址。请到 ${SETTINGS_PATH} 填写主机地址。`)
  const token = await runtime.secrets.get(TOKEN_KEY)
  if (!token) throw new Error(`还没有配置 ptyctl 访问令牌。请到 ${SETTINGS_PATH} 填写访问令牌。`)
  // PMT [261231]: 工具调用同样使用 Authorization 头，提前拦住非法字符并指向设置页。
  if (!/^[\x21-\x7e]+$/.test(token)) {
    throw new Error(`ptyctl 访问令牌只能包含可打印的 ASCII 字符。请到 ${SETTINGS_PATH} 重新填写访问令牌。`)
  }
  return { host, token }
}

// PMT [261231]: 测试连接优先用 GUI 传来的草稿主机与令牌，空值回退到已保存配置。
export async function testConnection(runtime: Runtime, input?: Ptyctl.TestInput): Promise<Ptyctl.TestResult> {
  try {
    const rawHost = input?.host?.trim()
    const host = rawHost ? normalizeHost(rawHost) : normalizeHost((await runtime.config.get())[HOST_KEY])
    if (rawHost && host === undefined)
      return { ok: false, message: "ptyctl 主机地址格式不正确，应形如 http://10.0.0.5:7718。" }
    if (host === undefined) return { ok: false, message: "请填写 ptyctl 主机地址。" }
    const token = input?.token?.trim() || (await runtime.secrets.get(TOKEN_KEY))
    if (!token) return { ok: false, message: "请填写 ptyctl 访问令牌。" }
    // PMT [261231]: 测试前同样校验令牌字符集，避免 fetch 抛出难懂的 Header invalid value。
    if (!/^[\x21-\x7e]+$/.test(token)) {
      return { ok: false, message: "访问令牌只能包含可打印的 ASCII 字符，不能有空格、换行或中文。" }
    }
    const projects = await listProjects({ host, token }, AbortSignal.timeout(8000))
    return {
      ok: true,
      message:
        projects.length === 0
          ? "连接成功，但当前令牌看不到任何项目。"
          : `连接成功，当前令牌可以访问 ${projects.length} 个项目。`,
    }
  } catch (cause) {
    return { ok: false, message: cause instanceof Error ? cause.message : String(cause) }
  }
}
