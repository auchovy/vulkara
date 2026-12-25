import { describe, expect } from "bun:test"
import { AppNodeBuilder } from "@vulkara/core/effect/app-node-builder"
import { Effect } from "effect"
import { SkillPlugin } from "@vulkara/core/plugin/skill"
import { Skill } from "@vulkara/core/skill"
import { testEffect } from "../lib/effect"
import { host } from "./host"

const it = testEffect(AppNodeBuilder.build(Skill.node))

describe("SkillPlugin.Plugin", () => {
  // PMT ISSUE [261225]: the plot skill was removed now that LaTeX plot2d grammar lives in the system prompt, so only
  // creator remains registered.
  it.effect("registers the built-in creator skill", () =>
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

      // PMT ISSUE [261225]: assert the sole built-in skill is creator.
      expect(skills.map((item) => item.id)).toEqual([Skill.ID.make("creator")])
      expect(skills[0]).toMatchObject({
        name: "Plugin Creator",
        path: "skill://creator/SKILL.md",
        description: expect.stringContaining("Use when the user wants to create, change, or package a Vulkara plugin"),
      })
    }),
  )
})
