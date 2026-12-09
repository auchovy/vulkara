export * as InstructionBuiltIns from "./builtins.js"

import { makeLocationNode } from "@vulkara/util/effect/app-node"
import os from "os"
import { Context, DateTime, Effect, Layer, Schema } from "effect"
import { PROTOCOL_SHORT } from "@vulkara/memory"
import { Global } from "@vulkara/util/global"
import { Location } from "../location.js"
import type { SessionSchema } from "../session/schema.js"
import { Instructions } from "./index.js"

export interface Interface {
  readonly load: (session: { readonly id: SessionSchema.ID }) => Effect.Effect<Instructions.List>
}

export class Service extends Context.Service<Service, Interface>()("@vulkara/InstructionBuiltIns") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const global = yield* Global.Service
    const location = yield* Location.Service
    return Service.of({
      load: (session) =>
        Effect.succeed(
          Instructions.combine([
            Instructions.make({
              key: Instructions.Key.make("core/environment"),
              // No turn layer. The directory, scratch path and Session identity do not change while a Session
              // runs, so declaring L5 re-sent the block on every one of 1536 steps. Frozen into the baseline,
              // it reaches the request once; a location change becomes an L4 notice through the ledger, which
              // is what `changed` below is for. The date is its own source: it changes at midnight without the
              // environment changing, and this block does not repeat it. Only the Session ID is stated: the
              // title is generated after the first Step and regenerated later, so including it would restate
              // the whole environment as an L4 notice on every rename.
              codec: Schema.toCodecJson(Schema.String),
              read: Effect.succeed(
                [
                  `Working directory: ${location.directory}`,
                  `Session: ${session.id}`,
                  `Temporary: ${global.tmp}`,
                  `System: ${os.type()} ${os.release()}`,
                ].join("\n"),
              ),
              render: {
                initial: (environment) => environment,
                // The baseline stays frozen for the epoch, so a change is stated once as an L4 notice
                // instead of rewriting L1 every step. The next compaction bakes it into the baseline.
                changed: (_previous, environment) => ["You are running in a new environment:", environment].join("\n"),
              },
            }),
            Instructions.make({
              key: Instructions.Key.make("memory/protocol"),
              // L1: how memory works is harness text, not a per-turn supply. It belongs in the frozen
              // baseline with the other kernel notes; the memory plugin used to push its own system
              // part on every step, which read as a runtime injection and re-declared the same bytes
              // each request. A plugin hook cannot carry it back with the same prehistory the rest of
              // the baseline has, so it lives here rather than behind Code Mode discovery.
              codec: Schema.toCodecJson(Schema.String),
              read: Effect.succeed("on"),
              render: {
                initial: () => PROTOCOL_SHORT,
                changed: () => PROTOCOL_SHORT,
              },
            }),
            Instructions.make({
              key: Instructions.Key.make("core/date"),
              codec: Schema.toCodecJson(Schema.String),
              read: Effect.map(DateTime.now, (date) => DateTime.formatIsoDate(date)),
              render: {
                initial: (date) => `Today's date: ${date}`,
                changed: (_previous, date) => `Today's date is now: ${date}`,
              },
            }),
          ]),
        ),
    })
  }),
)

export const node = makeLocationNode({ service: Service, layer, deps: [Global.node, Location.node] })
