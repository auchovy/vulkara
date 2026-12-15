export * as KnowledgeTools from "./knowledge.js"

import type { Context } from "@vulkara/vkx/effect/plugin"
import { ToolFailure } from "@vulkara/ai/effect"
import { Knowledge } from "@vulkara/schema/knowledge"
import { Effect, Schema } from "effect"
import { Knowledge as KnowledgeService } from "../../knowledge.js"

const Input = Schema.Struct({
  query: Schema.String.annotate({ description: "要在项目知识库中查找的内容" }),
  limit: Schema.Number.pipe(Schema.optional).annotate({ description: "最多返回的段落数，1-20。默认为 6。" }),
})

const Output = Schema.Struct({
  hits: Schema.Array(Knowledge.SearchHit),
})

/**
 * Any agent may retrieve: the libraries are assigned per Project, and a search returns at most a handful of
 * bounded excerpts, so a main conversation can ground itself in project knowledge without a separate agent.
 */
export const Plugin = {
  id: "vulkara.tool.knowledge",
  effect: Effect.fn("KnowledgeTools.Plugin")(function* (ctx: Context) {
    const knowledge = yield* KnowledgeService.Service

    yield* ctx.tool.transform((editor) => {
      editor.add({
        name: "knowledge_search",
        icon: "tool-knowledge_search",
        description:
          "搜索分配给本项目的知识库，返回最匹配的段落及其文档路径。用它让回答以项目知识为依据。",
        input: Input,
        output: Output,
        options: { codemode: false },
        execute: (input) =>
          Effect.gen(function* () {
            const projectID = ctx.location.project.id
            const assigned = yield* knowledge.assigned(projectID)

            // An empty result would read as "the library has nothing about this", which is wrong: the
            // project cannot search any library at all. The tool says which step is missing instead.
            if (assigned.length === 0)
              return yield* Effect.fail(
                new ToolFailure({
                  message:
                    "本项目未分配任何知识库。请在知识工作区中打开知识库的项目访问对话框并启用本项目。",
                }),
              )

            const hits = yield* knowledge.search({
              projectID,
              query: input.query,
              limit: input.limit,
            })
            return {
              output: { hits },
              content:
                hits.length === 0
                  ? "未找到匹配的知识段落。"
                  : hits
                      .map(
                        (hit) =>
                          `[${hit.libraryName}] ${hit.path}（第 ${hit.ordinal + 1} 部分）\n${hit.text}`,
                      )
                      .join("\n\n"),
            }
          }),
      })
    })
  }),
}
