export * as ArtifactTools from "./artifact.js"

import { ToolFailure } from "@vulkara/ai/effect"
import type { Context } from "@vulkara/vkx/effect/plugin"
import { optional } from "@vulkara/schema/schema"
import { Effect, Schema, Stream } from "effect"
import { Artifact } from "../../artifact.js"
import { Config } from "../../config.js"
import { ConfigEntryObserver } from "../../config/plugin/entry-observer.js"

export const CreateToolInput = Schema.Struct({
  title: Schema.String.annotate({ description: "人类可读的 artifact 标题。" }),
  files: Schema.Record(Schema.String, Schema.String).annotate({
    description: "以相对路径为键的 UTF-8 文件映射（例如 index.html 和 assets/app.js）。",
  }),
  entry: Schema.String.pipe(optional).annotate({
    description: "相对于 artifact 根目录的入口文件路径。默认为 index.html、index.md，或唯一的文件。",
  }),
  provider: Schema.String.pipe(optional).annotate({
    description: "用于覆盖本次请求默认提供方的 artifact 提供方 ID。",
  }),
})

export const ReadToolInput = Schema.Struct({
  id: Artifact.ID.annotate({ description: "要读取的 artifact ID（art_...）。" }),
})

export const UpdateToolInput = Schema.Struct({
  id: Artifact.ID.annotate({ description: "要更新的 artifact ID（art_...）。" }),
  title: Schema.String.pipe(optional).annotate({ description: "新的标题；省略则保留当前标题。" }),
  files: Schema.Record(Schema.String, Schema.String).annotate({
    description: "替换用的 UTF-8 文件映射，以相对路径为键。",
  }),
  entry: Schema.String.pipe(optional).annotate({ description: "新的入口文件路径。" }),
})

export const DeleteToolInput = Schema.Struct({
  id: Artifact.ID.annotate({ description: "要删除的 artifact ID（art_...）。" }),
})

const DeleteToolOutput = Schema.Struct({
  id: Artifact.ID,
  deleted: Schema.Boolean,
})

export const Plugin = {
  id: "vulkara.tool.artifact",
  effect: Effect.fn("ArtifactTools.Plugin")(function* (ctx: Context) {
    const config = yield* Config.Service
    const artifacts = yield* Artifact.Service

    const promptSnapshot = { text: yield* renderCreateDescription(artifacts) }
    const refreshTools = Effect.gen(function* () {
      promptSnapshot.text = yield* renderCreateDescription(artifacts)
      yield* ctx.tool.reload()
    })

    const loaded = yield* ConfigEntryObserver.observe(config, ctx.event, refreshTools)
    yield* ctx.event.subscribe({ types: [Artifact.Event.Updated.type] }).pipe(
      Stream.runForEach(() => refreshTools),
      Effect.forkScoped({ startImmediately: true }),
    )

    const enabled = () => Config.latest(loaded.entries, "experimental")?.artifacts === true
    const failure = (error: { readonly message: string }) => new ToolFailure({ message: error.message, error })

    yield* ctx.tool
      .transform((editor) => {
        if (!enabled()) return

        editor.add({
          name: "artifact_create",
          icon: "tool-artifact_create",
          description: promptSnapshot.text,
          input: CreateToolInput,
          output: Artifact.Info,
          options: { namespace: "vulkara", codemode: true },
          execute: (input, context) =>
            artifacts
              .create({
                title: input.title,
                files: input.files,
                entry: input.entry,
                provider: input.provider === undefined ? undefined : Artifact.ProviderID.make(input.provider),
                sessionID: context.sessionID,
              })
              .pipe(
                Effect.map((info) => ({
                  output: info,
                  content: `已发布 ${info.title}（${info.id}，通过 ${info.provider}）：${info.url}`,
                })),
                Effect.mapError(failure),
              ),
        })

        editor.add({
          name: "artifact_read",
          icon: "tool-artifact_read",
          description: "读取 artifact 的元数据和文件内容，以便检查或更新它。",
          input: ReadToolInput,
          output: Artifact.Content,
          options: { namespace: "vulkara", codemode: true },
          execute: (input) =>
            artifacts.get(input.id).pipe(
              Effect.map((content) => ({
                output: content,
                content: `${content.info.title}（${content.info.id} · ${Object.keys(content.files).length} 个文件）`,
              })),
              Effect.mapError(failure),
            ),
        })

        editor.add({
          name: "artifact_update",
          icon: "tool-artifact_update",
          description: "在相同的 ID 和 URL 下替换现有 artifact 的文件。",
          input: UpdateToolInput,
          output: Artifact.Info,
          options: { namespace: "vulkara", codemode: true },
          execute: (input, context) =>
            artifacts
              .update(input.id, {
                title: input.title,
                files: input.files,
                entry: input.entry,
                sessionID: context.sessionID,
              })
              .pipe(
                Effect.map((info) => ({
                  output: info,
                  content: `已更新 ${info.title}（${info.id}）：${info.url}`,
                })),
                Effect.mapError(failure),
              ),
        })

        editor.add({
          name: "artifact_delete",
          icon: "tool-artifact_delete",
          description: "删除 artifact 并移除其存储副本。",
          input: DeleteToolInput,
          output: DeleteToolOutput,
          options: { namespace: "vulkara", codemode: true },
          execute: (input) =>
            artifacts.remove(input.id).pipe(
              Effect.map(() => ({
                output: { id: input.id, deleted: true },
                content: `已删除 ${input.id}`,
              })),
              Effect.mapError(failure),
            ),
        })
      })
      .pipe(Effect.orDie)
  }),
}

function renderCreateDescription(artifacts: Artifact.Interface) {
  return artifacts.prompts().pipe(
    Effect.map(({ defaultProvider, others }) => {
      const lines = [
        "将新 artifact 发布到默认的 artifact 提供方，或通过指定 provider 覆盖。",
        `默认提供方（${defaultProvider.id} [${defaultProvider.capabilities.join(", ")}]）：${defaultProvider.prompt}`,
      ]
      if (others.length > 0) {
        lines.push(
          `其他可用提供方（传入 provider 可覆盖）：${others.map((item) => `${item.id} [${item.capabilities.join(", ")}]`).join("、")}。`,
        )
      }
      return lines.join("\n")
    }),
  )
}
