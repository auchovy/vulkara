# 为 Vulkara 做贡献

最有可能被接受的改动：

- 缺陷修复
- 新增 LSP 和格式化工具
- 改进 LLM 性能
- 针对特定环境的修复
- 补齐缺失的标准行为
- 文档改进

UI 和核心产品功能在实现前需要经过设计评审。如果不确定某项改动是否合适，请询问维护者，或选择一个带有 [`help wanted`](https://github.com/anomalyco/opencode/issues?q=is%3Aissue%20state%3Aopen%20label%3Ahelp-wanted)、[`good first issue`](https://github.com/anomalyco/opencode/issues?q=is%3Aissue%20state%3Aopen%20label%3A%22good%20first%20issue%22)、[`bug`](https://github.com/anomalyco/opencode/issues?q=is%3Aissue%20state%3Aopen%20label%3Abug)、[`perf`](https://github.com/anomalyco/opencode/issues?q=is%3Aopen%20is%3Aissue%20label%3A%22perf%22) 标签的 issue。

想认领某个 issue？留下一条评论，维护者可能会把它分配给你，除非该 issue 已有人在做。

> [!NOTE]
> 忽视这些准则的 PR 很可能会被关闭。

## 添加 Provider

新的 provider 通常不应需要修改 Vulkara。请先把 provider 添加到 [models.dev](https://github.com/anomalyco/models.dev)。

## 开发

Vulkara 需要 Bun 1.3 或更高版本。在仓库根目录运行：

```bash
bun install
bun dev [directory]
```

`bun dev` 运行 V2 CLI。传入目录可打开其他项目，传入 `.` 可打开当前仓库。

Web 开发时，请分别在不同终端启动后端和应用。其他界面有对应的根目录脚本：

```bash
bun dev serve --port 4096
bun run dev:web
bun run dev:desktop
bun run dev:www
```

### 包

- `packages/schema`：共享的传输与存储契约
- `packages/kernel`：领域行为与持久化
- `packages/protocol`：公共 API 定义
- `packages/server`：HTTP 服务器与运行时组合
- `packages/client`：生成的 TypeScript 客户端
- `packages/cli`：命令行入口与服务生命周期
- `packages/app`：共享的 Web 界面
- `packages/desktop`：Electron 桌面应用
- `packages/vkx`：插件 API

### 验证

在受影响的包目录下运行类型检查和测试（如有定义），不要在仓库根目录运行：

```bash
cd packages/kernel
bun run test
bun typecheck
```

遵循附近 `AGENTS.md` 文件中的包级说明。修改公共 Protocol 或 Server 的 `HttpApi` 后，请在 `packages/client` 下运行 `bun run generate`；永远不要直接编辑生成的客户端文件。

遵循仓库的[风格指南](./AGENTS.md)。

## Pull Request

### 必要时关联 Issue

缺陷修复、杂项和测试必须引用一个已有的 issue。文档、重构和功能 PR 可免于自动关联 issue 检查。需要关联时，在 PR 描述中使用 `Fixes #123` 或 `Closes #123`。

实现新功能前，请先发起 feature request，描述问题、为什么它属于 Vulkara，以及你的实现方案（如果有）。等待设计批准后再提交实现 PR。

以 `dev` 为基础分支，并完整填写提供的 pull request 模板。

### 保持聚焦

- 让 PR 保持小而聚焦。
- 解释问题本身，以及为什么这项改动能修复它。
- 先确认功能是否已经存在。
- UI 改动请附前后对比截图或视频。
- 逻辑改动请说明你测试了什么，以及审阅者如何验证。

### 保持简洁

冗长的、AI 生成的 PR 描述和 issue 可能被忽略。请用自己的话写简短说明。如果一项改动无法简短解释，可能 PR 太大了。

### 使用约定式标题

使用 `type(scope): summary`。支持的类型有 `feat`、`fix`、`docs`、`chore`、`refactor` 和 `test`。scope 可选。

示例：

- `docs: update contributing guide`
- `fix(cli): restore scroll position`
- `feat(app): add workspace search`

## Issue

缺陷报告和功能请求必须使用对应的 issue 模板。不允许创建空白 issue；支持与使用问题请到 [Discord 社区](https://discord.gg/vulkara) 提问。

自动检查会标记缺失模板、占位文本、AI 生成的长篇大论以及缺少实际内容的 issue。被标记的 issue 你有两小时时间修正，之后会自动关闭。如果 issue 被错误标记，请联系维护者。
