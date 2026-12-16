export * as PtyctlSkill from "./skill.js"

import { AbsolutePath } from "@vulkara/schema/schema"
import { Skill } from "@vulkara/schema/skill"
import { readFile } from "node:fs/promises"
import { join } from "node:path"

export const id = Skill.ID.make("ptyctl")

export const description =
  "用 `ptyctl.*` 列出服务器项目、读取项目说明、在项目节点执行命令。第一次调用前先加载本技能。"

/** 正文就是随包的 SKILL.md；源码目录与打包后的 dist/server 都用同一个相对位置。 */
export async function load() {
  const path = join(import.meta.dir, "..", "skills", "ptyctl", "SKILL.md")
  return Skill.Info.make({
    id,
    name: Skill.Name.make("PTY控制台"),
    description,
    path: AbsolutePath.make(path),
    content: await readFile(path, "utf8"),
  })
}
