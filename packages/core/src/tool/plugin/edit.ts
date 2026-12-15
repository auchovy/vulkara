/**
 * Model-facing exact-edit leaf. Relative paths resolve within the active
 * Location. Absolute paths inside that Location are accepted, while explicit
 * absolute external paths retain mutation capability through a separate
 * external_directory approval before edit approval.
 */
export * as EditTool from "./edit.js"

import type { Context } from "@vulkara/vkx/effect/plugin"
import { ToolFailure } from "@vulkara/ai/effect"
import { FileDiff } from "@vulkara/schema/file-diff"
import { Effect, Schema } from "effect"
import { toolFailure } from "../runtime.js"
import { Environment } from "../../environment/index.js"
import { FileMutation } from "../../file-mutation.js"
import { Location } from "../../location.js"
import { FileAccess } from "../../file-access.js"
import { FileWrite } from "../../file-write.js"
import { Permission } from "../../permission.js"
import { fileDiff } from "./file-diff.js"

export const name = "edit"

export const Input = Schema.Struct({
  path: Schema.String.annotate({
    description: "要编辑的文件",
  }),
  oldString: Schema.String.annotate({ description: "要查找并替换的确切文本" }),
  newString: Schema.String.annotate({ description: "用于替换 oldString 的文本（必须与 oldString 不同）" }),
  replaceAll: Schema.optionalKey(Schema.Boolean).annotate({
    description:
      "是否替换 oldString 的所有出现位置。为 false 时，oldString 必须恰好匹配一次。默认为 false。",
  }),
})

export const Output = Schema.Struct({
  files: Schema.Array(FileDiff.Info),
  replacements: Schema.Number,
})
export type Output = typeof Output.Type

const crlf = "\r\n"

interface Match {
  readonly start: number
  readonly end: number
}

const normalizeForMatch = (value: string) =>
  value
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[“”„‟]/g, '"')
    .replace(/[‐‑‒–—―−]/g, "-")
    .replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, " ")

const findOccurrences = (content: string, search: string) => {
  const result: Match[] = []
  let offset = 0
  while ((offset = content.indexOf(search, offset)) !== -1) {
    result.push({ start: offset, end: offset + search.length })
    offset += search.length
  }
  return result
}

const findLineOccurrences = (content: string, search: string) => {
  const trailingNewline = search.endsWith("\n")
  const expected = search.split("\n")
  if (trailingNewline) expected.pop()
  const lines = [...content.matchAll(/[^\n]*(?:\n|$)/g)]
    .filter((match) => match[0] !== "")
    .map((match) => {
      const newline = match[0].endsWith("\n")
      const text = newline ? match[0].slice(0, -1) : match[0]
      return {
        start: match.index,
        end: match.index + match[0].length,
        text,
        contentEnd: match.index + text.length - (text.endsWith("\r") ? 1 : 0),
        newline,
      }
    })
  const candidates = lines.flatMap((line, index) => {
    const actual = lines.slice(index, index + expected.length)
    if (actual.length !== expected.length) return []
    if (
      !actual.every(
        (item, lineIndex) =>
          normalizeForMatch(item.text.trimEnd()) === normalizeForMatch(expected[lineIndex].trimEnd()),
      )
    )
      return []
    const last = actual.at(-1)!
    if (trailingNewline && !last.newline) return []
    return [{ start: line.start, end: trailingNewline ? last.end : last.contentEnd }]
  })
  return candidates.reduce<Match[]>((result, candidate) => {
    if (result.some((match) => match.end > candidate.start && match.start < candidate.end)) return result
    result.push(candidate)
    return result
  }, [])
}

/** The dominant line ending in text, or fallback when there is none. */
const lineEnding = (text: string, fallback: string) => {
  const crlfCount = text.split(crlf).length - 1
  const lfCount = text.split("\n").length - 1 - crlfCount
  if (crlfCount === lfCount) return fallback
  return crlfCount > lfCount ? crlf : "\n"
}

/**
 * Joins the replacement's lines with line endings taken from the matched source region. A replacement line that
 * keeps a region line (longest common subsequence, compared like the trailing-whitespace tier) reuses that line's
 * ending; a line that changes in place reuses the ending of the line it replaces; only lines beyond those take
 * `fallback`. Unchanged context inside a match therefore keeps its bytes even in a mixed-ending file.
 */
const withRegionEndings = (region: string, replacement: string, fallback: string) => {
  const before = region.split(/\r?\n/)
  const endings = [...region.matchAll(/\r?\n/g)].map((match) => match[0])
  const after = replacement.split("\n")
  const key = (line: string) => normalizeForMatch(line.trimEnd())
  const source = alignLines(before.map(key), after.map(key))
  return after.map((line, index) => (index === after.length - 1 ? line : line + (endings[source[index]!] ?? fallback))).join("")
}

/**
 * For each line of `after`, the index of the `before` line it keeps (longest common subsequence) or, between kept
 * lines, the line it takes the place of; undefined for lines with no counterpart.
 */
const alignLines = (before: string[], after: string[]) => {
  const width = after.length + 1
  const table = new Uint32Array((before.length + 1) * width)
  for (let i = before.length - 1; i >= 0; i--)
    for (let j = after.length - 1; j >= 0; j--)
      table[i * width + j] =
        before[i] === after[j]
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1])
  const result: (number | undefined)[] = []
  const gap = { before: [] as number[], after: [] as number[] }
  const flush = () => {
    gap.after.forEach((j, k) => (result[j] = gap.before[k]))
    gap.before = []
    gap.after = []
  }
  let i = 0
  let j = 0
  while (i < before.length && j < after.length) {
    if (before[i] === after[j]) {
      flush()
      result[j++] = i++
      continue
    }
    if (table[(i + 1) * width + j] >= table[i * width + j + 1]) gap.before.push(i++)
    else gap.after.push(j++)
  }
  while (i < before.length) gap.before.push(i++)
  while (j < after.length) gap.after.push(j++)
  flush()
  return result
}

/**
 * Matches against the LF view Read shows the model, then maps offsets back to the source, so CRLF and mixed line
 * endings neither block matches nor leak into untouched regions.
 */
const matchView = (source: string, oldString: string, newString: string) => {
  const view = source.replaceAll(crlf, "\n")
  const removed = [...source.matchAll(/\r\n/g)].map((match, index) => match.index - index)
  const fileEnding = lineEnding(source, "\n")
  const search = oldString.replaceAll(crlf, "\n")
  const replacement = newString.replaceAll(crlf, "\n")
  const exact = findOccurrences(view, search)
  // These one-to-one mappings preserve offsets into the LF view.
  const unicode = exact.length > 0 ? [] : findOccurrences(normalizeForMatch(view), normalizeForMatch(search))
  const trailing = exact.length > 0 || unicode.length > 0 ? [] : findLineOccurrences(view, search)
  return {
    matches: (exact.length > 0 ? exact : unicode.length > 0 ? unicode : trailing).map((match) => ({
      start: match.start + countBefore(removed, match.start),
      end: match.end + countBefore(removed, match.end),
    })),
    replace: (match: Match) => {
      const region = source.slice(match.start, match.end)
      return withRegionEndings(region, replacement, lineEnding(region, fileEnding))
    },
  }
}

const hintLines = 12
const hintLineLength = 200

/**
 * A short hint for an oldString miss, so the next attempt can succeed without rereading the file: newString is
 * already there (often an edit that already applied), or the lines closest to oldString, numbered like Read output.
 * Lines vote for where oldString starts when they match ignoring all whitespace; at least half must agree. Only the
 * span from the first to the last line that matched is shown, so padding oldString cannot reveal the lines after it.
 */
const missHint = (source: string, oldString: string, newString: string) => {
  const view = source.replaceAll(crlf, "\n")
  const replacement = newString.replaceAll(crlf, "\n")
  if (replacement.trim().length >= 20 && normalizeForMatch(view).includes(normalizeForMatch(replacement)))
    return "newString 已在文件中，因此此编辑可能已经应用。"
  const key = (line: string) => normalizeForMatch(line).replace(/\s+/g, " ").trim()
  const distinct = (line: string) => /[\p{L}\p{N}]/u.test(line)
  const lines = view.split("\n")
  const search = oldString.replaceAll(crlf, "\n").split("\n")
  const positions = new Map<string, number[]>()
  lines.forEach((line, index) => {
    const value = key(line)
    if (!distinct(value)) return
    const found = positions.get(value)
    if (found) found.push(index)
    else positions.set(value, [index])
  })
  const votes = new Map<number, number>()
  const wanted = search.filter((line, offset) => {
    const value = key(line)
    if (!distinct(value)) return false
    for (const index of positions.get(value) ?? []) votes.set(index - offset, (votes.get(index - offset) ?? 0) + 1)
    return true
  }).length
  const [start, count] = [...votes].reduce((best, vote) => (vote[1] > best[1] ? vote : best), [0, 0])
  if (count === 0 || count * 2 < wanted) return
  const matched = search.flatMap((line, offset) => {
    const value = key(line)
    const index = start + offset
    return value !== "" && index >= 0 && index < lines.length && key(lines[index]) === value ? [index] : []
  })
  const from = matched[0]
  const to = Math.min(matched.at(-1)! + 1, from + hintLines)
  return [
    "文件中最接近的行：",
    ...lines
      .slice(from, to)
      .map(
        (line, index) =>
          `${from + index + 1}: ${line.length > hintLineLength ? `${line.slice(0, hintLineLength)}…` : line}`,
      ),
  ].join("\n")
}

/** Number of sorted positions strictly before offset. */
const countBefore = (positions: number[], offset: number) => {
  let low = 0
  let high = positions.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (positions[middle] < offset) low = middle + 1
    else high = middle
  }
  return low
}

/** Deferred edit behavior and UX integrations remain visible at the model-facing seam. */
// TODO: Publish watcher/file-edit events after watcher integration exists.
// TODO: Add snapshots / undo after design exists.
// TODO: Add LSP notification and diagnostics after LSP runtime exists.

export const Plugin = {
  id: "vulkara.tool.edit",
  effect: Effect.fn("EditTool.Plugin")(function* (ctx: Context) {
    const fileMutation = yield* FileMutation.Service
    const fileWrite = yield* FileWrite.Service
    const environment = yield* Environment.Service
    const location = yield* Location.Service
    const permission = yield* Permission.Service

    yield* ctx.tool
      .transform((editor) =>
        editor.add({
          name,
          icon: "tool-edit",
          options: { codemode: false, permission: "edit" },
          description:
            "通过查找并替换确切文本来编辑文件内容。编辑 Read 输出中的文本时，保留确切的缩进（制表符或空格），并省略行号前缀，例如 `1: `。绝不要把前缀包含在 oldString 或 newString 中。换行写成 \\n；文件现有的 CRLF 或 LF 行尾会被匹配并保留。要更改行尾本身，让 oldString 和 newString 只在 \\r 上不同；该编辑会按确切字节生效。如果没有精确匹配，编辑会重试，依次忽略排版用引号、破折号和空格变体，以及每行末尾的空白。找不到 oldString 时编辑失败。默认情况下，oldString 必须唯一标识一个位置。除非 replaceAll 为 true，否则多处匹配会失败。添加更多上下文来消除歧义，或把 replaceAll 设为 true 替换所有出现位置。当改动应作用于所有出现位置时使用 replaceAll，例如重命名变量。",
          input: Input,
          output: Output,
          execute: (input, context) => {
            return Effect.gen(function* () {
              if (input.oldString === input.newString) {
                return yield* new ToolFailure({
                  message: "无改动可应用：oldString 和 newString 相同。",
                })
              }
              if (input.oldString === "") {
                return yield* new ToolFailure({
                  message: "oldString 不能为空。使用 write 创建或覆盖文件。",
                })
              }

              const target = yield* fileWrite.target(input.path, context)

              const original = yield* FileMutation.readText(environment.files, target.absolute).pipe(
                Effect.catchTag("Environment.NotFound", () =>
                  Effect.fail(new ToolFailure({ message: `文件未找到：${input.path}` })),
                ),
                Effect.catchTag("Environment.WrongKind", (error) =>
                  error.actual === "directory"
                    ? Effect.fail(new ToolFailure({ message: `路径是目录，不是文件：${input.path}` }))
                    : Effect.fail(new ToolFailure({ message: `无法编辑 ${input.path}`, error })),
                ),
              )
              const source = original.text
              // Strings that differ only in \r ask to change line endings themselves, so they apply to the exact
              // bytes. Every other edit matches the LF view Read shows the model and keeps the file's endings.
              const endingsOnly = input.oldString.replaceAll("\r", "") === input.newString.replaceAll("\r", "")
              const { matches, replace } = endingsOnly
                ? { matches: findOccurrences(source, input.oldString), replace: () => input.newString }
                : matchView(source, input.oldString, input.newString)
              const replacements = matches.length
              const replaced = (input.replaceAll === true ? matches : matches.slice(0, 1))
                .toReversed()
                .reduce(
                  (content, match) => `${content.slice(0, match.start)}${replace(match)}${content.slice(match.end)}`,
                  source,
                )
              const preview =
                replacements > 0 && (replacements === 1 || input.replaceAll === true)
                  ? fileDiff(target.resource, source, replaced)
                  : undefined
              yield* fileWrite.authorize(target, context, preview)
              if (replacements === 0) {
                // The hint shows file contents, so only when reading this file is already allowed.
                const readable = yield* permission.allows({
                  action: "read",
                  resources: [target.resource],
                  save: ["*"],
                  ...Permission.invocation(context),
                })
                const hint = readable ? missHint(source, input.oldString, input.newString) : undefined
                return yield* new ToolFailure({
                  message: `在 ${input.path} 中找不到 oldString。它必须精确匹配，包括空白和缩进。${hint ? `\n\n${hint}` : ""}`,
                })
              }
              if (replacements > 1 && input.replaceAll !== true) {
                return yield* new ToolFailure({
                  message: `oldString 找到了 ${replacements} 处匹配，但期望恰好一处。请添加更多上下文使 oldString 唯一，或把 replaceAll 设为 true 替换所有出现位置。`,
                })
              }
              if (replaced === source) {
                return yield* new ToolFailure({
                  message: endingsOnly
                    ? `无改动可应用：${input.path} 已经是这些行尾。`
                    : `无改动可应用：此编辑未改变 ${input.path}。行尾跟随文件；要更改行尾，请在 oldString 或 newString 中显式写入 \\r。`,
                })
              }
              const result = yield* fileWrite.commit(target, replaced)
              const formatted =
                result.formatted ?? (yield* FileMutation.readText(environment.files, target.absolute)).text
              return {
                files: [fileDiff(result.resource, source, formatted)],
                replacements,
              } satisfies Output
            }).pipe(
              fileMutation.withLock([FileAccess.resolvePath(location.directory, input.path)]),
              Effect.map((output) => ({
                output,
                content: `已编辑 ${output.files[0]?.file}（共 ${output.replacements} 处替换）`,
                metadata: { files: output.files },
              })),
              Effect.mapError(toolFailure(`无法编辑 ${input.path}`)),
            )
          },
        }),
      )
      .pipe(Effect.orDie)
  }),
}
