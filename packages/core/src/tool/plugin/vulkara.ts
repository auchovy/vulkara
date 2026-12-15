export * as VulkaraTools from "./vulkara.js"

import { ToolFailure } from "@vulkara/ai/effect"
import type { Context } from "@vulkara/vkx/effect/plugin"
import { Model } from "@vulkara/schema/model"
import { AbsolutePath } from "@vulkara/schema/schema"
import { Session } from "@vulkara/schema/session"
import { Effect, Schema } from "effect"
import { toolFailure } from "../runtime.js"
import { FileAccess } from "../../file-access.js"
import { Git } from "../../git.js"
import { McpInstructions } from "../../mcp/instructions.js"
import { Permission } from "../../permission.js"
import { Worktree } from "../../worktree.js"

export const RenameInput = Schema.Struct({
  sessionID: Schema.optionalKey(Session.ID).annotate({ description: "省略则重命名当前会话。" }),
  title: Schema.String.check(Schema.isMinLength(1)).annotate({ description: "新的会话标题。" }),
})

const RenameOutput = Schema.Struct({ sessionID: Session.ID, title: Schema.String })

export const MoveInput = Schema.Struct({
  sessionID: Schema.optionalKey(Session.ID).annotate({ description: "省略则移动当前会话。" }),
  directory: AbsolutePath.check(Schema.isMinLength(1)).annotate({
    description: "目标目录，相对于目标会话所在目录或使用绝对路径。支持 ~。",
  }),
})

const MoveOutput = Schema.Struct({ sessionID: Session.ID, directory: AbsolutePath })

export const WorktreeCreateInput = Schema.Struct({
  name: Schema.Trim.check(Schema.isNonEmpty()).annotate({ description: "worktree 名称。" }),
})

export const WorktreeRemoveInput = Schema.Struct({
  directory: AbsolutePath.check(Schema.isMinLength(1)).annotate({
    description: "要移除的 worktree 的绝对路径。",
  }),
  force: Schema.optionalKey(Schema.Boolean).annotate({
    description: "丢弃已修改和未跟踪的文件。仅在用户确认强制移除时设置。",
  }),
})

const WorktreeRemoveOutput = Schema.Struct({ directory: AbsolutePath, removed: Schema.Boolean })

export const ModelsInput = Schema.Struct({
  query: Schema.optionalKey(Schema.String).annotate({
    description: "在模型名称和 ID 中搜索的文本。",
  }),
  provider: Schema.optionalKey(Schema.String).annotate({
    description: "用于过滤的 provider ID 或名称。请先尝试你自己的 provider。",
  }),
  type: Schema.optionalKey(Schema.Literals(["chat", "image"])).annotate({
    description: [
      '要列出的模型类型。默认为 "chat"。',
      '"chat"：语言模型（LLM）。驱动会话、agent 和子 agent，并能调用工具。',
      '"image"：根据提示生成或编辑图片。不能聊天或调用工具。',
    ].join("\n"),
  }),
  all: Schema.optionalKey(Schema.Boolean).annotate({
    description: "包含每个模型系列的较旧版本。默认只列出最新版本。",
  }),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))).annotate({
    description: "最多返回的模型数。默认为 20。",
  }),
  offset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))).annotate({
    description: "要跳过的模型数量，用于分页浏览结果。",
  }),
})

const ModelEntry = Schema.Struct({
  id: Schema.String.annotate({ description: "providerID/modelID" }),
  name: Schema.String,
  released: Model.Info.fields.time.fields.released.annotate({
    description: "发布日期，Unix 毫秒时间戳；未知时为 0。",
  }),
  variants: Schema.Array(Model.VariantID),
  cost: Model.Info.fields.cost.annotate({ description: "价格，单位为美元/百万 token。" }),
  status: Model.Info.fields.status,
})

const ModelsOutput = Schema.Struct({
  providers: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      models: Schema.Array(ModelEntry).annotate({ description: "最新在前。" }),
    }),
  ).annotate({ description: "按 provider 分组的匹配模型。你自己的 provider 排在最前。" }),
  total: Schema.Int.annotate({ description: "所有分页中匹配模型的总数。" }),
  next: Schema.NullOr(Schema.Int).annotate({ description: "下一页的偏移量；最后一页时为 null。" }),
})

export const McpInstructionsInput = Schema.Struct({
  server: Schema.String.annotate({
    description: "MCP 服务器名称，必须与指令中 MCP 服务器部分的名称完全一致。",
  }),
})

const McpInstructionsOutput = Schema.Struct({
  server: Schema.String,
  loaded: Schema.Boolean.annotate({
    description:
      "当此服务器的指令已在本会话中加载过时为 false；文本不会重复返回。",
  }),
  instructions: Schema.optionalKey(Schema.String).annotate({
    description: "服务器的指令，仅在本次调用加载了它们时存在。",
  }),
})

export const Plugin = {
  id: "vulkara.tools",
  effect: Effect.fn("VulkaraTools.Plugin")(function* (ctx: Context) {
    const access = yield* FileAccess.Service
    const permission = yield* Permission.Service
    const mcpInstructions = yield* McpInstructions.Service
    // The session-move guidance rides the Code Mode instructions block (codemode/instructions.ts): `execute`
    // is the only way to call this tool, so the note lives with the instructions that introduce it.
    yield* ctx.tool
      .transform((draft) => {
        draft.namespace({
          name: "vulkara",
          description:
            "用于管理 Vulkara 自身的工具，例如操作会话和 worktree、搜索可用模型以及读取 MCP 资源。",
        })
        draft.add({
          name: "session_rename",
          icon: "tool-session_rename",
          description:
            "重命名会话，或省略 sessionID 重命名当前会话。使用简短、具体、能概括所进行工作的标题。",
          input: RenameInput,
          output: RenameOutput,
          options: { namespace: "vulkara", codemode: true },
          execute: (input, context) => {
            const sessionID = input.sessionID ?? context.sessionID
            const title = input.title.trim()
            if (!title) return Effect.fail(new ToolFailure({ message: "会话标题不能为空" }))
            return ctx.session.update({ sessionID, title }).pipe(
              Effect.as({
                output: { sessionID, title },
                content: `已将会话 ${sessionID} 重命名为 ${title}。`,
              }),
              Effect.mapError((error) => new ToolFailure({ message: `无法重命名会话 ${sessionID}`, error })),
            )
          },
        })
        draft.add({
          name: "session_move",
          icon: "tool-session_move",
          description:
            "把会话移动到另一个目录，或省略 sessionID 移动当前会话。当前会话会在下一个安全边界移动；不要在同一次 execute 调用中运行依赖目标目录的工具。",
          input: MoveInput,
          output: MoveOutput,
          options: { namespace: "vulkara", codemode: true, pinned: true },
          execute: (input, context) =>
            Effect.gen(function* () {
              const sessionID = input.sessionID ?? context.sessionID
              yield* ctx.session.move({
                sessionID,
                directory: input.directory,
                delivery: "steer",
              })
              return {
                output: { sessionID, directory: input.directory },
                content: `已将会话 ${sessionID} 移动到 ${input.directory}。`,
              }
            }).pipe(
              Effect.mapError(
                (error) => new ToolFailure({ message: `无法将会话移动到 ${input.directory}`, error }),
              ),
            ),
        })
        draft.add({
          name: "worktree_create",
          icon: "tool-worktree_create",
          description: "创建具名 worktree。返回其目录。",
          input: WorktreeCreateInput,
          output: Worktree.Info,
          options: { namespace: "vulkara", codemode: true, pinned: true },
          execute: (input) =>
            ctx.worktree.create({ projectID: ctx.location.project.id, name: input.name }).pipe(
              Effect.map((output) => ({ output, content: `已在 ${output.directory} 创建 worktree。` })),
              Effect.mapError(
                (error) => new ToolFailure({ message: `无法创建 worktree ${input.name}`, error }),
              ),
            ),
        })
        draft.add({
          name: "worktree_list",
          icon: "tool-worktree_list",
          description: "列出一个仓库的 worktree。",
          input: Schema.Struct({}),
          output: Schema.Struct({ worktrees: Worktree.List }),
          options: { namespace: "vulkara", codemode: true, pinned: true },
          execute: () =>
            ctx.worktree.list({ projectID: ctx.location.project.id }).pipe(
              Effect.map((worktrees) => ({ output: { worktrees } })),
              Effect.mapError((error) => new ToolFailure({ message: "无法列出 worktree", error })),
            ),
        })
        draft.add({
          name: "worktree_remove",
          icon: "tool-worktree_remove",
          description:
            "移除 worktree。仓库位置用于选择配置；directory 指定要移除的 worktree。",
          input: WorktreeRemoveInput,
          output: WorktreeRemoveOutput,
          options: { namespace: "vulkara", codemode: true, pinned: true, permission: "edit" },
          execute: (input, context) =>
            Effect.gen(function* () {
              // Removing a worktree deletes files, so it requires the same approval as editing them.
              const target = yield* access.resolve({ path: input.directory, kind: "directory" })
              yield* permission.assert({
                action: "edit",
                resources: [target.resource],
                save: ["*"],
                ...Permission.invocation(context),
              })
              yield* ctx.worktree
                .remove({
                  projectID: ctx.location.project.id,
                  directory: target.absolute,
                  force: input.force ?? false,
                })
                .pipe(Effect.mapError((error) => new ToolFailure({ message: removeFailure(target.absolute, error) })))
              return {
                output: { directory: target.absolute, removed: true },
                content: `已移除 worktree ${target.absolute}。`,
              }
            }).pipe(
              Effect.mapError(toolFailure(`无法移除 worktree ${input.directory}`)),
            ),
        })
        draft.add({
          name: "models",
          icon: "tool-models",
          description:
            "搜索可用的模型。用于把用户提到的模型名转换成接受模型参数的工具所需的准确引用。请先检查你自己的 provider。",
          input: ModelsInput,
          output: ModelsOutput,
          options: { namespace: "vulkara", codemode: true },
          execute: (input, context) =>
            Effect.gen(function* () {
              const offset = input.offset ?? 0
              const limit = input.limit ?? 20
              const own = (yield* ctx.session.get({ sessionID: context.sessionID })).model?.providerID
              const terms = input.query?.toLowerCase().split(/\s+/).filter(Boolean) ?? []
              const names = new Map((yield* ctx.provider.list()).data.map((provider) => [provider.id, provider.name]))
              const provider = input.provider?.toLowerCase()
              const matching = (yield* ctx.model.list({ types: [input.type ?? "chat"] })).data
                .filter(
                  (model) =>
                    provider === undefined ||
                    model.providerID.toLowerCase() === provider ||
                    names.get(model.providerID)?.toLowerCase() === provider,
                )
                .filter((model) => {
                  const text = `${model.providerID}/${model.id} ${model.name}`.toLowerCase()
                  return terms.every((term) => text.includes(term))
                })
                .toSorted(
                  (left, right) =>
                    Number(right.providerID === own) - Number(left.providerID === own) ||
                    left.providerID.localeCompare(right.providerID) ||
                    right.time.released - left.time.released,
                )
                .filter((model, index, sorted) => {
                  if (input.all || model.family === undefined) return true
                  return (
                    sorted.findIndex(
                      (other) => other.providerID === model.providerID && other.family === model.family,
                    ) === index
                  )
                })
              const page = matching.slice(offset, offset + limit)
              const providers = Array.from(new Set(page.map((model) => model.providerID))).map((id) => ({
                id,
                name: names.get(id) ?? id,
                models: page
                  .filter((model) => model.providerID === id)
                  .map((model) => ({
                    id: `${model.providerID}/${model.id}`,
                    name: model.name,
                    released: model.time.released,
                    variants: model.variants.map((variant) => variant.id),
                    cost: model.cost,
                    status: model.status,
                  })),
              }))
              return {
                output: {
                  providers,
                  total: matching.length,
                  next: offset + limit < matching.length ? offset + limit : null,
                },
              }
            }).pipe(Effect.mapError((error) => new ToolFailure({ message: "无法列出模型", error }))),
        })
        draft.add({
          name: "mcp_instructions",
          icon: "tool-mcp_instructions",
          description:
            "按名称加载 MCP 服务器的指令。文本只返回一次：再次请求已加载的服务器不会返回新内容，之后其指令发生变化时会以通知形式送达。",
          input: McpInstructionsInput,
          output: McpInstructionsOutput,
          options: { namespace: "vulkara", codemode: true },
          execute: (input, context) =>
            Effect.gen(function* () {
              const item = yield* mcpInstructions.server({ sessionID: context.sessionID, name: input.server })
              if (!item)
                return yield* Effect.fail(
                  new ToolFailure({
                    message: `未知的 MCP 服务器：${input.server}。`,
                  }),
                )
              if (!item.loaded)
                return {
                  output: { server: item.server, loaded: false },
                  content: `MCP 服务器 "${item.server}" 的指令已在本会话中加载，因此不再重复。`,
                }
              return {
                output: { server: item.server, loaded: true, instructions: item.instructions },
                content: [`<mcp_instructions server="${item.server}">`, item.instructions, "</mcp_instructions>"].join(
                  "\n",
                ),
              }
            }),
        })
      })
      .pipe(Effect.orDie)
  }),
}

// Worktree errors carry no model-facing message, and Git's own text suggests forcing removal.
function removeFailure(directory: string, error: unknown) {
  if (error instanceof Worktree.DirectoryUnavailableError)
    return `无法移除 worktree ${directory}：目录不存在或不是目录。`
  if (error instanceof Worktree.InvalidDirectoryError)
    return `无法移除 ${directory}：它不是本项目的 worktree。使用 worktree_list 查看本项目的 worktree。`
  if (error instanceof Worktree.StrategyUnavailableError)
    return `无法移除 worktree ${directory}：其 worktree 策略 ${error.strategy} 不可用。`
  if ((error instanceof Git.WorktreeError || error instanceof Worktree.OperationError) && error.forceRequired)
    return `无法移除 worktree ${directory}：它有已修改或未跟踪的文件。`
  return `无法移除 worktree ${directory}。`
}
