export * as KnowledgeTools from "./knowledge.js"

import type { Context } from "@vulkara/vkx/effect/plugin"
import { ToolFailure } from "@vulkara/ai/effect"
import { Knowledge } from "@vulkara/schema/knowledge"
import { Effect, Schema } from "effect"
import { Knowledge as KnowledgeService } from "../../knowledge.js"

const Input = Schema.Struct({
  query: Schema.String.annotate({ description: "What to look up in the project's knowledge libraries" }),
  limit: Schema.Number.pipe(Schema.optional).annotate({ description: "Maximum passages to return, 1-20. Defaults to 6." }),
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
          "Search the knowledge libraries assigned to this Project and return the best matching passages with their document paths. Use it to ground an answer in project knowledge.",
        input: Input,
        output: Output,
        options: { codemode: false, readonly: true },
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
                    "No knowledge library is assigned to this project. Open the library's Project access dialog in the knowledge workspace and enable this project.",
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
                  ? "No matching knowledge passages."
                  : hits
                      .map(
                        (hit) =>
                          `[${hit.libraryName}] ${hit.path} (part ${hit.ordinal + 1})\n${hit.text}`,
                      )
                      .join("\n\n"),
            }
          }),
      })
    })
  }),
}
