import { describe, expect } from "bun:test"
import { AppNodeBuilder } from "@vulkara/kernel/effect/app-node-builder"
import { Effect } from "effect"
import { SkillPlugin } from "@vulkara/kernel/plugin/skill"
import { Skill } from "@vulkara/kernel/skill"
import { testEffect } from "../lib/effect"
import { host } from "./host"

const it = testEffect(AppNodeBuilder.build(Skill.node))

describe("SkillPlugin.Plugin", () => {
  // PMT ISSUE [261225]: the graph grammar moved back into built-in skills, so creator ships alongside plot2d, plot3d,
  // and markmap instead of being the only registered skill.
  it.effect("registers the built-in creator and graph skills", () =>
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

      // PMT ISSUE [261225]: assert creator and the three graph skills are registered in declaration order.
      expect(skills.map((item) => item.id)).toEqual([
        Skill.ID.make("creator"),
        Skill.ID.make("plot2d"),
        Skill.ID.make("plot3d"),
        Skill.ID.make("markmap"),
      ])
      expect(skills[0]).toMatchObject({
        name: "Plugin Creator",
        path: "skill://creator/SKILL.md",
        description: expect.stringContaining("Use when the user wants to create, change, or package a Vulkara plugin"),
      })
      // PMT ISSUE [261225]: each graph skill carries the grammar and tells the model when to load it.
      expect(skills[1]).toMatchObject({
        name: "2D Graph",
        path: "skill://plot2d/SKILL.md",
        description: expect.stringContaining("Use when the user asks to draw, plot, or visualize a 2D function"),
      })
      expect(skills[2]).toMatchObject({
        name: "3D Graph",
        path: "skill://plot3d/SKILL.md",
        description: expect.stringContaining("Use when the user asks to draw, plot, or visualize a 3D surface"),
      })
      expect(skills[3]).toMatchObject({
        name: "Mind Map",
        path: "skill://markmap/SKILL.md",
        description: expect.stringContaining("Use when the user asks for a mind map"),
      })
    }),
  )
})
