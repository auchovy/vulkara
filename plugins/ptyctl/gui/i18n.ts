import type { Catalog } from "@vulkara/vkx/gui"

/** 设置页文案。英文是源语言，也是缺键时的兜底；中文必须齐全。 */
export const catalog: Catalog = {
  en: {
    "ptyctl.section.title": "PTY Console",
    "ptyctl.page.description":
      "Connect to a ptyctl control plane for assistant commands on authorized server nodes.",
    "ptyctl.host.title": "Host",
    "ptyctl.host.description":
      "ptyctl HTTP API address, e.g. http://10.0.0.5:7718. http:// is added when omitted.",
    "ptyctl.host.placeholder": "http://10.0.0.5:7718",
    "ptyctl.token.title": "Token",
    "ptyctl.token.description.saved": "Saved as an encrypted secret. Leave blank to keep it.",
    "ptyctl.token.description.empty": "No token saved yet.",
    "ptyctl.token.description.entry": "Access token for the ptyctl control plane, stored as an encrypted secret.",
    "ptyctl.token.placeholder.saved": "Leave blank to keep the saved token",
    "ptyctl.token.placeholder.empty": "pctl_...",
    "ptyctl.connection.title": "Connection",
    // PMT [261231]: 测试连接改为测试当前输入，文案同步更新。
    "ptyctl.connection.description": "Tests the host and token currently entered.",
    "ptyctl.test": "Test connection",
    "ptyctl.save": "Save",
    "ptyctl.saved": "Saved.",
    "ptyctl.loading": "Loading settings…",
    "ptyctl.loadError": "Could not load settings: {{message}}",
  },
  zh: {
    "ptyctl.section.title": "PTY控制台",
    "ptyctl.page.description": "连接 ptyctl 控制面，供助手在已授权的服务器节点上执行命令。",
    "ptyctl.host.title": "主机地址",
    "ptyctl.host.description": "ptyctl HTTP API 地址，例如 http://10.0.0.5:7718。省略 http:// 会自动补上。",
    "ptyctl.host.placeholder": "http://10.0.0.5:7718",
    "ptyctl.token.title": "访问令牌",
    "ptyctl.token.description.saved": "已保存为加密凭据。留空保持不变。",
    "ptyctl.token.description.empty": "还没有保存令牌。",
    "ptyctl.token.description.entry": "ptyctl 控制面的访问令牌，保存为加密凭据。",
    "ptyctl.token.placeholder.saved": "留空保持不变",
    "ptyctl.token.placeholder.empty": "pctl_...",
    "ptyctl.connection.title": "连接",
    // PMT [261231]: 测试连接改为测试当前输入，文案同步更新。
    "ptyctl.connection.description": "测试当前填写的主机地址和令牌。",
    "ptyctl.test": "测试连接",
    "ptyctl.save": "保存",
    "ptyctl.saved": "已保存。",
    "ptyctl.loading": "正在读取设置…",
    "ptyctl.loadError": "读取设置失败：{{message}}",
  },
}
