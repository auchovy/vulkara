import path from "node:path"

export interface PluginEnvironmentInput {
  readonly resources: string
  readonly exists: (file: string) => boolean
}

export type PluginEnvironment = {
  readonly VULKARA_DIR_ROOT: string
  readonly VULKARA_SDK_ROOT?: string
}

// 应用自身的 resources 始终是插件 SDK 和安装根的唯一来源：多个 channel 并存时，
// 继承的 shell 环境或注册表变量可能指向另一个安装，不能让它覆盖本进程。
export function pluginEnvironment(input: PluginEnvironmentInput): PluginEnvironment {
  const sdk = path.join(input.resources, "sdk")
  const environment = { VULKARA_DIR_ROOT: path.dirname(input.resources) }

  if (input.exists(path.join(sdk, "sdk.json"))) return { ...environment, VULKARA_SDK_ROOT: sdk }

  return environment
}
