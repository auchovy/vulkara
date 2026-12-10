/// <reference path="../markdown.d.ts" />

export * as SkillPlugin from "./skill.js"

import { SkillPackage } from "@vulkara/vix/skill-package"
import { define } from "@vulkara/vix/effect/plugin"
import { Effect } from "effect"
import creatorContent from "./skill/creator.md" with { type: "text" }

export const Plugin = define({
  id: "vulkara.skill",
  effect: Effect.fn(function* (ctx) {
    // A built-in skill is the same SKILL.md package a published skill ships, read the same way.
    yield* ctx.skill.transform((editor) => {
      editor.add(SkillPackage.read("creator", creatorContent))
    })
  }),
})
