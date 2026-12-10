import { Schema } from "effect"
import { Rpc, RpcGroup } from "effect/rpc"

/**
 * What the renderer shows about the release this build can move to. `idle` covers "nothing newer" and "no store
 * reachable"; only `available` and the two download states put a control on screen.
 */
export const UpdateState = Schema.Struct({
  status: Schema.Literals(["idle", "available", "downloading", "ready", "error"]),
  version: Schema.optional(Schema.String),
  /** Whole percent, 0-100. Absent until the download reports a length it can measure against. */
  percent: Schema.optional(Schema.Number),
  error: Schema.optional(Schema.String),
})

export type UpdateState = Schema.Schema.Type<typeof UpdateState>

/** Re-reads the store; answers the state it settled on. */
export const UpdateCheck = Rpc.make("UpdateCheck", { success: UpdateState })

/** Downloads the installer this build is offered, streaming progress into the state. */
export const UpdateDownload = Rpc.make("UpdateDownload", { success: UpdateState })

/** Hands a finished download to the system installer. */
export const UpdateOpen = Rpc.make("UpdateOpen", { success: Schema.Boolean })

export const UpdateRpcs = RpcGroup.make(UpdateCheck, UpdateDownload, UpdateOpen)
