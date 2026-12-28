# packages 模块总览

本目录按模块拆分 Vulkara 的客户端、服务端、协议、内核与基础设施能力。

| 模块 | 包名 | 能力 | 用处 |
| --- | --- | --- | --- |
| [ai](./ai) | `@vulkara/ai` | 文本、图像、决策等多模态 Schema-first API，统一接入各家 Provider，支持流式生成、工具调用与媒体资源处理 | 调用大模型与生成媒体，作为 Agent 和应用的模型接入层 |
| [app](./app) | `@vulkara/app` | SolidJS 客户端主体：应用壳与路由、会话时间线、Composer、Home、Inbox、Explore、Knowledge、设置页、内置插件宿主及平台适配 | 桌面端与 Web 端的界面运行层 |
| [bge](./bge) | `@vulkara/bge` | BGE Embedding 协议常量、llama.cpp `llama-server` 的 `/v1/embeddings` 客户端，以及统一的 Embedder 连接与解析顺序 | 为记忆和知识库提供向量化能力 |
| [cli](./cli) | `@vulkara/cli` | Vulkara 命令行入口：server 进程管理、配对、运行、升级/卸载、ACP、模型与插件等相关命令 | 本地服务运维、命令行使用及桌面端内嵌 CLI |
| [client](./client) | `@vulkara/client` | 由 Server 的 `HttpApi` 生成的客户端，包含零 Effect 的 Promise `fetch` 版与 Effect 网络版，覆盖类型、错误与流式响应 | 外部程序与前端类型安全地调用服务端 API |
| [codemode](./codemode) | `@vulkara/codemode` | 受限的类 JavaScript 解释器与运行时，只允许通过宿主提供的 Schema 工具与外界交互，可限制执行时间、调用次数与输出大小 | 让模型用代码组合调用工具（Code Mode） |
| [context](./context) | `@vulkara/context` | 上下文装配内核：请求前缀冻结、Prompt Cache 断点规划、Token/字节预算估算、压缩、记忆注入、工具输出裁剪与统一上下文报告 | 在不破坏缓存的前提下组装模型请求并控制上下文成本 |
| [desktop](./desktop) | `@vulkara/desktop` | Electron 桌面客户端的主进程、预加载、窗口、原生集成、深链、IPC RPC、插件主进程宿主、自动更新与平台桥接 | 打包桌面应用并提供桌面系统能力 |
| [gui-plugins](./gui-plugins) | `@vulkara/gui-plugins` | 基于 `@vulkara/vkx/gui` 的内置 GUI 插件集合，覆盖终端、文件、浏览器、SSH、WSL、更新器、绘图、引用、记忆等 | 组成桌面端和 Web 端除核心壳层以外的功能 |
| [httpapi-codegen](./httpapi-codegen) | `@vulkara/httpapi-codegen` | 从 Effect `HttpApi` 与 Schema 契约编译领域化 Promise/Effect 客户端的构建时代码生成器 | 生成并校验 `packages/client` 的客户端源码 |
| [kernel](./kernel) | `@vulkara/kernel` | 核心运行时服务：会话、Agent、Provider/模型、工具、PTY、工作区与 Worktree、插件、指令、权限、数据库、OAuth、记忆、知识库、调度等 | 承载 Vulkara 服务端与内嵌宿主的业务内核 |
| [memory](./memory) | `@vulkara/memory` | 会话记忆的纯规则与类型：记忆条目、提取/评估、查询、注入、引用与 Token 预算 | 为长期记忆的存储与召回提供规则，真实存储由 Kernel 注入 |
| [patchmark](./patchmark) | `@vulkara/patchmark` | 增量 Markdown 流式解析与修复：块/行内节点、流式补全、HTML 渲染与实体处理 | 渲染模型边生成边输出的 Markdown 内容 |
| [plugin-browser](./plugin-browser) | `@vulkara/plugin-browser` | 桌面浏览器 Code Mode 插件：标签页、快照、点击/输入、上传、控制台与网络诊断、性能/内存/Heap 分析、Lighthouse 审计 | 让会话操作桌面浏览器并做前端调试 |
| [protocol](./protocol) | `@vulkara/protocol` | HTTP API 契约与传输定义：端点构造、分组、中间件、错误映射及 Effect Client 组合 | 供 Server 与 Client 共享接口形状和调用协议 |
| [schema](./schema) | `@vulkara/schema` | 全领域 Effect Schema 数据模型与标识符：Session、Message、Tool、Agent、Provider、Config、Workspace、Event 等 | 跨包共享类型、运行时校验与序列化结构 |
| [script](./script) | `@vulkara/script` | 仓库发布与构建脚本：npm 包打包、导出与类型声明改写、发布说明 Highlights 提取 | 支撑 CI、打包与发布流程 |
| [sdk](./sdk) | `@vulkara/sdk` | 进程内 Vulkara 宿主 SDK：在内存中执行 Server 路由（不监听端口），提供 Promise/Effect API、插件装载与按会话实例隔离 | 将 Vulkara 嵌入其他应用或测试环境 |
| [server](./server) | `@vulkara/server` | HTTP 服务端实现：路由注册、认证与配对、CORS、请求追踪、业务 handlers、SSE 事件流、PTY WebSocket、Fleet 与诊断，以及 workerd 适配 | 对外提供 API、事件流与实时终端服务 |
| [session-ui](./session-ui) | `@vulkara/session-ui` | 会话界面组件库：时间线投影/详情/行、回答与流式 Markdown、工具状态/错误/输出、Diff 与文件卡片、来源/引用、上下文面板等 | 渲染桌面端与 Web 端的会话和工具交互界面 |
| [theme](./theme) | `@vulkara/theme` | 主题基础：主题 ID、颜色工具、CSS 变量与主题 Token、全局样式入口 | 统一客户端配色、字体与明暗主题 |
| [ui](./ui) | `@vulkara/ui` | 共享设计系统：按钮、输入、表单、菜单、弹窗、Tabs、Toast、Tooltip、图标、进度/加载、动画与主题上下文等 Solid 组件及 Token | 所有客户端界面的基础组件层 |
| [util](./util) | `@vulkara/util` | 通用基础能力：文件/路径/Glob、编码/Hash、进程、重试/超时、文件锁、Observability/OpenTelemetry、npm 配置、QR、活动日历、Mention 解析等 | 供各包复用的跨领域工具集 |
| [vkx](./vkx) | `@vulkara/vkx` | 插件开发套件与运行时：Promise/Effect 插件 API、RPC 契约、GUI 插件 SDK（窗口、主进程、宿主桥接）、运行时模块解析与加载 | 开发第三方或内置 Vulkara 插件 |
| [webright](./webright) | `@vulkara/webright` | 基于 Playwright 的浏览器自动化工具：标签页、导航、快照/查找、点击/输入、截图、控制台/网络、Trace/CPU/Heap 与 Lighthouse | 提供 Web 自动化操作与性能诊断工具 |
