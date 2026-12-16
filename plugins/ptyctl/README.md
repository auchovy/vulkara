# PTY控制台

在已授权的服务器项目节点上执行一行命令。

## 配置

在 **设置 → PTY控制台** 填写：

- **主机地址**：ptyctl HTTP API 地址，例如 `http://10.0.0.5:7718`。省略 `http://` 时自动补上，末尾斜杠和查询串会被去掉。
- **访问令牌**：ptyctl 签发的 Bearer 令牌（形如 `pctl_...`），保存为加密凭据。保存后不回显；留空保存则保留已有令牌。

测试连接使用已保存的主机地址和令牌。

## 工具

| 工具 | 作用 |
| --- | --- |
| `ptyctl.projects` | 列出当前令牌可访问的项目（id 与名字） |
| `ptyctl.prompts` | 读取项目的 Markdown 说明：服务职责与节点键 |
| `ptyctl.exec` | 在项目节点上执行一行命令；可按 `service` 或 `keys` 限定节点，`timeout` 为 1–3600 秒，默认 300 |

每个节点返回 `key`、`code`、`output`、`truncated`、`error`。`error` 是该节点离线、无权限或超时的原因，不影响其他节点；输出超过 1 MiB 时 `truncated` 为 `true`。

主机地址与令牌保存在插件服务端，设置页只返回地址和是否已保存令牌。工具调用每次读取当前配置。

## 开发

在 `plugins/ptyctl` 目录下：

```sh
bun run typecheck
bun run typecheck:gui
bun run build
bun run pack
```
