export * as SessionSystemPrompt from "./system-prompt.js"

import PROMPT from "./runner/prompt/system.txt"

export function make(tools: ReadonlyArray<string>) {
  return render(PROMPT, tools)
}

export function render(prompt: string, tools: ReadonlyArray<string>) {
  const instructions: string[] = []
  if (tools.includes("shell")) {
    instructions.push(
      "- 优先使用专用工具，而不是 shell 命令；只有当工具无法完成所需操作时，才退回使用 shell。",
    )
  }
  if (tools.includes("write")) {
    instructions.push(
      "- 使用 write 工具创建文件或整体替换文件内容。局部修改优先使用 edit 工具。",
    )
  }
  if (tools.includes("edit")) {
    instructions.push(
      "- 使用 edit 工具对现有文本文件做局部修改。它会把 `oldString` 中的精确文本替换为 `newString`，两者的值必须不同。默认情况下，`oldString` 必须恰好匹配一次。如果存在多处匹配，补充更多上下文使其唯一，或将 `replaceAll` 设置为 true 以替换所有出现。",
    )
  }
  return prompt.replace("${VULKARA_TOOL_GUIDANCE}", instructions.join("\n"))
}
