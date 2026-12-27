export * as ProjectInstructions from "./project-instructions.js"

import { Assemble } from "@vulkara/context"
import { Instructions } from "../instructions/index.js"

/** Stable instruction key used to notice edits to the Project's own instructions. */
// PMT ISSUE [261226]: 来源键由统一装配模块定义，避免快照、请求与领域模块各自写死字面量。
// PMT ISSUE [261226]: 来源键表改回 ContextAssemble.sourceKeys，删除未消费的来源元数据契约。
export const key = Instructions.Key.make(Assemble.sourceKeys.project)

/** Rendered as its own system part on every Step, so the newest text always reaches the model. */
export const block = (prompt: string) =>
  [
    "# Project instructions",
    "",
    "The project owner wrote these instructions for every session in this project.",
    "They apply on top of your own instructions for as long as this project is the working directory.",
    "",
    prompt,
  ].join("\n")

const notice = "The project instructions changed. The latest project instructions are in the system prompt."

// The baseline intentionally omits this key, so these renderers only feed the "instructions updated" notice.
export const render = {
  initial: () => notice,
  changed: () => notice,
  removed: () => "The project instructions no longer apply.",
}
