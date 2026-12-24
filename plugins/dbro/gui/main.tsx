import { Plugin, SettingsPage, Style } from "@vulkara/vkx/gui"
import { catalog } from "./i18n.js"
import { Settings } from "./settings.js"
import { css } from "./styles.js"

/**
 * 设置 → DBRO。
 *
 * 数据源、查询限制和加密口令都存在插件服务端：这里只通过插件 RPC 读写，助手只能按数据源名称调用，
 * 页面拿到的口令状态也只有“是否已保存”。
 */
const setup: Plugin.Setup = (ctx) => {
  ctx.add(Style, css)

  ctx.add(SettingsPage, {
    id: "dbro",
    icon: "database",
    get title() {
      return ctx.t("dbro.page.title")
    },
    get entries() {
      return [
        {
          id: "dbro-default-source",
          title: ctx.t("dbro.default.label"),
          description: ctx.t("dbro.default.description"),
          keywords: "dbro default source 默认 数据源",
        },
        {
          id: "dbro-add-source",
          title: ctx.t("dbro.source.add.title"),
          description: ctx.t("dbro.source.add.description"),
          keywords: "dbro source add host port database 数据源 添加 主机 数据库",
        },
        {
          id: "dbro-timeout",
          title: ctx.t("dbro.options.timeout.title"),
          description: ctx.t("dbro.options.timeout.description"),
          keywords: "dbro timeout 超时",
        },
        {
          id: "dbro-max-rows",
          title: ctx.t("dbro.options.maxRows.title"),
          description: ctx.t("dbro.options.maxRows.description"),
          keywords: "dbro max rows 行数",
        },
      ]
    },
    render: () => <Settings ctx={ctx} />,
  })
}

export default Plugin.define({ setup, i18n: catalog })
