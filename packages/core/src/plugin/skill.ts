/// <reference path="../markdown.d.ts" />

export * as SkillPlugin from "./skill.js"

import { SkillPackage } from "@vulkara/vkx/skill-package"
import { define } from "@vulkara/vkx/effect/plugin"
import { Effect } from "effect"
import creatorContent from "./skill/creator.md" with { type: "text" }
// PMT ISSUE [261225]: move the plot2d/plot3d grammar out of the system prompt into built-in skills loaded on demand.
import plot2dContent from "./skill/plot2d.md" with { type: "text" }
// PMT ISSUE [261225]: ship the plot3d grammar as a built-in skill alongside plot2d.
import plot3dContent from "./skill/plot3d.md" with { type: "text" }
// PMT ISSUE [261225]: ship the markmap grammar as a built-in skill so the prompt only carries a short description.
import markmapContent from "./skill/markmap.md" with { type: "text" }

export const Plugin = define({
  id: "vulkara.skill",
  effect: Effect.fn(function* (ctx) {
    // A built-in skill is the same SKILL.md package a published skill ships, read the same way.
    yield* ctx.skill.transform((editor) => {
      // PMT ISSUE [261225]: creator stays the first built-in skill; graph syntax now loads from its own skills.
      editor.add(SkillPackage.read("creator", creatorContent))
      // PMT ISSUE [261225]: register the plot2d skill so sessions can load the full LaTeX statement grammar.
      editor.add(SkillPackage.read("plot2d", plot2dContent))
      // PMT ISSUE [261225]: register the plot3d skill so sessions can load the surface grammar.
      editor.add(SkillPackage.read("plot3d", plot3dContent))
      // PMT ISSUE [261225]: register the markmap skill so sessions can load the mind map grammar.
      editor.add(SkillPackage.read("markmap", markmapContent))
    })
  }),
})
