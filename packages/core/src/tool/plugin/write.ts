/**
 * Model-facing file-write leaf. Relative paths resolve within the active
 * Location. Absolute paths inside that Location are accepted, while explicit
 * absolute external paths retain mutation capability through a separate
 * external_directory approval before edit approval.
 */
export * as WriteTool from "./write.js"

import type { Context } from "@vulkara/vkx/effect/plugin"
import { ToolFailure } from "@vulkara/ai/effect"
import { Effect, Schema } from "effect"
import { FileWrite } from "../../file-write.js"

export const name = "write"

// TODO: Revisit whether model-facing mutation schemas should prefer absolute `filePath` naming for trained-in compatibility after evaluating model behavior.
export const Input = Schema.Struct({
  path: Schema.String.annotate({
    description: "要写入的文件路径",
  }),
  content: Schema.String.annotate({ description: "要写入文件的内容" }),
})

export const Output = Schema.Struct({
  operation: Schema.Literal("write"),
  target: Schema.String,
  resource: Schema.String,
  existed: Schema.Boolean,
})
export type Output = typeof Output.Type

export const toModelContent = (output: Output) =>
  `${output.existed ? "已写入" : "已创建"}文件：${output.resource}`

/** Deferred write UX integrations remain visible at the model-facing seam. */
// TODO: Publish watcher/file-edit events after watcher integration exists.
// TODO: Add snapshots / undo after design exists.
// TODO: Add LSP notification and diagnostics after LSP runtime exists.

export const Plugin = {
  id: "vulkara.tool.write",
  effect: Effect.fn("WriteTool.Plugin")(function* (ctx: Context) {
    const fileWrite = yield* FileWrite.Service

    yield* ctx.tool
      .transform((editor) =>
        editor.add({
          name,
          icon: "tool-write",
          options: { codemode: false, permission: "edit" },
          description:
            "将文件写入本地文件系统；如果文件已存在则覆盖。\n\n缺少的父目录会自动创建。\n\n用此工具创建新文件或覆盖现有文件。对于局部修改，请改用 edit 工具。",
          input: Input,
          output: Output,
          execute: (input, context) =>
            Effect.gen(function* () {
              const written = yield* fileWrite.write(input, context)
              return {
                operation: written.operation,
                target: written.target,
                resource: written.resource,
                existed: written.existed,
              }
            }).pipe(
              Effect.map((output) => ({ output, content: toModelContent(output) })),
              Effect.mapError((error) => new ToolFailure({ message: `无法写入 ${input.path}`, error })),
            ),
        }),
      )
      .pipe(Effect.orDie)
  }),
}
