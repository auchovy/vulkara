# context

会话上下文内核。它负责**请求前缀冻结与快照推进**、**prompt cache 断点计划**、**变化怎么在不破坏缓存的前提下告诉模型**、**注入与压缩的预算/门禁/估算**，以及**记忆注入与工具输出裁剪**。

本包只依赖 `effect`，不依赖任何 `@vulkara/*` 包；真实读取（数据库、文件、插件）与 provider 适配由 `packages/kernel` 注入。依赖方向固定为 `core/ai/memory/protocol -> context`。

## 为什么这样分

Anthropic 与 OpenAI 的 prompt cache 都按**最长公共前缀**命中：工具声明、系统提示、指令基线必须逐字节稳定，前缀里任何一个字节变化都会让后面的缓存全部失效。因此上下文的核心规则只有两条：

1. **冻结前缀**：`context_snapshot` 保存最近一次构建的易变系统段、工具声明和指令基线，只在明确失效（compaction、手动 advance、agent/model 切换、应用提示词升级）时重建。
2. **尾部通知**：指令值的运行时变化不重写前缀，而是渲染成 `<system-reminder>` 追加到对话尾部，发送一次记一次（`InstructionState` 的 `notified_values` / `notice_seq`）。

`packages/kernel` 负责 SQL 持久化、指令内容寻址与 provider 协议；本包负责纯规则与类型，以及给协议和面板共用的统计报告。

## 模块边界

| 模块 | 职责 |
|---|---|
| `assemble.ts` | 冻结段审计来源键、易变段缓存顺序、会话指令块、通知渲染、前缀指纹条目映射与历史重放折叠。 |
| `snapshot.ts` | 冻结快照的失效判断、版本推进与 `settledKeys`。 |
| `cache.ts` | prompt cache 断点计划：4 个断点预算、自动放置、协议能力与模型族路由。 |
| `request.ts` | 输出预算、冻结系统段组装、运行时通知追尾与来源元数据读取。 |
| `estimate.ts` | token 与请求大小估算（字符/媒体/消息/请求）。 |
| `compaction.ts` | 压缩窗口预算、转录缩短级别、保留尾部与缓存寿命规则。 |
| `transcript.ts` | 工具输出截断与内容序列化。 |
| `memory.ts` | 记忆注入块、结算、替换与历史行折叠。 |
| `notices.ts` | 运行时指令通知的变更键、序号与去重。 |
| `media.ts` | 请求媒体的替换、不支持部件与绑定图片处理。 |
| `report.ts` | 统一统计产物 `ContextReport`：Step 上报记录、内容寻址归约、动态来源折叠、上下文面板与协议共用的完整报告形状。 |
| `budget.ts` | 唯一尺寸口径（UTF-8 字节）与按整条丢弃的预算截断。 |
| `gates.ts` | hook 尾部门禁：冻结段之外的改动才合法；改写冻结前缀直接抛 `ContextViolation`。 |
| `types.ts` | 消息、内容、工具与模型窗口的结构化窄类型。 |
| `entry.ts` / `errors.ts` | 装配条目与违规错误。 |

字节是装配口径（UTF-8），字符数只作辅助；token 由 provider usage / context window 单独统计，三者不混用。
