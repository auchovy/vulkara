import { Plugin } from "@vulkara/vkx"
import type { Manifest } from "@vulkara/schema/plugin-manifest"
import type { Configuration } from "@vulkara/vkx/configuration"
import { join } from "node:path"
import { Ptyctl } from "../src/rpc.js"
import { readSettings, saveSettings, testConnection } from "../src/settings.js"
import { load as loadSkill } from "../src/skill.js"
import { register } from "../src/tools.js"

interface BundleManifest extends Manifest {
  readonly configuration?: Configuration
}

// 源码目录运行时读根目录的 METAINF；打包后读 dist/METAINF（pack 改写成带校验和的清单，字段不变）。
const manifest = (await Bun.file(join(import.meta.dir, "..", "METAINF")).json()) as BundleManifest

export default Plugin.define({
  id: manifest.id,
  display: {
    ...manifest.display,
    skills: manifest.skills?.map(({ id, name, description }) => ({ id, name, description })),
  },
  configuration: manifest.configuration,
  async activate(ctx) {
    await ctx.rpc.register(Ptyctl.Definition, {
      settings: () => readSettings(ctx),
      save: async (input, context) => {
        const outcome = await saveSettings(ctx, input)
        return "error" in outcome ? context.error("invalid", outcome.error, {}) : outcome.settings
      },
      // PMT [261231]: 透传 GUI 草稿主机与令牌，供测试连接使用。
      test: (input) => testConnection(ctx, input),
    })

    const skill = await loadSkill()
    await ctx.skill.transform((editor) => {
      if (!editor.get(skill.id)) editor.add(skill)
    })

    await ctx.tool.transform((editor) => register(editor, ctx))
  },
})
