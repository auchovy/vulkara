import { Plugin } from "@vulkara/vkx"
import type { Manifest } from "@vulkara/schema/plugin-manifest"
import { join } from "node:path"
import { Dbro } from "../src/rpc.js"
import { description, load } from "../src/skill.js"
import { deleteSource, saveOptions, saveSource, setDefault, snapshot, testSource } from "../src/sources.js"
import { register } from "../src/tools.js"

// Source layout reads the root METAINF; a packed bundle reads dist/METAINF (rewritten with a manifest checksum,
// same fields).
const manifest = (await Bun.file(join(import.meta.dir, "..", "METAINF")).json()) as Manifest

export default Plugin.define({
  id: manifest.id,
  display: {
    ...manifest.display,
    skills: manifest.skills?.map(({ id, name, description }) => ({ id, name, description })) ?? [
      { id: "dbro", name: "DBRO", description },
    ],
  },
  async activate(ctx) {
    await ctx.rpc.register(Dbro.Definition, {
      snapshot: () => snapshot(ctx),
      saveSource: async (input, context) => {
        const outcome = await saveSource(ctx, input)
        return "error" in outcome ? context.error("invalid", outcome.error, {}) : outcome.snapshot
      },
      deleteSource: async (input, context) => {
        const outcome = await deleteSource(ctx, input.name)
        return "error" in outcome ? context.error("invalid", outcome.error, {}) : outcome.snapshot
      },
      setDefault: async (input, context) => {
        const outcome = await setDefault(ctx, input.name)
        return "error" in outcome ? context.error("invalid", outcome.error, {}) : outcome.snapshot
      },
      saveOptions: async (input, context) => {
        const outcome = await saveOptions(ctx, input)
        return "error" in outcome ? context.error("invalid", outcome.error, {}) : outcome.snapshot
      },
      testSource: (input) => testSource(ctx, input),
    })

    const skill = await load()
    await ctx.skill.transform((editor) => {
      if (!editor.get(skill.id)) editor.add(skill)
    })

    await ctx.tool.transform((editor) => register(editor, ctx))
  },
})
