# Vulkara 后端架构与迁移清单

本文整理现有 TypeScript 后端（`packages/schema`、`packages/protocol`、
`packages/core`、`packages/ai`、`packages/server`）的模块、接口、配置和数据，
并给出迁移到 `vulkars` Rust 工作区的落位与拆分方式。

## 1. 边界与总原则

- **`protocol`**：跨模块、跨进程共享的领域类型和线协议（对应 TS 的
  `packages/schema` + `packages/protocol`），只放数据定义，不依赖存储、UI、平台层。
- **`kernel`**：原后端 core 收敛后的 AI 内核。所有 AI 活动——会话回合、
  模型推理、工具调用、权限审批、上下文组装、压缩、标题生成——只能发生在
  `kernel` 内。
- **`server`**：只做 HTTP/SSE 传输适配（axum）。把请求翻译成 `kernel` 命令或
  查询，转发 `kernel` 事件流；不得持有模型客户端、工具实现或直接发起外部调用。
- **`client`**：桌面/UI 侧调用 `server` 的客户端（对应 `packages/client`），
  只依赖 `protocol`。
- 外部调用边界：模型 provider 适配只在 `kernel::provider`，工具外部动作只在
  `kernel::tool` 的执行接口；两者对外均不可见（`pub(crate)`），由 `kernel`
  公开的 `Kernel` 句柄统一触发。
- 文件访问边界：工具层（read/write/edit/glob/grep）一律通过 `vfs::Vfs` 与
  `vfs::Path` 访问文件，禁止直接使用 `std::fs` 操作宿主文件系统；宿主目录由
  `LocalFs` 挂载到虚拟路径，测试用 `MemoryFs`。`vfs` 缺少的能力交 VFS 层评审
  补齐，而不是在工具里绕过。
- 依赖方向：`protocol` ← `kernel` ← `server`；`protocol` ← `client`；
  `app` 依赖 `client`、`ui`、`protocol`。

## 2. 现有 TS 后端 → Rust 工作区映射

| TS 包 | 体量 | 职责 | Rust 归属 |
| --- | --- | --- | --- |
| `packages/schema` | ~90 文件，含 41 表 schema、61 种 session 事件 | 领域模型与配置/事件 schema | `protocol` |
| `packages/protocol` | 35 个 API 分组、177 个端点 | HTTP API 契约与客户端生成源 | `protocol`（线协议）+ `server`（路由） |
| `packages/ai` | ~30 文件，约 4k LOC | 模型抽象、流式循环、生成/媒体/语音 | `kernel::provider` + `kernel::runner` |
| `packages/core` | 约 85.5k LOC | 全部业务能力（会话、工具、插件、MCP、知识库、记忆、调度等） | `kernel`（AI 能力）+ `store`（本地持久化） |
| `packages/server` | 约 6.1k LOC，35 个 handler 文件 | Effect HttpApi 路由、鉴权、SSE 事件流 | `server` |
| `packages/client` | 约 19k LOC | 生成式客户端、事件/服务探活 | `client`（核心）+ `service`（本地服务管理） |
| 桌面主进程 storage/service | — | 设置、窗口状态、草稿、服务生命周期 | 已有 `store`、`service`、`platform` |

## 3. Rust crate 职责

| crate | 状态 | 职责 |
| --- | --- | --- |
| `protocol` | 已补齐核心契约 | 共享契约：ID、消息、事件、权限、会话、模型、配置、工作区等 |
| `vfs` | 已有（工具接入评审完成） | 虚拟文件系统：`Vfs`/`Path`/`Backend`/`LocalFs`/`MemoryFs`；工具层唯一文件访问入口 |
| `kernel` | 核心执行链可运行 | 唯一 AI 活动与外部调用内核：命令入口、事件、回合执行、provider、工具、权限、会话、存储 |
| `server` | 首批核心端点已实现 | axum HTTP 路由 + SSE 事件流；鉴权/配对/CORS；只调用 `kernel`/只读查询 |
| `client` | 核心已实现 | 与本地 `server` 的 HTTP/SSE 客户端（info/session/prompt/interrupt/permission/event），供 `app` 使用 |
| `store` | 占位 | 本地应用持久化：设置、窗口状态、草稿、路径解析 |
| `service` | 占位 | 本地后台 CLI 服务：暂存、启动、探活、子进程环境 |
| `platform` | 已有 | 桌面平台层：窗口、菜单、单实例、深链、更新 |
| `app` / `ui` | 已有 | GPUI 界面，不直接接触后端存储或模型 |

### 3.1 VFS 接口约定

工具层持有的 `vfs::Vfs` 约定（由 VFS 会话评审后确定）：

- `vfs::Path`：规范化 POSIX 风格虚拟绝对路径；`resolve` 对绝对路径忽略基准，
  虚拟路径输入统一一次 `cwd.resolve(input)`；`strip_prefix(&base)` 按组件边界
  返回相对后缀（相等返回 `Some("")`，不匹配 `None`）。
- `Vfs::write` 保持「父目录必须存在」的严格语义；`Vfs::write_with_parents` 做
  只读检查 + 自动建父目录 + 写入，供 `write` 工具使用。
- `LocalFs` 挂载真实目录并拒绝越界（含符号链接/junction/驱动器前缀段）；
  `LocalFs::root()` 与 `Vfs::host_path(&Path)` 返回宿主真实路径，`MemoryFs`
  等纯虚拟后端返回 `None`（`shell` 工具据此设置进程 cwd，且不向模型暴露
  真实路径）。
- `Vfs::try_exists` 把 `NotFound`（含无挂载覆盖）视为 `false`，其它错误原样
  返回；`exists` 保留为错误一律视为 `false` 的便捷方法。
- `FileKind` 有 `File`/`Directory`/`Symlink`：`read_dir` 不跟随条目链接（Unix
  symlink、Windows junction 均列为 `Symlink`），`stat` 仍跟随链接；工具层遍历
  对 `Directory` 入栈、对 `File` 处理、`Symlink` 跳过，不会产生链接循环。
- `Vfs::walk`/glob/grep 不放进 vfs：忽略目录、大小阈值、非 UTF-8 跳过、
  结果上限属于工具层策略，工具层基于 `Vfs::read_dir` 组合。

## 4. kernel 内部模块（单一职责）

| 模块 | 文件 | 职责 | 可见性 |
| --- | --- | --- | --- |
| 门面 | `kernel.rs` | `Kernel` 句柄：克隆安全的命令发送器 + 事件订阅入口 | `pub` 类型，内部实现 |
| 命令 | `command.rs` | `Command` 枚举：外部进入内核的唯一入口（建会话/列出/查快照/提交提示词/取消回合/答复权限） | `pub(crate)` |
| 运行时 | `runtime.rs` | 常驻 tokio 任务：持有 store、bus、permission、进行中的回合表，分派命令 | `pub(crate)` |
| 回合执行 | `runner.rs` | 单回合执行链：模型循环、工具调用、权限门禁、取消、usage 汇总、事件发布 | `pub(crate)` |
| 模型适配 | `provider.rs` | OpenAI 兼容 HTTP 流式请求（reqwest + SSE 解析）；**唯一模型外部出口** | `pub(crate)` |
| 模型契约 | `model.rs` | 内部 `ModelRequest` 与折叠后的 `ModelStreamEvent` | `pub(crate)` |
| 工具 | `tool.rs`、`tool/` | `ToolDefinition`/`ToolCatalog`、`ToolExecutor` 执行边界、本地工具执行器 `LocalToolExecutor`（`read`/`write`/`edit`/`glob`/`grep`/`shell`，文件操作只经 `vfs::Vfs`） | 类型 `pub` 但执行器 `pub(crate)` |
| 权限 | `permission.rs` | 挂起权限请求登记表、按会话答复/撤回、`oneshot` 等待 | `pub(crate)` |
| 会话 | `session.rs` | 会话信息 + 消息时间线，追加与快照 | `pub(crate)` |
| 存储 | `store.rs`、`store/` | `SessionStore` trait + `MemoryStore`；`SqliteStore`（rusqlite，`session`/`session_message` 表，已测，待 runtime 切换） | `pub(crate)` |
| 事件总线 | `bus.rs` | tokio `broadcast` 事件分发（容量 1024） | `pub(crate)` |
| 配置 | `config.rs` | `KernelConfig`（provider 列表、默认模型、系统提示词、最大步数、`workspace_root`）、`ProviderConfig`（Debug 脱敏 api_key） | `pub` |
| 错误 | `error.rs` | `KernelError`（会话/模型/provider/存储/权限/运行时错误） | `pub` |
| ID/时钟 | `ids.rs`、`clock.rs` | 本地生成 `ses_`/`msg_`/`trn_`/`per_` ID，Unix 毫秒时间戳 | `pub(crate)` |
| 测试 | `tests.rs` | 内核单元测试（假 provider、内存 store、权限审批、取消） | `cfg(test)` |

工作区挂载：`runtime::start` 按 `KernelConfig::workspace_root` 构建 `vfs::Vfs`：
配置宿主目录时用 `LocalFs` 挂载到 `/workspace`，未配置时挂载 `MemoryFs`（纯内存
沙箱，不触碰宿主文件）；工具执行器使用 `LocalToolExecutor::catalog()` 与
`LocalToolExecutor::new(Arc<Vfs>)`，相对路径基于 `/workspace`。

事件合同：`protocol::event::Event` 现有 31 个事件变体：核心 11 种
（`session.created`、`session.message.appended`、`session.turn.started`、
`session.assistant.delta`、`session.tool.started`、`session.tool.completed`、
`permission.requested`、`permission.resolved`、`session.turn.completed`、
`session.turn.failed`、`session.turn.cancelled`）加上 20 种执行链细化事件
（`session.execution.*`、`session.step.*`、`session.text.*`、
`session.reasoning.*`、`session.tool.input.*`、`session.tool.called/success/failed`、
`session.retry.scheduled`）；kernel 当前只发布 11 种核心事件，其余留给后续
runner 细化时接入。

## 5. TS core 模块清单与迁移优先级

### 5.1 核心执行链（第一批，直接决定内核可用性）

| 模块 | 体量（LOC） | 内容与职责 |
| --- | --- | --- |
| `session/` | 14.6k | 会话主体：`session.ts`、`store.ts`、`projector.ts`、`history.ts`、`message.ts`、`message-updater.ts`、`prompt.ts`、`inbox.ts`、`compaction.ts`、`context*.ts`、`diff.ts`、`revert.ts`、`transfer.ts`、`title.ts`、`stats.ts`、`usage.ts`、`move.ts`、`background.ts`、`instructions.ts` |
| `session/runner/` | ~2.2k | 回合执行：`index.ts`、`step.ts`、`llm.ts`、`model.ts`、`publish-llm-event.ts`、`to-llm-message.ts`、`retry.ts`、`max-steps.ts` |
| `session/model-request.ts` 等 | ~2.2k | 模型请求组装、transport、工具执行、权限/错误语义 |
| `tool.ts` + `tool/` | 8.2k | 工具注册、执行、权限边界、内置工具（文件、搜索、shell、MCP、todowrite 等） |
| `permission.ts` + `permission/` | 150+ | 权限规则集、已保存权限、审批流程 |
| `agent.ts`、`command.ts`、`skill.ts` | 300+ | 代理定义、斜杠命令、技能激活 |
| `provider.ts`、`model.ts`、`model-resolver.ts`、`models-dev.ts` | ~2k | provider/model 解析与注册、模型目录 |
| `packages/ai` | ~4k | `loop.ts`/`llm.ts` 模型步进循环、工具结果回填、错误重试、生成/媒体/语音 |
| `bus.ts`、`event-logger.ts` | ~880 | 进程内事件总线与持久化事件日志 |

### 5.2 基础设施与数据

| 模块 | 体量（LOC） | 职责 |
| --- | --- | --- |
| `database/` | ~6.3k | SQLite 连接、迁移（`migration.gen.ts` 183 行）、41 张表 schema、路径列规范化、慢查询日志 |
| `config.ts` + `config/` | ~4k | 配置发现/合并/监听、JSONC 解析、变量替换、插件与集成配置 |
| `kv.ts`、`state.ts`、`snapshot.ts`、`file-access.ts` 等 | ~1k | KV 存储、快照、文件写权限 |
| `project.ts`、`workspace.ts`、`worktree.ts`、`vcs.ts`、`git.ts` | ~4k | 项目/工作区/工作树、Git 状态与 diff |
| `filesystem.ts`、`filesystem/`、`ripgrep.ts`、`mcp.ts`、`wellknown.ts` | ~2.5k | 文件系统抽象、搜索、MCP 客户端池、well-known 发现 |
| `shell.ts`、`shell/`、`pty.ts`、`persistent-pty/` | ~5.5k | shell 解析/执行/扫描、PTY 与常驻 PTY 守护进程 |
| `credential.ts`、`account/`、`oauth/`、`integration.ts`、`reference.ts`、`websearch.ts` | ~3.5k | 凭据存储、账号、OAuth、集成与引用、联网搜索 |
| `instruction-discovery.ts`、`instructions/`、`skill.ts`、`reference.ts` | ~600 | 指令发现与作用域、技能发现 |
| `form.ts`、`job.ts`、`schedule.ts`、`rpc.ts` | ~1.9k | 表单、后台任务、调度、RPC |
| `knowledge.ts` + `knowledge/`、`memory/` | ~1.7k | 知识库分块与检索、跨会话记忆 |
| `plugin.ts` + `plugin/` | 13.4k | 插件宿主、工具/命令/代理/技能/提供商扩展、钩子、沙箱、更新 |
| `github-copilot/`、`codemode/`、`workerd/`、`image/`、`voice.ts` | ~5k | 特定 provider 适配、代码模式、workerd 运行时、图像、语音 |
| `instance.ts`、`location*.ts`、`app.ts`、`util/`、`v1/` | ~1.5k | 实例与位置生命周期、应用元信息、工具函数、v1 兼容层 |
| `effect/` | ~170 | Effect 运行时与 app-node 装配 |

### 5.3 模块迁移归属

- 会话/回合/provider/工具/权限/配置/事件/压缩/上下文 → `kernel`。
- 项目、工作区、工作树、VCS、文件系统、shell、PTY、MCP、知识库、记忆、
  调度、插件等能力的**实现** → 逐步落为 `kernel` 内部模块或子目录；对外只经
  `kernel` 命令与事件暴露，外部调用（进程、网络、文件修改）统一走 kernel 的
  执行边界。
- 本机路径、应用设置、窗口状态、草稿 → `store`（不放进 kernel）。

## 6. HTTP 接口

完整 177 个端点按 35 个分组列在 [api-endpoints.md](./api-endpoints.md)。

公共约定：

- 鉴权：`ServerAuth`。可选密码（Basic 用户名 `vulkara` + 密码），或配对签发的
  会话 token（HMAC-SHA256、30 天过期、随密码轮换失效）；cookie 名带端口
  `vulkara_session_<port>`。中间件 `authorization.ts` 统一校验。
- 会话定位：`sessionLocationLayer`、`formLocationLayer` 从路径/头解析 location。
- 错误：`schema-error.ts` 统一把 schema 校验错误转成响应。
- 事件流：`GET /api/event`（`event.subscribe`）走 `EventFeed`，把内核事件编码为
  `data: <JSON>\n\n` 的 SSE 帧；每个订阅者队列容量 4096，溢出断开。
- 核心会话端点：`session.create`、`session.list`、`session.get`、
  `session.prompt`、`session.interrupt`、`session.permission.reply`、
  `permission.request.list`、`session.messages`、`model.list`、`agent.list`、
  `config.get`、`server.info`、`event.subscribe`。

`server` crate 迁移顺序建议：先接上 `server.info`、`event.subscribe`、
`session.*`、`permission.*`、`model.list`、`agent.list`；其余 group 按域跟进。

### 6.1 Rust 首批核心接口约定

JSON 字段以 `protocol` 类型的 serde 序列化为准（snake_case），请求/响应体为
UTF-8 JSON；SSE 帧格式为 `data: <Event JSON>\n\n`。

| 方法与路径 | 请求体 | 响应 |
| --- | --- | --- |
| `GET /api/info` | — | `{ "name": "vulkara", "version": "<pkg version>" }` |
| `POST /api/session` | `{ "title": string? }` | `SessionInfo` |
| `GET /api/session` | — | `SessionInfo[]` |
| `GET /api/session/:session_id` | — | `SessionSnapshot` |
| `POST /api/session/:session_id/prompt` | `{ "text": string }` | `204 No Content` |
| `POST /api/session/:session_id/interrupt` | — | `204 No Content` |
| `POST /api/session/:session_id/permission/:request_id/reply` | `{ "reply": "once" \| "always" \| "reject" }` | `204 No Content` |
| `GET /api/event` | — | `text/event-stream`，每帧一个 `Event` |

错误响应统一为 `{ "error": string }`，状态码映射：
`SessionNotFound`/`PermissionNotFound` → 404，`TurnInProgress` → 409，
`ModelNotConfigured`/`ProviderNotConfigured`/`InvalidRequest` → 400，
其余 → 500。

## 7. 配置体系

### 7.1 配置文件来源与优先级

- 文档链：全局配置目录 → 项目各级目录 → 环境变量 `VULKARA_CONFIG_CONTENT`。
- 文件名：`vulkara.jsonc` / `vulkara.json`；旧目录保留 `aicraft.json(c)` 兼容读取。
- 支持目录条目（`type: "directory"`）和文档条目（`type: "document"`，含
  `writable` 标记）；`Config.update` 写回最近的可写文档。
- 配置监听 `config/watch.ts`，变更广播 `config.updated` 事件。
- 凭据（provider key 等）存凭据库/`credential` 表，不写进配置文件。

### 7.2 `Config.Info` 字段

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `$schema` | string? | JSON Schema 引用 |
| `shell` | string? | 终端与 shell 工具的默认 shell |
| `model` | Selection? | 默认模型选择（session/agent 未指定时） |
| `default_agent` | string? | 默认主代理 |
| `update` | `disable`/`notify`/`auto` | 更新策略 |
| `share` | `manual`/`auto`/`disabled` | 会话分享策略 |
| `enterprise` | `{ url? }` | 企业分享服务 |
| `username` | string? | 显示名与遥测身份 |
| `timezone` | string? | IANA 时区（调度用） |
| `permissions` | Ruleset? | 工具权限规则（有序） |
| `policies` | Policy.Info[]? | provider/工具/集成访问策略 |
| `agents` | Record<string, Agent.Info>? | 代理覆盖与自定义代理 |
| `snapshots` | bool? | 撤销/回滚快照开关 |
| `watcher` | Watcher.Info? | 文件监听配置 |
| `formatter` | Formatter.Info? | 格式化器开关与覆盖 |
| `lsp` | LSP.Info? | 语言服务器配置 |
| `media` | Media.Info? | 媒体处理配置 |
| `tool_output` | ToolOutput.Info? | 工具输出截断阈值 |
| `mcp` | MCP.Info? | MCP 服务器配置 |
| `compaction` | Compaction.Info? | 会话压缩行为 |
| `skills` | string[]? | 额外技能路径或 URL |
| `commands` | Record<string, Command.Info>? | 斜杠命令定义 |
| `instructions` | string[]? | 额外指令路径或 URL |
| `references` | Reference.Info? | 命名引用目录/Git 仓库 |
| `websearch` | Selection? | 联网搜索提供商 |
| `plugins` | Plugins? | 插件启用指令与外部包声明 |
| `worktree` | Worktree.Info? | 本地工作树目录默认值 |
| `memory` | Memory.Info? | 跨会话记忆 |
| `warming` | Warming? | 近期活跃会话预热请求（默认 false） |
| `providers` | Record<string, Provider.Info>? | provider 配置（`canonical`/`name`/`env`/`package`/`compatibility`/`models`/`settings`/`headers`/`body` 等） |
| `experimental` | Experimental.Info? | 实验特性开关 |

配置补丁 `Config.Patch` 只允许改：`shell`、`plugins`、`providers`（浅合并，
`null` 删除；`models` 整表替换，单模型 `{}` 保留原条目）、`memory`（逐字段合并，
`null` 删除）。

### 7.3 `ServerOptions` 启动配置

`app`（name/version/channel）、`hostname`、`port`、`password`、`cors`、
`simulation`、`fleet`（enabled）、`database`、`pty`、`events`（persist）、
`models`、`fetch`（可替换 HTTP 实现）、`console`（poll）、`config`
（directory/project/claude/file/content）、`windows`（gitbash）、`fs`
（filewatcher/fff）。

Rust 侧：`kernel::KernelConfig`（providers、default_model、system_prompt、
max_steps、workspace_root）与 `ProviderConfig`（id、base_url、api_key）先承接
运行所需；`server` crate 后续承载监听地址、密码、CORS 等服务端参数。

## 8. 数据后端

完整 41 张表及列见 [schema-tables.md](./schema-tables.md)。SQLite 迁移逻辑在
`packages/core/src/database/migration.ts` + `migration.gen.ts`，连接工厂有
Bun/Node/workerd 三种适配（Rust 侧用 rusqlite/SQLite 即可）。

按域归类：

- **账号与凭据**：`account`、`account_state`、`control_account`、`credential`。
- **事件日志**：`event`、`event_sequence`（按 `aggregate_id` 递增序号，durable
  事件带 `aggregateID`/`seq`/`version`）。
- **会话**：`session`、`session_message`、`session_part`、`session_inbox`、
  `session_turn_diff`。
- **上下文与指令**：`context_delivery`、`context_lineage`、`context_snapshot`、
  `instruction_blob`、`instruction_entry`、`instruction_state`、`mcp_instruction`。
- **知识库**：`knowledge_library`、`knowledge_folder`、`knowledge_source`、
  `knowledge_document`、`knowledge_document_text`、`knowledge_chunk`、
  `knowledge_discard`、`project_knowledge`。
- **记忆**：`memory`、`memory_source`、`memory_token`、`memory_trigger`、
  `memory_log`。
- **项目/工作区**：`project`、`project_directory`、`workspace`、`worktree`。
- **权限与调度**：`permission`、`schedule`、`job`。
- **其他**：`kv`、`blob`、`blob_ref`。

路径列约定（`database/path.ts`）：Windows 下绝对路径统一以正斜杠存储
（盘符 `C:/...` 或 UNC `//...` 也视为绝对路径），读出时按当前平台还原分隔符；
`directory` 列允许历史空串。

Rust 存储策略：`kernel::store::SessionStore`（`list`/`load`/`save`）当前默认由
`MemoryStore` 承接；`SqliteStore`（rusqlite 0.32 bundled）已实现同一接口并带
单测，当前建 `session` 与 `session_message`（`parts` 以 JSON 列保存）两张表，
重复 `save` 按事务覆盖、消息按 `seq` 保持顺序，`list` 按 `updated_at DESC`。
`event`/`event_sequence` 等 durable 表与旧 TS 41 表完整兼容留待后续确认后接入。

## 9. 事件体系

- 信封（`packages/schema/src/event.ts`）：`id`（`evt_` 前缀）、`type`、`created`、
  `data`、可选 `location`/`metadata`；durable 事件额外携带
  `durable: { aggregateID, seq, version }`。
- 事件分为 durable（落 `event` 表、按聚合递增）与 ephemeral（只走总线）。
- 全局事件清单由 `event-manifest.ts` 汇总：location/models-dev/credential/
  integration/provider/model/agent/session/fs/reference/permission/plugin/project/
  worktree/command/config/skill/pty/persistent-pty/shell/form/websearch/mcp/
  session-status/tui/installation/vcs/workspace 等。
- Session 事件（`session-event.ts`，61 种）：`session.created`、`session.deleted`、
  `session.renamed`、`session.moved`、`session.forked`、`session.archived`、
  `session.unarchived`、`session.trashed`、`session.restored`、
  `session.pinned`、`session.unpinned`、`session.viewed`、
  `session.agent.selected`、`session.model.selected`、`session.metadata.updated`、
  `session.permissions`、`session.prompt.updated`、`session.instructions.updated`、
  `session.skill.activated`、`session.synthetic`、`session.stats.updated`、
  `session.context` 相关、`session.message.content.updated`、
  `session.execution.started/succeeded/failed/interrupted`、
  `session.step.started/streamed/ended/failed`、`session.text.started/delta/ended`、
  `session.reasoning.started/delta/ended`、`session.tool.called`、
  `session.tool.input.started/delta/ended`、`session.tool.success`、
  `session.tool.failed`、`session.tool.progress`、`session.shell.started/ended`、
  `session.inbox.enqueued/delivered/cancelled/delivery.changed`、
  `session.compaction.started/delta/ended/failed`、
  `session.revert.staged/committed/cleared`、`session.usage.recorded/updated`、
  `session.retry.scheduled`。
- SSE 公共流只转发 `isVulkaraEvent` 白名单内的事件；`frame()` 输出
  `data: <JSON>\n\n`。
- Rust 现状：`protocol::event::Event` 已定义 11 种核心事件，`kernel::bus`
  用 tokio broadcast 分发；后续按需扩展事件枚举与 durable 存储。

## 10. 迁移阶段与子 agent 拆分

### 阶段 0（本轮，主 agent）

架构文档、`protocol` 核心契约、`kernel` 骨架模块与接口边界。

### 阶段 1（已完成并整合）

| 子 agent | 负责目录 | 任务 | 状态 |
| --- | --- | --- | --- |
| `agent-protocol` | `crates/protocol/src/**` | 补全共享契约类型：config、agent、model/provider、权限规则、工作区/项目、设置、31 个事件、错误响应、`ServerInfo` | 完成 |
| `agent-tools` | `crates/kernel/src/tool*.rs`、`tool/` | 本地工具执行器与内置工具（read/write/edit/glob/grep/shell），文件操作改经 `vfs::Vfs`，测试用 `MemoryFs` | 完成（同步 VFS 新增 API） |
| `agent-store` | `crates/kernel/src/store*.rs`、`store/` | `SqliteStore`（rusqlite）实现 `SessionStore` + 单测 | 完成（待 runtime 切换） |
| `agent-server` | `crates/server/src/**` | axum 核心 8 端点与 SSE `/api/event`、统一错误映射、9 个集成测试 | 完成 |
| `agent-client` | `crates/client/src/**` | `Client` HTTP 方法、增量 SSE 解析 `EventStream`、`ClientError`、8 个单测 | 完成 |
| 主 agent | `kernel/{runtime,config,tests}.rs`、文档 | 接入 `LocalToolExecutor` 与按配置挂载的 `Vfs`、更新文档、统一验证 | 完成 |

并发约定：

- 每个子 agent 只改自己表中的文件；跨模块通过已定义的 `pub(crate)` 接口对接，
  需要改公共接口时先停下来说明。
- 所有子 agent 完成后由主 agent 统一执行 `cargo check --workspace` 与
  `cargo test -p kernel -p server -p client -p vfs -p protocol` 并整合。

### 阶段 1.5（待办整合项）

- `runtime::start` 默认存储从 `MemoryStore` 切换到 `SqliteStore`，由
  `KernelConfig` 提供数据库路径（需先确认是否兼容旧 TS 数据库）。
- `server` 增加服务启动入口与鉴权/CORS（`ServerOptions` 语义），启动时按工作区
  目录设置 `KernelConfig::workspace_root`。
- `runner` 接入 20 种执行链细化事件；`provider` 补齐 retry、usage 与更多 provider
  适配。
- `protocol::config` 与配置文件发现/合并（`vulkara.jsonc`、`VULKARA_CONFIG_CONTENT`）
  接入 `kernel`。

### 阶段 2（后续按域跟进）

按 `api-endpoints.md` 的 group 与 core 模块分批迁移：agent/command/fs/vcs/
project/worktree/pty/shell/mcp/integration/plugin/knowledge/memory/schedule/form/
credential/provider/voice/websearch/rpc/fleet 等，每个分组补齐 kernel 能力与
server 路由，保持 `server` 零外部调用。
