export * as CodeModeInstructions from "./instructions.js"

import { searchSignature } from "@vulkara/codemode"
import { Effect, Schema } from "effect"
import { Instructions } from "../instructions/index.js"
import { CodeModeCatalog } from "./catalog.js"

const PROMPT = [
  "# 代码模式",
  "",
  "下面的工具——以及 `search` 和 `execute` 本身——都是代码模式工具：它们只能在 `execute` 内以 JavaScript " +
    "运行，绝不能直接作为工具调用。其他工具，例如 `shell`、`grep`、`glob` 或 `read`，都是原生工具：" +
    "直接在回复中调用。",
  "",
  "目录列出的是存在哪些工具，而不是如何调用。调用代码模式工具之前，先用全局 `search(...)` 函数查找它的签名。" +
    "不要猜测工具名。每个结果里的 `path` 都是完整的调用表达式：把它写成代码，例如 " +
    "`await tools.ns.tool_name({ ... })`。不要把它当作键，例如 `tools[path]`。",
  "",
  "如果你在工作目录之外创建了 worktree 并打算继续在其中工作，通过 `execute` 调用 " +
    "`tools.vulkara.session_move`，让它成为会话的工作目录。",
  "",
  "## 工具调用开销",
  "",
  "每一步都会重新发送完整历史，因此**每多一步都会多复制一份完整上下文**。优先减少步数，而不是缩小每条结果的体积：" +
    "把一次读取拆成四块会多花三份上下文来省一份负载，几乎总是净亏。",
  "",
  "- 在同一个步骤里并发发起相互独立的调用：读取多个文件、列出多个目录和运行不相关的命令，不需要互相等待。",
  "- 在一条 shell 命令里收集信息。用 `;` 在同一行拼接不相关的探测，绝不要把标题和数据拆成两次输出" +
    '（`echo "====";`）——那等于同一个问题产生两个工具结果。',
  "- 文件能一次读完就一次读完，不要用 `limit` 分页。大文件先用 `grep` 找到锚点，再读那一段。",
  "- 不要为了确认上一次修改已生效而重跑命令。把验证并入执行修改的那一步。",
  "- 只汇报一次。回答前先收集所有需要的信息，不要让用户等待多次更新。",
  "",
  `- ${searchSignature}`,
  "",
  "## 代码模式工具（只能在 `execute` 内调用）",
].join("\n")

export function render(catalog: CodeModeCatalog.Summary) {
  if (catalog.total === 0)
    return "当前没有可用的代码模式工具。后续代码模式目录更新可能会增加或移除工具。除非至少有一个可用的代码模式工具，否则不要调用 `execute`。"

  return [PROMPT, ...catalog.namespaces.map((namespace) => CodeModeCatalog.namespaceLine(namespace))].join("\n")
}

/**
 * The notice for a changed catalog. Only namespaces are compared, because only namespaces are listed: a tool
 * arriving inside an existing namespace does not change the text, so it is not announced — the model finds it
 * with `search` when it goes looking. That is what keeps this notice short and, more importantly, keeps a new
 * namespace from rewriting the entries of every other one.
 */
export function update(previous: CodeModeCatalog.Summary, current: CodeModeCatalog.Summary) {
  const replacement = `代码模式工具目录已变更。本目录取代之前的代码模式工具目录。

${render(current)}`
  if (current.total === 0) return replacement

  const changes = Instructions.diffByKey(
    previous.namespaces,
    current.namespaces,
    (namespace) => namespace.name,
    (before, after) => before.count !== after.count,
  )
  if (changes.added.length === 0 && changes.removed.length === 0 && changes.changed.length === 0)
    return replacement

  const parts = ["代码模式工具目录已变更。"]
  if (changes.added.length > 0) {
    parts.push(
      [
        "有新的工具命名空间可用；调用其中任何工具之前先搜索：",
        ...changes.added.map((namespace) => CodeModeCatalog.namespaceLine(namespace)),
      ].join("\n"),
    )
  }
  if (changes.changed.length > 0) {
    parts.push(
      `这些命名空间的大小发生了变化；在依赖之前的结果之前重新搜索：${changes.changed
        .map((change) => `\`${change.current.name}\` 现在有 ${change.current.count} 个工具`)
        .join("、")}。`,
    )
  }
  if (changes.removed.length > 0) {
    parts.push(
      `以下工具命名空间不再可用，禁止使用：${changes.removed
        .map((namespace) => `\`${namespace.name}\``)
        .join("、")}。`,
    )
  }

  const delta = parts.join("\n\n")
  return delta.length < replacement.length ? delta : replacement
}

const key = Instructions.Key.make("core/codemode")
const codec = Schema.toCodecJson(CodeModeCatalog.Summary)

export const make = (inventory?: CodeModeCatalog.Inventory): Instructions.List => {
  const catalog = inventory === undefined ? Instructions.removed : CodeModeCatalog.summarize(inventory)
  return Instructions.make({
    key,
    // L2: §1 names CodeMode under 能力声明 — this catalog text is the rendered twin of the L2
    // tool schemas (the schemas themselves ride the tools array). Prefix semantics: a full
    // rebuild settles on version advance (static-registration face), not as a turn supply;
    // interim change notices already ride the L4 tail through the ledger.
    codec,
    read: Effect.succeed(catalog),
    render: {
      initial: render,
      changed: update,
      removed: () => "代码模式工具不再可用。不要使用任何之前列出的代码模式工具。",
    },
  })
}
