export * as SkillInstructions from "./instructions.js"

import { makeLocationNode } from "@vulkara/util/effect/app-node"
import { Context, Effect, Layer, Schema } from "effect"
import { Permission } from "../permission.js"
import { Skill } from "../skill.js"
import { Instructions } from "../instructions/index.js"

const Summary = Schema.Struct({
  id: Skill.ID,
  name: Skill.Name,
  description: Schema.String,
})
type Summary = typeof Summary.Type

const entries = (skills: ReadonlyArray<Summary>) =>
  skills.flatMap((skill) => [
    "  <skill>",
    `    <id>${skill.id}</id>`,
    `    <name>${skill.name}</name>`,
    `    <description>${skill.description}</description>`,
    "  </skill>",
  ])

const render = (skills: ReadonlyArray<Summary>) =>
  [
    "技能为特定任务提供专门的指令和工作流。",
    "当任务匹配技能描述时，使用 skill 工具加载该技能。",
    "用户也可能直接调用技能。发生这种情况时，技能指令会以 <skill_content> 块的形式出现在对话中，形状与 skill 工具返回的一致。已经以这种方式出现的技能不需要再次调用。",
    ...(skills.length === 0
      ? ["当前没有可用的技能。"]
      : ["<available_skills>", ...entries(skills), "</available_skills>"]),
  ].join("\n")

const update = Instructions.listUpdate<Summary>({
  key: (skill) => skill.id,
  changed: (before, after) => before.name !== after.name || before.description !== after.description,
  entries,
  render,
  text: {
    replaced: "可用的技能已变更。本列表取代之前可用的技能列表。",
    added: "除之前列出的技能外，还有新的技能可用：",
    changed: "以下技能已变更。每项会以相同 ID 替换之前列出的技能：",
    removed: (ids) => `以下技能 ID 不再可用，禁止使用：${ids}。`,
  },
})

export interface Interface {
  /** Lists skills the given ruleset does not deny; callers pass the merged agent and Session permissions. */
  readonly load: (permissions: Permission.Ruleset) => Effect.Effect<Instructions.List>
}

export class Service extends Context.Service<Service, Interface>()("@vulkara/SkillInstructions") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const skills = yield* Skill.Service

    return Service.of({
      load: Effect.fn("SkillInstructions.load")(function* (permissions) {
        const available = Skill.available(yield* skills.list(), permissions)
          .flatMap((skill) =>
            skill.description === undefined || skill.autoinvoke === false
              ? []
              : [{ id: skill.id, name: skill.name, description: skill.description }],
          )
          .toSorted((a, b) => a.id.localeCompare(b.id))
        return Instructions.make<ReadonlyArray<Summary>>({
          key: Instructions.Key.make("core/skill-guidance"),
          // No turn layer: the skill list is a catalog that happens to change when a skill is installed,
          // not supply recomputed per turn. Declaring L4 put the whole list — 2.1 KB here — in the request
          // tail on every step, which is exactly what the frozen baseline exists to avoid. Without a layer
          // the list freezes into L1, and a change becomes an L4 notice carrying only the diff, until the
          // next rebake folds the new list in.
          codec: Schema.toCodecJson(Schema.Array(Summary)),
          read: Effect.succeed(available.length === 0 ? Instructions.removed : available),
          render: {
            initial: render,
            changed: update,
            removed: () => "技能指引不再可用。不要使用任何之前列出的技能。",
          },
        })
      }),
    })
  }),
)

export const node = makeLocationNode({ service: Service, layer, deps: [Skill.node] })
