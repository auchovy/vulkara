export * as DbroSkill from "./skill.js"

import { AbsolutePath } from "@vulkara/schema/schema"
import { Skill } from "@vulkara/schema/skill"
import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"

export const id = Skill.ID.make("dbro")

/** Model-visible, so it is English like every other prompt-side string. */
export const description =
  "Read-only queries over 达梦 8, MySQL, PostgreSQL, Oracle, Redis, Elasticsearch, RabbitMQ and ActiveMQ through the `dbro.*` tools: list configured data sources, inspect tables and columns, run one read-only statement or command. Load this skill before the first query."

/**
 * The body lives in `skills/dbro/SKILL.md` so the same file is both what the app lists and what the model reads.
 * The candidates cover the source layout (`src/`) and the built bundle layout (`dist/server/`).
 */
export function skillPath() {
  const candidates = [
    join(import.meta.dir, "..", "skills", "dbro", "SKILL.md"),
    join(import.meta.dir, "..", "..", "skills", "dbro", "SKILL.md"),
  ]
  return candidates.find((path) => existsSync(path)) ?? candidates[0]!
}

export async function load() {
  const path = skillPath()
  return Skill.Info.make({
    id,
    name: Skill.Name.make("DBRO"),
    description,
    path: AbsolutePath.make(path),
    content: await readFile(path, "utf8"),
  })
}
