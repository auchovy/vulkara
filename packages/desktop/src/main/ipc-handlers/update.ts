import { Effect } from "effect"
import { UpdateRpcs } from "../../shared/ipc-rpc"
import { check, download, open } from "../update"

export const updateHandlers = UpdateRpcs.toLayer(
  Effect.gen(function* () {
    return UpdateRpcs.of({
      UpdateCheck: () => Effect.promise(() => check()),
      UpdateDownload: () => Effect.promise(() => download()),
      UpdateOpen: () => Effect.promise(() => open()),
    })
  }),
)
