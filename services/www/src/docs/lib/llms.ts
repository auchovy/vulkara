import { docsSections } from "./navigation"

export function renderLlmsTxt(site: URL) {
  const base = new URL(import.meta.env.BASE_URL, site)
  const sections = docsSections.flatMap((section) => [
    `## ${section.title}`,
    "",
    ...section.groups.flatMap((group) => [
      ...(group.title && group.title !== section.title ? [`### ${group.title}`, ""] : []),
      ...group.items.map((item) => {
        const path = item.slug === "index" ? "" : `${item.slug.replace(/\/index$/, "")}/`
        return `- [${item.title}](${new URL(`docs/${path}`, base)})`
      }),
      "",
    ]),
  ])

  return [
    "# Vulkara 文档",
    "",
    "> Vulkara 是开源的 AI agent 客户端。这里是使用文档与 .vix 插件开发手册。",
    "",
    `- [文档首页](${new URL("docs/", base)})`,
    "",
    ...sections,
  ].join("\n")
}
