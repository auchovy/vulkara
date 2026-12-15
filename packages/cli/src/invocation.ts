// Windows 的 `vkx.exe` 是内置 CLI 的硬链接，进程名决定使用以 `vkx` 为根的独立命令树。
// POSIX 上是 `vkx` 启动脚本 exec 出来的同一个 CLI，进程名同样保持为 `vulkara-cli`，不走这里。
export function invokedAsVkx(execPath: string) {
  const name = execPath.split(/[\\/]/).at(-1) ?? execPath
  return name.replace(/\.exe$/i, "").toLowerCase() === "vkx"
}
