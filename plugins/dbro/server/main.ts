import { Plugin } from "@vulkara/vix"
import * as DbroSkill from "../src/skill.js"
import * as DbroTools from "../src/tools.js"

// A plugin declares in code what an installed bundle declares in `METAINF`: identity, display and its user-level
// configuration. Keeping it here means the registry has no file to read.
export default Plugin.define({
  id: "changhong.vulkara.dbro",
  display: {
    name: "DBRO",
    description:
      "只读查询达梦 8、MySQL、PostgreSQL、Oracle、Redis、Elasticsearch、RabbitMQ 和 ActiveMQ：统一入口，没有写开关，读写请求一律拦截。",
    category: "data",
    icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="7" fill="#0f6b60"/><path d="M6.6 6.75H17.4V17.25A5.4 2.1 0 0 1 6.6 17.25Z" fill="#f2fbf7" stroke="#064a42" stroke-width="1.2" stroke-linejoin="round"/><ellipse cx="12" cy="6.75" rx="5.4" ry="2.1" fill="#8ad9c8" stroke="#064a42" stroke-width="1.2"/><rect x="7.4" y="10.6" width="9.2" height="1.4" rx="0.7" fill="#0f8f7d"/><rect x="7.4" y="14.1" width="9.2" height="1.4" rx="0.7" fill="#0f8f7d"/></svg>',
    tools: ["dbro.*"],
    skills: [
      {
        id: "dbro",
        name: "DBRO",
        description:
          "用 `dbro.*` 工具只读查询达梦 8、MySQL、PostgreSQL、Oracle、Redis、Elasticsearch、RabbitMQ 和 ActiveMQ。第一次查询前先加载本技能。",
      },
    ],
  },
  // The drivers are bundled with the plugin, so the host prepares no per-plugin runtime and the query path needs
  // nothing installed on the machine.
  configuration: {
    title: "DBRO 设置",
    properties: {
      sources: { type: "array", items: { type: "string" }, default: [] },
      defaultSource: { type: "string", default: "" },
      timeout: { type: "number", default: 30 },
      maxRows: { type: "number", default: 200 },
    },
  },
  async activate(ctx) {
    const skill = await DbroSkill.load()
    await ctx.skill.transform((editor) => {
      if (!editor.get(skill.id)) editor.add(skill)
    })

    await ctx.tool.transform((editor) => DbroTools.register(editor, ctx))
  },
})
