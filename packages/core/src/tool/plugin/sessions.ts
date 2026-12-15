export * as SessionsTool from "./sessions.js"

import { ToolFailure } from "@vulkara/ai/effect"
import type { Context } from "@vulkara/vkx/effect/plugin"
import { DateTime, Effect, Schema } from "effect"
import { Git } from "../../git.js"
import { AbsolutePath } from "../../schema.js"
import { SessionSchema } from "../../session/schema.js"

export const name = "sessions"

const DEFAULT_LIMIT = 40
const MAX_LIMIT = 200
const DEFAULT_BASE = "lts/ocdev"

export const description = [
  "列出各会话及其运行所在的 worktree 和分支，一次调用即可回答谁在哪里、在做什么。",
  "每一行包含会话 id、标题、agent、运行中或空闲状态、最近一次完成运行的结果、任务队列中等待的条目数、是否置顶或归档、时间戳、工作目录，以及它所在的 worktree：路径、分支、短 HEAD、脏状态，以及相对 `base` 领先和落后的提交数。",
  "`base` 默认为 `lts/ocdev`，只从本地 git refs 读取：不会 fetch、checkout 或写入任何内容。",
  "当目录不在 git worktree 内或无法读取仓库时，`worktree` 为 null。当会话未报告目录时，`directory` 为空。",
  "结果按更新时间从新到旧排列，`limit`（默认 40，最大 200）会截断结果。`search` 匹配标题和 id。传入 `parentID: null` 只列出根会话。",
  "这里只返回元数据。使用 `transcript` 读取会话实际说了什么。",
].join("\n")

export const Input = Schema.Struct({
  limit: Schema.optionalKey(
    Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 1, maximum: MAX_LIMIT })),
  ).annotate({ description: "最多返回的行数。默认 40，最大 200。" }),
  search: Schema.optionalKey(Schema.String).annotate({
    description: "按会话标题或 id 过滤。",
  }),
  parentID: Schema.optionalKey(Schema.NullOr(SessionSchema.ID)).annotate({
    description: "按父会话过滤。null 只返回根会话。",
  }),
  archived: Schema.optionalKey(Schema.Boolean).annotate({
    description: "是否列出已归档会话。默认为 false。",
  }),
  base: Schema.optionalKey(Schema.String).annotate({
    description: "用于计算 ahead 和 behind 的分支。默认为 lts/ocdev。",
  }),
})

const WorktreeStatus = Schema.Struct({
  path: Schema.String,
  branch: Schema.String,
  head: Schema.String,
  dirty: Schema.Boolean,
  ahead: Schema.Int,
  behind: Schema.Int,
})

export const Output = Schema.Struct({
  sessions: Schema.Array(
    Schema.Struct({
      id: SessionSchema.ID,
      title: Schema.optional(Schema.String),
      agent: Schema.optional(Schema.String),
      parentID: Schema.optional(SessionSchema.ID),
      subagent: Schema.optional(Schema.Boolean),
      status: Schema.Literals(["running", "idle"]),
      /** Outcome of the last completed run; absent until one finishes. */
      outcome: Schema.optional(Schema.Literals(["succeeded", "failed", "interrupted"])),
      /** Items admitted but not yet delivered to the model. */
      queue: Schema.Int,
      pinned: Schema.Boolean,
      archived: Schema.Boolean,
      created: Schema.String,
      updated: Schema.String,
      directory: Schema.String,
      worktree: Schema.NullOr(WorktreeStatus),
    }),
  ),
})

export const Plugin = {
  id: "vulkara.tool.sessions",
  effect: Effect.fn("SessionsTool.Plugin")(function* (ctx: Context) {
    const git = yield* Git.Service

    yield* ctx.tool
      .transform((editor) =>
        editor.add({
          name,
          icon: "tool-sessions",
          options: { codemode: false },
          description,
          input: Input,
          output: Output,
          execute: (input, _context) =>
            Effect.gen(function* () {
              const limit = Math.min(input.limit ?? DEFAULT_LIMIT, MAX_LIMIT)
              const base = input.base ?? DEFAULT_BASE
              const listed = yield* ctx.session
                .list({
                  limit,
                  order: "desc",
                  ...(input.search === undefined ? {} : { search: input.search }),
                  ...(input.parentID === undefined ? {} : { parentID: input.parentID }),
                  archived: input.archived ?? false,
                })
                .pipe(
                  Effect.mapError(
                    (error) => new ToolFailure({ message: "无法列出会话", error }),
                  ),
                )
              const sessions = listed.data.slice(0, limit)
              // Queue depth is per session, so one lookup each.
              const queues = yield* Effect.forEach(
                sessions,
                (session) =>
                  ctx.session.inbox
                    .list({ sessionID: session.id })
                    .pipe(
                      Effect.map((items) => items.length),
                      Effect.mapError(
                        (error) => new ToolFailure({ message: "无法读取会话队列", error }),
                      ),
                    ),
                { concurrency: 8 },
              )

              // One git lookup per directory, and one per worktree after that: sessions in the same
              // worktree share a branch, a HEAD and a dirty state.
              const directories = [...new Set(sessions.map((session) => session.location.directory))]
              const repositories = new Map<string, Git.Repository>()
              yield* Effect.forEach(
                directories,
                (directory) =>
                  git.repo
                    .discover(AbsolutePath.make(directory))
                    .pipe(Effect.map((repository) => repository && repositories.set(directory, repository))),
                { concurrency: 6, discard: true },
              )

              const worktrees = new Map<string, typeof WorktreeStatus.Type>()
              const missing = { count: 0 }
              yield* Effect.forEach(
                [...new Map([...repositories.values()].map((repository) => [repository.worktree, repository])).values()],
                (repository) =>
                  Effect.gen(function* () {
                    const [branch, head, dirty] = yield* Effect.all(
                      [git.history.branch(repository), git.history.head(repository), git.status.dirty(repository)],
                      { concurrency: "unbounded" },
                    )
                    // A local branch is the expected base; a clone that only has the remote ref still gets counts.
                    const divergence =
                      (yield* git.history.divergence(repository, base)) ??
                      (yield* git.history.divergence(repository, `origin/${base}`))
                    if (!divergence) missing.count++

                    worktrees.set(repository.worktree, {
                      path: repository.worktree,
                      branch: branch ?? "（分离 HEAD）",
                      head: head?.slice(0, 7) ?? "",
                      dirty,
                      ahead: divergence?.ahead ?? 0,
                      behind: divergence?.behind ?? 0,
                    })
                  }),
                { concurrency: 4, discard: true },
              )

              const rows = sessions.map((session, index) => {
                const repository = repositories.get(session.location.directory)

                return {
                  id: session.id,
                  title: session.title,
                  agent: session.agent,
                  parentID: session.parentID,
                  subagent: session.subagent,
                  status: SessionSchema.sessionStatus(session.time),
                  outcome: session.outcome,
                  queue: queues[index] ?? 0,
                  pinned: session.time.pinned !== undefined,
                  archived: session.time.archived !== undefined,
                  created: DateTime.formatIso(session.time.created),
                  updated: DateTime.formatIso(session.time.updated),
                  directory: session.location.directory,
                  worktree: repository ? (worktrees.get(repository.worktree) ?? null) : null,
                }
              })

              return {
                output: { sessions: rows },
                content: [
                  `会话（最新在前，显示 ${rows.length} 个，limit ${limit}，base ${base}）：`,
                  ...rows.map((row) => {
                    const agent = row.agent ? ` · ${row.agent}` : ""
                    const position = row.worktree
                      ? `${row.worktree.branch} ${row.worktree.head}${row.worktree.dirty ? " 有修改" : ""} +${row.worktree.ahead}/-${row.worktree.behind}`
                      : "无 worktree"
                    const directory = row.directory || "（无目录）"
                    const state = `${row.status}${row.outcome ? `（${row.outcome}）` : ""}${row.queue > 0 ? ` · 队列 ${row.queue}` : ""}${row.pinned ? " · 已置顶" : ""}${row.archived ? " · 已归档" : ""}`

                    return `- ${row.id} · ${row.title ?? "未命名"}${agent} · ${state} · ${position} · ${directory}`
                  }),
                  ...(missing.count > 0
                    ? [
                        `${missing.count} 个 worktree 无法解析 ${base}（或 origin/${base}）；它们的 ahead 和 behind 报告为 0。`,
                      ]
                    : []),
                ].join("\n"),
                metadata: { count: rows.length },
              }
            }),
        }),
      )
      .pipe(Effect.orDie)
  }),
}
