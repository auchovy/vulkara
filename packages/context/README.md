# context

会话上下文装配内核：八层模型、前缀快照、L4 账本、双时钟（epoch / prefixVersion）、供给者注册与预算、hook 尾部校验。

设计与施工标准已转正到 [`docs/standard/context`](../../docs/standard/context/)：以那里的 [DESIGN.md](../../docs/standard/context/DESIGN.md) 与 [PLAN.md](../../docs/standard/context/PLAN.md) 为准，本包只含实现与测试。

## 当前状态：治理在跑，装配未接线

本包被分成两半，接的不是同一件事：

| 部分 | 状态 |
|---|---|
| `Suppliers`、`Budget`、`Gates`、`rank`、`LAYERS`、`lineage` | **在用**。core 靠它注册 turn 供给者（L4/L5/L6/L8），按字节预算截断，并拒绝声明冻结层的供给者。 |
| `makeAPI` 的 `start` / `assemble` / `absorb` | **未实现**。三个方法都以 `not_implemented` 缺陷退出，仓库里没有调用方。 |
| `ContextAPI`、`SnapshotStore`、`SourceReaders`、`RequestPlan` | 只有类型，没有实现。 |

所以：**请求不是在这里装配的**。

真实装配在 `packages/core/src/session/model-request.ts`——冻结前缀、L4 通知、预算裁剪、插件 hook 全在那里决策；`packages/ai/src/protocols/*` 再把结果拼成 provider 的 `role` / JSON。`api.ts` 里的那些类型是「切分应该落在哪」的记录，不是现状。

把装配搬进来是 P1/P2 的迁移工作（`PLAN.md`），不属于日常改动。改上下文相关代码前先确认自己改的是哪一半。
