export * as ReferenceInstructions from "./instructions.js"

import { makeLocationNode } from "@vulkara/util/effect/app-node"
import { Context, Effect, Layer, Schema } from "effect"
import { Reference } from "../reference.js"
import { Instructions } from "../instructions/index.js"

const Summary = Schema.Struct({
  name: Schema.String,
  path: Schema.String,
  description: Schema.String.pipe(Schema.optional),
})

// Paths only. The XML wrapper and the sentence explaining what a reference is carried no information the
// model needed; the name and directory are enough to decide whether to read one.
const entries = (references: ReadonlyArray<typeof Summary.Type>) =>
  references.map((reference) => `- ${reference.name}: ${reference.path}`)

const render = (references: ReadonlyArray<typeof Summary.Type>) =>
  ["# Reference directories", "", ...entries(references)].join("\n")

const update = Instructions.listUpdate<typeof Summary.Type>({
  key: (reference) => reference.name,
  changed: (before, after) => before.path !== after.path || before.description !== after.description,
  entries,
  render,
  text: {
    replaced: "The available reference directories have changed. This list supersedes the previous list.",
    added: "New reference directories are available in addition to those previously listed:",
    changed:
      "The following reference directories have changed. Each entry replaces the previously listed directory with the same name:",
    removed: (names) => `The following reference directories are no longer available and must not be used: ${names}.`,
  },
})

export interface Interface {
  readonly load: () => Effect.Effect<Instructions.List>
}

export class Service extends Context.Service<Service, Interface>()("@vulkara/ReferenceInstructions") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const references = yield* Reference.Service

    return Service.of({
      load: Effect.fn("ReferenceInstructions.load")(function* () {
        const available = (yield* references.list())
          .filter((reference) => reference.description !== undefined)
          .map((reference) => ({
            name: reference.name,
            path: reference.path,
            description: reference.description,
          }))
          .toSorted((a, b) => a.name.localeCompare(b.name))
        return Instructions.make<ReadonlyArray<typeof Summary.Type>>({
          key: Instructions.Key.make("core/reference-guidance"),
          // No turn layer: the attached reference directories are a catalog that changes when one is added,
          // not supply recomputed per turn. Declaring L4 re-sent all 534 characters on every step — 1536
          // times in one Session — because a declared turn layer is restated each request instead of
          // settling through the ledger. Frozen into the baseline, a change becomes an L4 notice carrying
          // only the diff.

          codec: Schema.toCodecJson(Schema.Array(Summary)),
          read: Effect.succeed(available.length === 0 ? Instructions.removed : available),
          render: {
            initial: render,
            changed: update,
            removed: () =>
              "Project reference guidance is no longer available. Do not use previously listed references.",
          },
        })
      }),
    })
  }),
)

export const node = makeLocationNode({ service: Service, layer, deps: [Reference.node] })
