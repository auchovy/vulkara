export interface DocsNavItem {
  title: string
  slug: string
  description: string
}

export interface DocsNavGroup {
  title?: string
  items: DocsNavItem[]
}

export interface DocsSection {
  key: "docs" | "plugins"
  title: string
  landingSlug: string
  groups: DocsNavGroup[]
}

export const docsSections: DocsSection[] = [
  {
    key: "docs",
    title: "使用 Vulkara",
    landingSlug: "index",
    groups: [
      {
        title: "开始使用",
        items: [
          {
            title: "安装与首次启动",
            slug: "getting-started/install",
            description: "准备 Bun、从仓库启动桌面客户端，并完成第一次会话。",
          },
          {
            title: "桌面端导览",
            slug: "getting-started/desktop",
            description: "首页、会话、探索与设置分别在做什么。",
          },
        ],
      },
      {
        title: "原理",
        items: [
          {
            title: "架构与运行方式",
            slug: "architecture",
            description: "包的分层、一次会话的流程，以及插件如何进入运行时。",
          },
        ],
      },
    ],
  },
  {
    key: "plugins",
    title: "插件开发",
    landingSlug: "plugins/intro",
    groups: [
      {
        title: ".vix 插件开发手册",
        items: [
          {
            title: "1. 简介与名词",
            slug: "plugins/intro",
            description: "什么是 .vix、它包含哪些部件，以及宿主如何发现并加载它。",
          },
          {
            title: "2. 工程目录",
            slug: "plugins/project",
            description: "入口标准、METAINF、服务端与界面入口、构建脚本和完整目录树。",
          },
          {
            title: "3. 打包与分发",
            slug: "plugins/packaging",
            description: "生成单文件 .vix，理解安装校验、自动加载、版本升级与分发方式。",
          },
          {
            title: "4. API 参考",
            slug: "plugins/api",
            description: "服务端上下文、工具、技能、hooks、GUI 注册表、RPC、窗口桥与收件箱。",
          },
          {
            title: "5. 调试",
            slug: "plugins/debugging",
            description: "确认插件、界面和工具分别被加载，以及热更新不生效时查什么。",
          },
          {
            title: "6. 错误信息对照",
            slug: "plugins/errors",
            description: "宿主与打包器常见错误的原文、成因和处理方式。",
          },
          {
            title: "7. 路径速查",
            slug: "plugins/paths",
            description: "安装目录、发现目录、日志与宿主模块位置。",
          },
          {
            title: "8. 能力边界与常见问题",
            slug: "plugins/limits",
            description: "插件能做什么、不能做什么，以及最常见的问题。",
          },
        ],
      },
    ],
  },
]

export function docsHref(slug: string, anchor?: string) {
  const path = slug === "index" ? "" : `${slug.replace(/\/index$/, "")}/`
  return `${import.meta.env.BASE_URL}docs/${path}${anchor ? `#${anchor}` : ""}`
}

export function getDocsSection(slug: string) {
  return (
    docsSections.find((section) => section.groups.some((group) => group.items.some((item) => item.slug === slug))) ??
    docsSections[0]
  )
}

export function docsItem(slug: string) {
  return docsSections.flatMap((section) => section.groups.flatMap((group) => group.items)).find((item) => item.slug === slug)
}

export function docsPager(slug: string): { previous?: DocsNavItem; next?: DocsNavItem } {
  const items = getDocsSection(slug).groups.flatMap((group) => group.items)
  const index = items.findIndex((item) => item.slug === slug)
  if (index === -1) return {}
  return { previous: items[index - 1], next: items[index + 1] }
}
