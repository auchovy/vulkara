<p align="center">
  <img src="docs/images/vulkara.png" alt="Vulkara" width="320">
</p>

<p align="center">一个开源的 AI agent 桌面客户端。把模型、工具和项目放进同一个工作区，让你不用离开当前流程就能和 AI agent 一起干活。</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License"></a>
  <a href="https://bun.sh"><img src="https://img.shields.io/badge/bun-%E2%89%A51.4.4-f9f1e1?logo=bun&logoColor=black" alt="Bun"></a>
  <a href="https://www.typescriptlang.org"><img src="https://img.shields.io/badge/TypeScript-3178c6?logo=typescript&logoColor=white" alt="TypeScript"></a>
  <a href="packages/desktop"><img src="https://img.shields.io/badge/Electron-desktop-47848f?logo=electron&logoColor=white" alt="Electron"></a>
</p>

<p align="center">
  <a href="#快速开始">快速开始</a> ·
  <a href="#开发">开发</a> ·
  <a href="CONTRIBUTING.md">贡献指南</a> ·
  <a href="LICENSE">MIT License</a>
</p>

## 界面一览

### 1. 工作区首页

<p align="center">
  <img src="docs/images/home.png" alt="Vulkara 首页" width="720">
</p>

在任意项目里开始一段对话，或直接描述你想构建的东西。输入框支持 `/` 查看命令、`@` 添加上下文，并可在顶部切换本地/远程环境、项目、分支和模型。

### 2. 对话中的交互式函数图

<p align="center">
  <img src="docs/images/plot.png" alt="2D 与 3D 交互式绘图" width="720">
</p>

回复里可以直接渲染 `plot2d` 和 `plot3d` 函数图：曲线与曲面可缩放、拖动，参数以滑块形式实时调整，适合演示梯度下降这类带参数的数学过程。

**更多图形**

<p align="center">
  <img src="docs/images/meramid.png" alt="meramid" width="720">
</p>

### 3. 上一轮变更对比

<p align="center">
  <img src="docs/images/diff.png" alt="变更对比视图" width="720">
</p>

按轮查看代码改动，逐文件、逐行审阅 diff。配合左侧的文件树与增删统计，改动一目了然。

## 快速开始

需要 Bun 1.4.4 或更高版本。

* 安装依赖：`bun install`
* 启动桌面客户端：`bun run dev:desktop`
* 构建桌面应用：`bun run --cwd packages/desktop build`

## 开发

工程约定详见 [AGENTS.md](AGENTS.md)。要点：

* 分支名不超过三个连字符单词，例如 `session-recovery`。
* 提交信息采用约定式格式，例如 `feat(app): land a reopened timeline`。
* 在目标包目录内运行 `bun typecheck` 做类型检查。
* 仅检查改动文件：`bun run lint:changed`。
* 测试命令在包目录下运行，不要在仓库根目录运行。
* 客户端 UI 遵循 [docs/design-language.md](docs/design-language.md) 的设计语言。

## 文档

* 插件开发手册：`services/www/public/vkx/index.html`
* 插件清单：`plugins/*/METAINF`
* 贡献指南：[CONTRIBUTING.md](CONTRIBUTING.md)

## 许可证

MIT，详见 [LICENSE](LICENSE)。
