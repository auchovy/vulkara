import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { AppNodeBuilder } from "@vulkara/kernel/effect/app-node-builder"
import { AbsolutePath } from "@vulkara/kernel/schema"
import { Reference } from "@vulkara/kernel/reference"
import { ReferenceInstructions } from "@vulkara/kernel/reference/instructions"
import { it } from "./lib/effect"
import { readInitial, readUpdate } from "./lib/instructions"

const instructionsLayer = (referenceLayer: Layer.Layer<Reference.Service>) =>
  AppNodeBuilder.build(ReferenceInstructions.node, [Reference.node.replace(referenceLayer)])

describe("ReferenceInstructions", () => {
  it.effect("lists available references in the instructions", () =>
    Effect.gen(function* () {
      const instructions = yield* ReferenceInstructions.Service
      const generation = yield* readInitial(yield* instructions.load())

      expect(generation.text).toContain("# Reference directories")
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
        ["New reference directories are available in addition to those previously listed:", "- examples: /examples"].join(
          "\n",
        ),
      )

      references = [reference("examples", "Use for examples")]
      expect((yield* readUpdate(yield* instructions.load(), added)).text).toBe(
        "The following reference directories are no longer available and must not be used: docs.",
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
          "New reference directories are available in addition to those previously listed:",
          "- examples: /examples",
          "The following reference directories have changed. Each entry replaces the previously listed directory with the same name:",
          "- docs: /docs",
          "The following reference directories are no longer available and must not be used: legacy.",
        ].join("\n"),
      )
    }).pipe(
      Effect.provide(instructionsLayer(Layer.mock(Reference.Service, { list: () => Effect.succeed(references) }))),
    )
  })
})
