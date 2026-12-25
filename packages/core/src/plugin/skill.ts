/// <reference path="../markdown.d.ts" />

export * as SkillPlugin from "./skill.js"

import { SkillPackage } from "@vulkara/vkx/skill-package"
import { define } from "@vulkara/vkx/effect/plugin"
import { Effect } from "effect"
import creatorContent from "./skill/creator.md" with { type: "text" }

export const Plugin = define({
  id: "vulkara.skill",
  effect: Effect.fn(function* (ctx) {
    // A built-in skill is the same SKILL.md package a published skill ships, read the same way.
    yield* ctx.skill.transform((editor) => {
      // PMT ISSUE [261225]: plot formulas now use LaTeX in `plot2d` blocks with the grammar in the system prompt, so
      // the separate plot skill is gone and creator is the only built-in skill.
      editor.add(SkillPackage.read("creator", creatorContent))
    })
  }),
})
