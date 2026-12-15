import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { AppNodeBuilder } from "@vulkara/core/effect/app-node-builder"
import { AbsolutePath } from "@vulkara/core/schema"
import { Reference } from "@vulkara/core/reference"
import { ReferenceInstructions } from "@vulkara/core/reference/instructions"
import { it } from "./lib/effect"
import { readInitial, readUpdate } from "./lib/instructions"

const instructionsLayer = (referenceLayer: Layer.Layer<Reference.Service>) =>
  AppNodeBuilder.build(ReferenceInstructions.node, [Reference.node.replace(referenceLayer)])

describe("ReferenceInstructions", () => {
  it.effect("lists available references in the instructions", () =>
    Effect.gen(function* () {
      const instructions = yield* ReferenceInstructions.Service
      const generation = yield* readInitial(yield* instructions.load())

      expect(generation.text).toContain("# 引用目录")
      expect(generation.text).toContain("- docs: /docs")
    }).pipe(
      Effect.provide(
        instructionsLayer(
          Layer.mock(Reference.Service, {
            list: () =>
              Effect.succeed([
                Reference.Info.make({
                  name: "docs",
                  path: AbsolutePath.make("/docs"),
                  description: "Use for product documentation",
                  source: Reference.LocalSource.make({
                    type: "local",
                    path: AbsolutePath.make("/docs"),
                    description: "Use for product documentation",
                  }),
                }),
              ]),
          }),
        ),
      ),
    ),
  )

  it.effect("omits instructions when no references are available", () =>
    Effect.gen(function* () {
      const instructions = yield* ReferenceInstructions.Service
      const generation = yield* readInitial(yield* instructions.load())
      expect(generation.text).toBe("")
    }).pipe(Effect.provide(instructionsLayer(Layer.mock(Reference.Service, { list: () => Effect.succeed([]) })))),
  )

  it.effect("omits references without descriptions", () =>
    Effect.gen(function* () {
      const instructions = yield* ReferenceInstructions.Service
      const generation = yield* readInitial(yield* instructions.load())
      expect(generation.text).toBe("")
    }).pipe(
      Effect.provide(
        instructionsLayer(
          Layer.mock(Reference.Service, {
            list: () =>
              Effect.succeed([
                Reference.Info.make({
                  name: "docs",
                  path: AbsolutePath.make("/docs"),
                  source: Reference.LocalSource.make({ type: "local", path: AbsolutePath.make("/docs") }),
                }),
              ]),
          }),
        ),
      ),
    ),
  )

  it.effect("announces added and removed references as deltas", () => {
    const reference = (name: string, description: string) =>
      Reference.Info.make({
        name,
        path: AbsolutePath.make(`/${name}`),
        description,
        source: Reference.LocalSource.make({ type: "local", path: AbsolutePath.make(`/${name}`), description }),
      })
    let references = [reference("docs", "Use for product documentation")]
    return Effect.gen(function* () {
      const instructions = yield* ReferenceInstructions.Service
      const initialized = yield* readInitial(yield* instructions.load())

      references = [reference("docs", "Use for product documentation"), reference("examples", "Use for examples")]
      const added = yield* readUpdate(yield* instructions.load(), initialized)
      expect(added.text).toBe(
        ["除之前列出的引用目录外，还有新的引用目录可用：", "- examples: /examples"].join("\n"),
      )

      references = [reference("examples", "Use for examples")]
      expect((yield* readUpdate(yield* instructions.load(), added)).text).toBe(
        "以下引用目录不再可用，禁止使用：docs。",
      )
    }).pipe(
      Effect.provide(instructionsLayer(Layer.mock(Reference.Service, { list: () => Effect.succeed(references) }))),
    )
  })

  it.effect("announces added, changed, and removed references in one delta", () => {
    const reference = (name: string, description: string) =>
      Reference.Info.make({
        name,
        path: AbsolutePath.make(`/${name}`),
        description,
        source: Reference.LocalSource.make({ type: "local", path: AbsolutePath.make(`/${name}`), description }),
      })
    let references = [reference("docs", "Use for product documentation"), reference("legacy", "Use for old code")]
    return Effect.gen(function* () {
      const instructions = yield* ReferenceInstructions.Service
      const initialized = yield* readInitial(yield* instructions.load())

      references = [reference("docs", "Use for API documentation"), reference("examples", "Use for examples")]
      expect((yield* readUpdate(yield* instructions.load(), initialized)).text).toBe(
        [
          "除之前列出的引用目录外，还有新的引用目录可用：",
          "- examples: /examples",
          "以下引用目录已变更。每项会以相同名称替换之前列出的目录：",
          "- docs: /docs",
          "以下引用目录不再可用，禁止使用：legacy。",
        ].join("\n"),
      )
    }).pipe(
      Effect.provide(instructionsLayer(Layer.mock(Reference.Service, { list: () => Effect.succeed(references) }))),
    )
  })
})
