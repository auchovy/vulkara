import { describe, expect } from "bun:test"
import { AppNodeBuilder } from "@vulkara/core/effect/app-node-builder"
import { Effect } from "effect"
import { SkillPlugin } from "@vulkara/core/plugin/skill"
import { Skill } from "@vulkara/core/skill"
import { testEffect } from "../lib/effect"
import { host } from "./host"

const it = testEffect(AppNodeBuilder.build(Skill.node))

describe("SkillPlugin.Plugin", () => {
  // PMT ISSUE [261225]: the plot skill now ships beside creator, so the registration test covers both.
  it.effect("registers the built-in creator and plot skills", () =>
    Effect.gen(function* () {
      const skill = yield* Skill.Service
      yield* SkillPlugin.Plugin.effect(
        host({
          skill: {
            list: () => Effect.die("unused skill.list"),
            local: () => Effect.die("unused skill.local"),
            transform: skill.transform,
            reload: skill.reload,
          },
        }),
      )
      const skills = yield* skill.list()

      // PMT ISSUE [261225]: assert both built-in skills are registered in catalog order.
      expect(skills.map((item) => item.id)).toEqual([Skill.ID.make("creator"), Skill.ID.make("plot")])
      expect(skills[0]).toMatchObject({
        name: "Plugin Creator",
        path: "skill://creator/SKILL.md",
        description: expect.stringContaining("Use when the user wants to create, change, or package a Vulkara plugin"),
      })
      // PMT ISSUE [261225]: the plot skill tells the model to draw function graphs with `plot` blocks.
      expect(skills[1]).toMatchObject({
        name: "Plot",
        path: "skill://plot/SKILL.md",
        description: expect.stringContaining("Use when the user asks to draw, plot, or visualize a function"),
      })
    }),
  )
})
