---
name: Plugin Creator
category: developer-tools
description: "当用户想创建、修改或打包 Vulkara 插件（.vkx）或包含在其中的技能时使用。涵盖查找随附的 SDK、项目骨架、METAINF、服务器和 GUI 入口、构建、打包以及图标。"
icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="7" fill="#6d4fd6"/><rect x="7.8" y="5.8" width="3.6" height="3.4" rx="1.5" fill="#e6dcff" stroke="#3d2790" stroke-width="1.2" stroke-linejoin="round"/><rect x="12.6" y="5.8" width="3.6" height="3.4" rx="1.5" fill="#e6dcff" stroke="#3d2790" stroke-width="1.2" stroke-linejoin="round"/><rect x="5.6" y="9.2" width="12.8" height="9" rx="2.2" fill="#f4efff" stroke="#3d2790" stroke-width="1.3" stroke-linejoin="round"/><path d="M8.2 11.8c1-.6 2.3-.8 3.4-.5" stroke="#c9b8ff" stroke-width="1.1" stroke-linecap="round" fill="none"/></svg>'
---

<!--
  内置技能包。上面的 frontmatter 由 SkillPackage 解析；下面的正文是模型加载的内容。
  有意使用中文编写：它是提示词侧材料，它指向的插件手册才是权威。
-->

# 构建 Vulkara 插件

插件通过工具、技能、命令、钩子、agent、配置或桌面 GUI 扩展 Vulkara。交付一个能安装、构建并运行的项目——不是它的草图。

权威参考是在线手册：**https://vulk.auchovy.com/vkx/**。当本技能没有覆盖某个字段或行为时阅读它，绝不要编造 manifest 键。

## SDK

应用随附插件构建所依赖的包。它们不发布到 npm，所以这棵目录树是唯一来源：

```bash
echo "$VULKARA_SDK_ROOT"
ls "$VULKARA_SDK_ROOT/npm"
```

应用为它启动的每个进程（包括应用内打开的终端）都设置 `VULKARA_DIR_ROOT` 和 `VULKARA_SDK_ROOT`，并始终指向自己的安装目录，以便多个渠道可以共存。持久化 shell 变量并非在所有平台上都有保证：Windows 安装器把两者写入 `HKCU\Environment` 并把安装根目录加入 `PATH`；Linux deb/rpm 写入 `/etc/profile.d`（仅登录 shell 加载）并链接 `/usr/bin/vkx`；Linux AppImage 不运行安装脚本也不写入任何内容；macOS `.app` 包从不修改 `PATH` 或 shell profile。`vkx` 自身先从自己的安装根目录解析 SDK——macOS 上是 `/Applications/Vulkara.app/Contents/Resources/sdk`，Windows 上是安装目录内的 `resources\sdk`，Linux 上是可执行文件旁的 `resources/sdk`——只有找不到时才回退到 `VULKARA_SDK_ROOT` 和 `VULKARA_DIR_ROOT/resources/sdk`（空值会被忽略）。如果其中都没有 `sdk.json`，这个构建就没有 SDK：告诉用户并停止。不要从网络拉取 `@vulkara/*`。

这棵目录树包含 `@vulkara/vkx`、`@vulkara/schema`、`@vulkara/protocol`、`@vulkara/client`、`@vulkara/ai` 和 `@vulkara/util` 的 tarball。`$VULKARA_SDK_ROOT/README.md` 列出了它们的准确版本；它们与正在运行的应用匹配，所以绝不要替换成你自己的版本。

`effect`、`@vulkara/vkx` 和 `@vulkara/schema` 是宿主模块：应用运行它们，插件共享这些实例。它们应放在 `METAINF.externals` 中，绝不要打包——第二份副本会破坏 fiber、schema 和 layer。

## 快速开始

先检查 `bun --version`。如果没有 Bun，用官方安装器安装（macOS 和 Linux 上 `curl -fsSL https://bun.sh/install | bash`，或在 https://bun.sh 查看对应平台的命令），然后启动一个新 shell 以便 `bun` 在 `PATH` 中。

```bash
vkx init acme-notes --template server --name "Acme Notes"
cd acme-notes
```

`--template` 接受 `server`、`gui` 或 `tui`。`vkx` 的位置：Windows 安装器在安装根目录添加 `vkx.exe` 硬链接到 `PATH`，Linux deb/rpm 把 `/usr/bin/vkx` 链接到应用的 shim（登录 shell 还会得到环境变量），macOS 把它放在 `/Applications/Vulkara.app/Contents/vkx` 而不动 `PATH`，AppImage 不运行安装脚本。当 `vkx` 不在 `PATH` 中时，调用完整路径，或者改用下面的模板创建项目。该命令会写入 manifest、包文件、入口和 build/pack 脚本，并把 SDK 树复制到 `sdk/`，以便 `package.json` 使用相对的 `file:./sdk/npm/...` 路径。

手动搭建时按下面的模板编写项目：先执行 `mkdir -p acme-notes/{server,script} && cd acme-notes`，然后把 SDK 树复制到项目中：`SDK="${VULKARA_SDK_ROOT:?}"; cp -R "$SDK" ./sdk && ls ./sdk/npm`。`package.json` 通过相对的 `file:./sdk/npm/...` 路径依赖每个工作区 tarball，并在 `overrides` 下重复它们：没有 overrides，Bun 会从 npm 解析 tarball 的传递 `@vulkara/*` 需求并失败，因为那些版本从未发布。

```json
{
  "name": "acme.notes",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "build": "bun run script/build.ts",
    "pack": "bun run script/pack.ts"
  },
  "dependencies": {
    "@vulkara/vkx": "file:./sdk/npm/vulkara-vkx-<version>.tgz",
    "@vulkara/schema": "file:./sdk/npm/vulkara-schema-<version>.tgz",
    "@vulkara/protocol": "file:./sdk/npm/vulkara-protocol-<version>.tgz",
    "@vulkara/client": "file:./sdk/npm/vulkara-client-<version>.tgz",
    "@vulkara/ai": "file:./sdk/npm/vulkara-ai-<version>.tgz",
    "@vulkara/util": "file:./sdk/npm/vulkara-util-<version>.tgz",
    "effect": "<effect version>"
  },
  "overrides": {
    "@vulkara/vkx": "file:./sdk/npm/vulkara-vkx-<version>.tgz",
    "@vulkara/schema": "file:./sdk/npm/vulkara-schema-<version>.tgz",
    "@vulkara/protocol": "file:./sdk/npm/vulkara-protocol-<version>.tgz",
    "@vulkara/client": "file:./sdk/npm/vulkara-client-<version>.tgz",
    "@vulkara/ai": "file:./sdk/npm/vulkara-ai-<version>.tgz",
    "@vulkara/util": "file:./sdk/npm/vulkara-util-<version>.tgz"
  }
}
```

把每个 `<version>` 替换为 `ls ./sdk/npm` 打印的名称。在 Windows 上，这些 `file:` 值要使用正斜杠（`file:./sdk/...`），否则 Bun 会误读路径。然后：

```bash
bun install
bun run build
bun run pack
```

`bun install` 还会从 npm 获取第三方包（`effect`、`@ai-sdk/*`、`gray-matter` 等）；随附的 `@vulkara/*` tarball 覆盖其余部分。在项目中保留 `sdk/` 副本意味着以后升级或卸载应用不会破坏 `bun install`。

## 不构建直接开发

宿主会加载带有 `METAINF` 的目录，`.ts` 也是有效的服务器入口。把配置指向该项目，每次保存都会重新加载插件：

```json
{
  "plugins": ["./plugins/acme-notes"]
}
```

把它放进工作区的 `vulkara.json`；路径相对于该文件解析。宿主递归监视该目录，所以编辑 `server/main.ts` 或添加技能无需安装即可生效。`bun install` 必须至少运行过一次，因为直接 `@vulkara/schema/*` 导入从项目的 `node_modules` 解析。

同一个插件之后可以打包并安装为 `.vkx`；源码不需要任何改动。

## 项目布局

```
<plugin-dir>/
├── METAINF                 # 必需：manifest
├── README.md               # 必需：面向用户的介绍，显示在插件页面
├── package.json            # 必需：依赖和脚本
├── sdk/                    # 随附的 @vulkara/* tarball，供 file: 依赖使用
├── tsconfig.json           # 推荐：编辑器与类型检查
├── vite.config.ts          # 仅当有 GUI 时
├── server/
│   └── main.ts             # 必需：服务器入口
├── gui/
│   └── main.tsx            # 可选：GUI 入口，构建为 gui/main.cjs
├── skills/
│   └── <skill-id>/
│       └── SKILL.md        # 可选：随附技能正文
├── script/
│   ├── build.ts            # 必需：构建脚本
│   └── pack.ts             # 必需：打包脚本
└── dist/                   # 构建输出，绝不提交
```

一条规则决定每个入口，`METAINF.entry` 是唯一权威：

- 路径相对于插件根目录，无扩展名，并以 `/main` 结尾，例如 `server/main`。
- 每部分有自己的目录，按部分命名：`server/`、`gui/`、`tui/`、`rpc/`。
- `server`、`rpc` 和 `tui` 按 `.ts → .tsx → .js → .mjs` 查找。
- `gui` 只接受 CommonJS 构建（`.js` / `.cjs`）；TypeScript 源码和 ESM 不能作为 GUI 入口。
- 不要依赖旧式回退（`server/index`、`src/index`、`index`、`gui/index`、`gui-experimental`）：它们能加载，但每次都会记录弃用警告。

## METAINF

```json
{
  "apiVersion": 1,
  "id": "acme.notes",
  "version": "0.1.0",
  "requires": { "vulkara": "^2.2.0" },
  "entry": {
    "server": "server/main",
    "gui": "gui/main"
  },
  "externals": ["effect", "@vulkara/vkx", "@vulkara/schema"],
  "display": {
    "name": "Acme Notes",
    "description": "将项目笔记收集到可搜索的面板中。",
    "category": "productivity",
    "tools": ["acme.notes.*"],
    "icon": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\">…</svg>"
  },
  "skills": [
    {
      "id": "acme-notes",
      "name": "Acme Notes",
      "description": "使用 acme.notes 工具读写项目笔记。",
      "path": "skills/acme-notes/SKILL.md"
    }
  ],
  "assets": []
}
```

字段规则：

- `apiVersion` 只接受 `1`。
- `id` 也是安装目录名。它不能等于内置插件 id，也不能与内置插件 id 前缀重叠。
- `requires.vulkara` 只是最低版本检查：`^2.2.0` 的行为像 `>= 2.2.0`，没有上限。
- `entry.server` 必需。只有声明了 `entry.gui` 时才加载 GUI。
- `externals` 由宿主提供，不进入构建；运行时把它们提供给插件，安装器在本机有对应副本时会把磁盘副本链接进插件的 `node_modules`。服务器入口至少列出 `effect`、`@vulkara/vkx` 和 `@vulkara/schema`。每一项必须是包名，绝不能是子路径：链接指向包根目录，而像 `@vulkara/schema/plugin-manifest` 这样的子路径没有可链接的目录。
- `display.name` 和 `display.description` 必需，安装时会校验。
- `display.tools` 仅用于展示，例如 `acme.notes.*`。
- `display.icon` 是可选的 inline SVG；见“图标”。
- `skills[].path` 必须指向包内的文件，且技能仍必须在 `activate` 中注册。
- `files` 由打包脚本写入；绝不要手写。

Python 运行时通过 `runtime` 声明（这里的模板不会生成）：

```json
"runtime": { "python": ">=3.10", "dependencies": ["pymysql>=1.0"] }
```

## server/main.ts

默认导出是 `Plugin.define`；它的 `id` 必须等于 manifest 中的 id。`activate` 在每次加载时运行。

```ts
import { Plugin } from "@vulkara/vkx"
import { PluginManifest } from "@vulkara/schema/plugin-manifest"
import { Schema } from "effect"

const manifest = PluginManifest.decode(
  await Bun.file(new URL("../METAINF", import.meta.url)).json(),
)

export default Plugin.define({
  id: manifest.id,
  // Explore 卡片读取 METAINF.display；已安装页面读取这里的 display。复用 manifest 可避免两者漂移。
  display: manifest.display,

  async activate(ctx) {
    await ctx.tool.transform((tools) => {
      tools.namespace({ name: "acme.notes", description: "项目笔记" })
      tools.add({
        name: "search",
        description: "搜索项目笔记。",
        input: Schema.Struct({ query: Schema.String }),
        output: Schema.Struct({ hits: Schema.Array(Schema.String) }),
        execute: async ({ query }) => ({ output: { hits: [] }, content: query }),
      })
    })
  },
})
```

展示数据有两个来源，两者都必须存在，否则图标会在 Explore 中显示、安装后消失：

- `METAINF.display` 驱动安装前的发现卡片。
- `Plugin.define` 的 `display` 驱动已安装插件页面。
- 如上所述复用 manifest 的 `display`，是让它们保持一致的最简单方式。

工具说明：

- `input` 是 Effect Schema。模型的参数会按它校验；用 `Schema.optional` 标记可选字段。
- `execute` 返回 `{ output, content }`；`content` 是时间线渲染的内容。
- `options.namespace` 设置工具名前缀；`options.permission` 提供给权限规则；`options.codemode` 决定工具是否进入代码模式目录。

服务器 `ctx` 域：

| 域 | 用途 |
| --- | --- |
| `ctx.tool` | 注册工具；`hook("execute.before" / "execute.after")` |
| `ctx.skill` | 注册技能 |
| `ctx.agent` | 添加、修改或移除 agent |
| `ctx.command` | 服务器端命令 |
| `ctx.session` | 会话操作以及 `prompt` / `context` / `retry` 钩子；使用 `session.execution.succeeded` 等事件检测运行结束 |
| `ctx.event` | 订阅服务器事件；始终用 `types` 过滤 |
| `ctx.config` | manifest 的 `configuration` 声明的用户级配置 |
| `ctx.storage` | 插件自己的 JSON 状态 |
| `ctx.memory` | 插件自己的长期记忆，按插件隔离 |
| `ctx.secrets` | 加密凭据 |
| `ctx.paths` | 插件的 `data` / `cache` / `log` 目录 |
| `ctx.inbox` | 向应用收件箱投递条目 |
| `ctx.rpc` | 注册或调用跨进程 RPC 契约 |

只订阅你处理的事件类型。`session.text.delta` 和 `session.reasoning.delta` 每秒到达数十次；绝不要全量订阅它们。

## 随附技能

`skills/<skill-id>/SKILL.md` 包含 frontmatter 加正文：

```markdown
---
name: Acme Notes
description: 使用 acme.notes 工具读写项目笔记。
---

# Acme Notes

当用户想查看或整理项目笔记时，使用 `acme.notes.search`。
```

在 `activate` 中读取并注册它：

```ts
import { AbsolutePath } from "@vulkara/schema/schema"
import { Skill } from "@vulkara/schema/skill"

const file = new URL("../skills/acme-notes/SKILL.md", import.meta.url)
const content = await Bun.file(file).text()

await ctx.skill.transform((skills) =>
  skills.add(
    Skill.Info.make({
      id: Skill.ID.make("acme-notes"),
      name: Skill.Name.make("Acme Notes"),
      description: "使用 acme.notes 工具读写项目笔记。",
      path: AbsolutePath.make(file.pathname),
      content,
    }),
  ),
)
```

## GUI（可选）

`gui/main.tsx` 默认导出一个 GUI `Plugin.define`，且 `setup` 必须同步。

```tsx
import { Command, Plugin, Slot } from "@vulkara/vkx/gui"

export default Plugin.define({
  setup(ctx) {
    ctx.add(Slot, {
      at: "window.bottom",
      render: () => <div>Acme Notes</div>,
    })
    ctx.add(Command, {
      id: "open",
      title: "Acme: open notes",
      run: () => ctx.toast.show({ title: "Acme Notes" }),
    })
  },
})
```

`vite.config.ts` 使用预设：

```ts
import { defineConfig } from "vite"
import { gui } from "@vulkara/vkx/gui/vite"

export default defineConfig({ plugins: [gui()] })
```

有 GUI 时在项目中安装构建工具链：

```bash
bun add -d vite vite-plugin-solid solid-js
```

预设会拒绝其模块允许列表之外的任何内容，所以 GUI bundle 只能导入 `effect`、`@vulkara/vkx/gui`、`@vulkara/vkx/gui/main`、`@vulkara/vkx/rpc`、`@vulkara/schema/rpc`、`@vulkara/client`、`@vulkara/client/effect`、`solid-js` 家族、`@vulkara/client/solid` 以及 `@vulkara/vkx/gui/{file,review,browser}`。其他一切都会导致构建失败。

GUI 约束：

- 构建输出是 `dist/gui/main.cjs`，必须是 CommonJS，不含 `import` / `export` 语句。
- 第三方 GUI 只在桌面应用中加载，绝不在 web 客户端加载。
- 内置组件的渲染不可替换。允许新增注册表条目、槽位内容、CSS 和主题。
- 复用内置插件 id 的 GUI 会被视为冲突并拒绝，永不加载。

## 构建

`script/build.ts`：

```ts
import { existsSync } from "node:fs"
import { cp, mkdir, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"

const root = join(import.meta.dir, "..")
const dist = join(root, "dist")
const manifest = await Bun.file(join(root, "METAINF")).json()

await rm(dist, { recursive: true, force: true })
await mkdir(join(dist, "server"), { recursive: true })

const build = await Bun.build({
  entrypoints: [join(root, "server/main.ts")],
  target: "bun",
  format: "esm",
  outdir: join(dist, "server"),
  naming: "main.js",
  external: [...manifest.externals, "node:*"],
})

if (!build.success) {
  for (const log of build.logs) console.error(log)
  process.exit(1)
}

// 只有技能目录存在时才复制；权限或磁盘错误必须让构建失败。
if (existsSync(join(root, "skills"))) {
  await cp(join(root, "skills"), join(dist, "skills"), { recursive: true })
}
await cp(join(root, "METAINF"), join(dist, "METAINF"))

await writeFile(
  join(dist, "package.json"),
  JSON.stringify(
    {
      name: manifest.id,
      version: manifest.version,
      type: "module",
      main: "./server/main.js",
      exports: { ".": "./server/main.js" },
    },
    null,
    2,
  ) + "\n",
)

console.log(`built ${manifest.id} ${manifest.version} -> ${dist}`)
```

有 GUI 时顺序是固定的：先 `bun run script/build.ts`，再 `bunx vite build`。反过来会丢掉 GUI 输出。构建从不重写 `METAINF`；`entry.server` 保持 `server/main`。

## 打包

`script/pack.ts`：

```ts
#!/usr/bin/env bun
import { pack } from "@vulkara/vkx/pack"

const result = await pack()

console.log(
  `packed ${result.archive} (${result.entries} entries, ${(result.tarBytes / 1024 / 1024).toFixed(1)} MiB of tar)`,
)
```

`pack()` 是来自 `@vulkara/vkx/pack` 的共享确定性打包器，仓库插件和生成的项目都用它：它对路径排序、写入零 mtime 的 ustar 头、拒绝非普通文件以及 `dist/` 中重复的 `README.md`，并遵循 `VKX_OUT` 作为输出目录。

打包规则：

- `.vkx` 是 gzip 压缩的 tar，其根目录必须包含 `METAINF`。
- 打包脚本用每个文件的 sha256 重写 `files`；`METAINF` 只在归档中列出自身。
- 根目录必须包含 `README.md`：它是插件介绍，显示在详情页上，所以要写给用户看，不要把构建命令和目录树放进去。
- 路径会排序且 mtime 归零，所以同一构建打包两次得到相同的归档和 sha256。
- 一个版本目录恰好存放一个 `.vkx`。
- 输出：`~/.distribution/plugins/<id>/<version>/<id>-<version>.vkx`，设置 `VKX_OUT` 时输出到那里。
- 安装器校验 sha256 仅用于完整性；没有签名，也没有来源检查。

## 图标

`display.icon` 是插件在 Explore 卡片上的身份标识。它是品牌标识例外（允许颜色和渐变），不同于单色功能图标的规则。

1. `viewBox="0 0 24 24"`，不要固定 `width` / `height`；容器决定尺寸。
2. 满版背景：`<rect width="24" height="24" rx="7" fill="…"/>`。不要内缩，也不要加内边距：
   `x="3" y="3" width="18" height="18" rx="5"` 渲染得比基线小，看起来像另一套规格。
3. 一个主体，两到三种色调。绝不要堆叠不相关的形状。
4. 把主体的包围盒在两个轴上居中于 `(12, 12)`，包括描边。允许圆角背景加一个白色或浅色描边符号。
5. 不要投影、发光、模糊滤镜、位图、`<image>`、外部字体、`<style>` 块或脚本。
6. 不要文字，包括把首字母作为主体，也不要 emoji。
7. 图标必须在浅色和深色 `bg-layer-02` 上都可读：绝不要纯黑或接近背景的灰色。
8. 每个 `id`（渐变、裁剪）都带插件 id 前缀，例如 `acme-notes-a`。多个插件图标共享同一页面，所以 id 必须全局唯一。
9. 把结果写成单行的一个 JSON 字符串，转义引号。

模板：

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
  <defs>
    <linearGradient id="acme-notes-body" x1="4" y1="4" x2="20" y2="20" gradientUnits="userSpaceOnUse">
      <stop stop-color="#38BDF8"/>
      <stop offset="1" stop-color="#4F46E5"/>
    </linearGradient>
  </defs>
  <rect width="24" height="24" rx="7" fill="url(#acme-notes-body)"/>
  <path d="M8 10h8M8 14h5" stroke="#fff" stroke-width="1.75" stroke-linecap="round"/>
</svg>
```

图标自检：

- [ ] `viewBox` 是 `0 0 24 24`，没有固定宽高。
- [ ] 背景是满版 `<rect width="24" height="24" rx="7">`。
- [ ] 主体的包围盒居中于 `(12, 12)`。
- [ ] 每个渐变和裁剪 id 都带插件 id 前缀。
- [ ] 没有阴影、发光、滤镜、图片、文字或脚本。
- [ ] 一个主体在 16px 下仍可辨认。
- [ ] 在浅色和深色背景上都可读。
- [ ] 字符串转义正确并放在 `display.icon` 中。

## 交付前自检

- [ ] `METAINF.id` 等于 `server/main.ts` 中的 `id`。
- [ ] `entry.server` 是 `server/main`；`entry.gui`（若存在）是 `gui/main`。
- [ ] `externals` 包含 `effect`、`@vulkara/vkx` 和 `@vulkara/schema`。
- [ ] `sdk/` 包含复制过来的 SDK 树，且 `package.json` 把每个 `@vulkara/*` 依赖指向
      `file:./sdk/npm/...`，在 `overrides` 下重复它们，并使用应用的 `effect` 版本。
- [ ] `bun install` 无需访问 npm 获取 `@vulkara/*` 即可成功，即使应用之后被升级或卸载。
- [ ] `display.name` 和 `display.description` 非空。
- [ ] `skills[].path` 指向真实文件，且技能在 `activate` 中注册。
- [ ] `bun run build` 生成 `dist/server/main.js`。
- [ ] 有 GUI 时，`dist/gui/main.cjs` 是 CommonJS 且不含 `import` / `export`。
- [ ] `bun run pack` 生成 `~/.distribution/plugins/<id>/<version>/<id>-<version>.vkx`。
- [ ] 归档的 `METAINF` 在 `files` 下列出每个文件，且 sha256 值匹配。
- [ ] 图标通过其自检。

## 常见错误

| 错误 | 原因 |
| --- | --- |
| `This is not a plugin bundle: METAINF is missing.` | 归档根目录没有 `METAINF` |
| `This plugin bundle has no <kind> entry. Expected …; tried …` | 该部分的入口文件不在 bundle 中；添加 `Expected` 下列出的文件 |
| `This plugin bundle has a display without a name and description.` | `display` 缺少 `name` 或 `description` |
| `This plugin bundle is incomplete: <path> is missing.` | `skills[].path` 目标不在 bundle 中 |
| `This bundle is damaged: <path> does not match its checksum.` | 打包后文件被改动；重新打包 |
| `This bundle is <id>, not <requested id>.` | manifest 的 `id` 与安装请求不同 |
| `This plugin needs Vulkara >= x.y.z; this app is a.b.c.` | `requires.vulkara` 高于运行中的应用版本 |
| `A plugin's GUI must have a window setup, a main setup, or both` | GUI 定义既没有 `setup` 也没有 `main` |
| `<module> is not a module the Vulkara app provides to plugin GUIs` | GUI bundle 导入了允许列表之外的模块 |
| `Plugin activation did not finish within 30s` | `activate` 等待了永远不会结束的东西 |
| `Plugin load timed out after 15s` | 模块加载或解析耗时超过 15 秒 |
| `failed to resolve @vulkara/schema@x.y.z` | `package.json` 缺少 `overrides`，导致传递的工作区需求走了 npm |

## 路径

| 路径 | 用途 |
| --- | --- |
| `$VULKARA_SDK_ROOT` | 插件 SDK；`npm/*.tgz` 是 `@vulkara/*` 包 |
| `~/.vulkara/vkx/<id>/` | 已安装插件；把目录放在这里即可加载 |
| `~/.vulkara/plugin-data/<id>/` | `ctx.paths.data`；卸载后保留 |
| `~/.vulkara/plugin-cache/<id>/` | `ctx.paths.cache`；卸载时移除 |
| `~/.vulkara/logs/plugin/<id>.log` | `ctx.paths.log`；卸载后保留 |
| `~/.distribution/plugins/<id>/<version>/` | 本地发现目录；Explore 在这里列出可安装版本 |
| `vulkara.json` → `plugins` | 显式插件包或本地目录，包括正在开发的项目 |

当热更新未生效时，确认你替换的是 `~/.vulkara/vkx/<id>/` 而不是项目的 `dist/`，然后 touch 目录触发重载。进入加载失败退避的插件可以通过 `POST /api/experimental/plugin/reload` 或页面的“Retry”操作立即重试。

## 能力限制

- 公共 API 覆盖读取现有窗口（`ctx.windows`）和页面嵌入（`ctx.embeds`）。创建独立
  窗口需要 `require("electron")`，这不是公共路径，可能在升级时失效。
- 内置组件的渲染不可替换；只能新增注册表条目、槽位内容、CSS 和主题。
- manifest 没有权限字段，安装器不显示按能力的同意提示。
- `configuration` 本身不会渲染设置页；用 `ctx.add(SettingsPage)` 添加一个。
- `ctx.inbox` 是面向用户的条目列表，不是会话消息队列；用户随时可以删除任何条目。
