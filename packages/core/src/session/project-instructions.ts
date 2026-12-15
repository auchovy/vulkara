export * as ProjectInstructions from "./project-instructions.js"

import { Instructions } from "../instructions/index.js"

/** Stable instruction key used to notice edits to the Project's own instructions. */
export const key = Instructions.Key.make("core/project")

/** Rendered as its own system part on every Step, so the newest text always reaches the model. */
export const block = (prompt: string) =>
  [
    "# 项目指令",
    "",
    "项目所有者为本项目的每个会话写下了这些指令。",
    "只要当前项目是工作目录，这些指令就叠加在你自己的指令之上生效。",
    "",
    prompt,
  ].join("\n")

const notice = "项目指令已变更。最新的项目指令位于系统提示词中。"

// 基线刻意不包含这个键，因此这些渲染函数只用于生成“指令已更新”通知。
export const render = {
  initial: () => notice,
  changed: () => notice,
  removed: () => "项目指令不再适用。",
}
