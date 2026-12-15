export * as GrepTool from "./grep.js"

import type { Context } from "@vulkara/vkx/effect/plugin"
import { ToolFailure } from "@vulkara/ai/effect"
import { Effect, Schema } from "effect"
import path from "path"
import { Environment } from "../../environment/index.js"
import { FileSystem } from "../../filesystem.js"
import { Location } from "../../location.js"
import { FileAccess } from "../../file-access.js"
import { Permission } from "../../permission.js"
import { Ripgrep } from "../../ripgrep.js"
import { RelativePath } from "../../schema.js"
import { ToolSearch } from "../search.js"

export const name = "grep"

export const Input = Schema.Struct({
  pattern: FileSystem.GrepInput.fields.pattern
    .check(Schema.isMinLength(1, { message: "pattern 不能为空" }))
    .annotate({
      description: "要在文件内容中匹配的正则表达式或字面文本。",
    }),
  path: Schema.optionalKey(RelativePath).annotate({
    description: "要搜索的文件或目录。默认为当前工作目录。",
  }),
  include: FileSystem.GrepInput.fields.include.annotate({
    description: '用于过滤文件的 glob 模式（例如 "*.js" 或 "*.{ts,tsx}"）',
  }),
  literal: FileSystem.GrepInput.fields.literal.annotate({
    description: "把 `pattern` 当作字面文本而不是正则表达式（默认：false）。",
  }),
  caseSensitive: FileSystem.GrepInput.fields.caseSensitive.annotate({
    description: "是否区分大小写（默认：true）。",
  }),
  limit: FileSystem.GrepInput.fields.limit.annotate({
    description: `最多返回的匹配行数（默认：${FileSystem.DEFAULT_SEARCH_LIMIT}）`,
  }),
})

export const Output = Schema.Array(FileSystem.Match)
type EncodedOutput = typeof Output.Encoded

/** Format raw search matches into concise model content. */
export const toModelContent = (matches: EncodedOutput, truncated = false) => {
  const lines = matches.length === 0 ? ["未找到匹配项"] : [`找到 ${matches.length} 处匹配`]
  let current = ""
  for (const match of matches) {
    if (current !== match.entry.path) {
      if (current) lines.push("")
      current = match.entry.path
      lines.push(`${match.entry.path}:`)
    }
    lines.push(`  第 ${match.line} 行：${match.text}`)
  }
  if (truncated)
    lines.push(
      "",
      `（结果已截断：仅显示前 ${matches.length} 条结果。请考虑使用更具体的路径或模式。）`,
    )
  return lines.join("\n")
}

/** Grep leaf that defaults its filesystem root to the active Location. */
export const Plugin = {
  id: "vulkara.tool.grep",
  effect: Effect.fn("GrepTool.Plugin")(function* (ctx: Context) {
    const environment = yield* Environment.Service
    const ripgrep = yield* Ripgrep.Service
    const location = yield* Location.Service
    const access = yield* FileAccess.Service
    const permission = yield* Permission.Service

    yield* ctx.tool
      .transform((editor) =>
        editor.add({
          name,
          icon: "tool-grep",
          options: { codemode: false },
          description:
            "使用 ripgrep 的正则表达式语法或字面文本匹配搜索文件内容。用于定位特定代码、符号或文本模式，并通过 `path` 或 `include` 缩小搜索范围。返回匹配的文件路径、行号和行预览。",
          input: Input,
          output: Output,
          execute: (input, context) =>
            Effect.gen(function* () {
              const target = yield* access.resolve({ path: input.path ?? "." })
              yield* access.authorizeExternal([target], context)
              yield* permission.assert({
                action: name,
                resources: [input.pattern],
                save: ["*"],
                metadata: {
                  root: ".",
                  path: input.path,
                  include: input.include,
                  literal: input.literal,
                  caseSensitive: input.caseSensitive,
                  limit: input.limit,
                },
                ...Permission.invocation(context),
              })
              const root = target.absolute
              const type = yield* ToolSearch.pathType(environment.files, root, input.path ?? ".")
              const cwd = type === "directory" ? root : path.dirname(root)
              const result = yield* ToolSearch.bounded(input.limit ?? FileSystem.DEFAULT_SEARCH_LIMIT, (limit) =>
                ripgrep.grep({
                  cwd,
                  pattern: input.pattern,
                  file: type === "file" ? path.basename(root) : undefined,
                  include: input.include,
                  literal: input.literal,
                  caseSensitive: input.caseSensitive,
                  limit,
                }),
              )
              return {
                matches: result.items.map((match) =>
                  FileSystem.Match.make({
                    ...match,
                    entry: FileSystem.Entry.make({
                      ...match.entry,
                      path: RelativePath.make(path.relative(location.directory, path.resolve(cwd, match.entry.path))),
                    }),
                  }),
                ),
                truncated: result.truncated,
              }
            }).pipe(
              Effect.map((result) => ({
                output: result.matches,
                content: toModelContent(
                  result.matches.map((match) => ({
                    ...match,
                    entry: { ...match.entry, path: path.resolve(location.directory, match.entry.path) },
                  })),
                  result.truncated,
                ),
                metadata: { matches: result.matches.length, truncated: result.truncated },
              })),
              Effect.mapError((error) =>
                error instanceof ToolFailure
                  ? error
                  : error instanceof Ripgrep.InvalidPatternError
                    ? new ToolFailure({ message: `无效的正则表达式模式：${error.message}` })
                    : new ToolFailure({ message: `无法在文件中搜索 ${input.pattern}`, error }),
              ),
            ),
        }),
      )
      .pipe(Effect.orDie)
  }),
}
