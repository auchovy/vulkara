export * as ItsmSkill from "./skill.js"

import { AbsolutePath } from "@vulkara/schema/schema"
import { Skill } from "@vulkara/schema/skill"
import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"

export const id = Skill.ID.make("itsm")

/** 给模型看的说明，和其他 prompt 侧文本一样用英文。 */
export const description =
  "Fill a 长虹 ITSM ticket with the `itsm.*` tools: list process templates, start one run, and read past runs. The engine replays a template deterministically, never decides on its own, and leaves the supplement stage unsubmitted. Load this skill before the first `itsm.*` call."

/** 正文就是随包的那份 SKILL.md，插件列表与模型读的是同一份文件。 */
export function skillPath() {
  return join(import.meta.dir, "..", "skills", "itsm", "SKILL.md")
}

export async function load() {
  const path = skillPath()
  if (!existsSync(path)) throw new Error(`缺少随包技能：${path}`)
  return Skill.Info.make({
    id,
    name: Skill.Name.make("ITSM 工单"),
    description,
    path: AbsolutePath.make(path),
    content: await readFile(path, "utf8"),
  })
}
