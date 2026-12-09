import { Plugin } from "@vulkara/vix"
import type { Manifest } from "@vulkara/schema/plugin-manifest"
import { join } from "node:path"
import { Itsm } from "../src/rpc.js"
import { createService } from "../src/service.js"
import { load as loadSkill } from "../src/skill.js"
import { register } from "../src/tools.js"

const manifest = (await Bun.file(join(import.meta.dir, "..", "METAINF")).json()) as Manifest

export default Plugin.define({
  id: manifest.id,
  display: {
    name: manifest.display.name,
    description: manifest.display.description,
    category: manifest.display.category,
    icon: manifest.display.icon,
    tools: manifest.display.tools,
    skills: (manifest.skills ?? []).map((skill) => ({
      id: skill.id,
      name: skill.name,
      description: skill.description,
    })),
  },
  async activate(ctx) {
    // 页面订阅的是这里推的快照；工具与页面因此看到同一次运行。
    let publish: ((snapshot: Itsm.Snapshot) => void) | undefined
    const service = createService({
      data: ctx.paths.data,
      emit: (snapshot) => publish?.(snapshot),
    })

    const registration = await ctx.rpc.register(Itsm.Definition, {
      snapshot: () => service.snapshot(),
      start: (input) => service.start(input),
      stop: () => service.stop(),
      answer: (input) => service.answer(input.value),
      saveFlow: (input) => service.saveFlow(input),
      deleteFlow: (input) => service.deleteFlow(input.id),
      saveProfile: (input) => service.saveProfile(input),
    })
    publish = (snapshot) => void registration.events.emit("changed", snapshot).catch(() => undefined)

    const skill = await loadSkill()
    await ctx.skill.transform((editor) => {
      if (!editor.get(skill.id)) editor.add(skill)
    })

    await ctx.tool.transform((editor) => register(editor, service))
  },
})
