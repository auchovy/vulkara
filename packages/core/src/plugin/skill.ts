/// <reference path="../markdown.d.ts" />

export * as SkillPlugin from "./skill.js"

import { SkillPackage } from "@vulkara/vkx/skill-package"
import { define } from "@vulkara/vkx/effect/plugin"
import { Effect } from "effect"
import creatorContent from "./skill/creator.md" with { type: "text" }
// PMT ISSUE [261225]: ship the plot code block grammar as a built-in skill so sessions can draw function graphs.
import plotContent from "./skill/plot.md" with { type: "text" }

export const Plugin = define({
  id: "vulkara.skill",
  effect: Effect.fn(function* (ctx) {
    // A built-in skill is the same SKILL.md package a published skill ships, read the same way.
    yield* ctx.skill.transform((editor) => {
      editor.add(SkillPackage.read("creator", creatorContent))
      // PMT ISSUE [261225]: register the plot skill beside creator so the model can load its grammar on demand.
      editor.add(SkillPackage.read("plot", plotContent))
    })
  }),
})
