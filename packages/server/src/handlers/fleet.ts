import { Fleet } from "../fleet/fleet.js"
import { ServiceUnavailableError } from "@vulkara/protocol/errors"
import { Session } from "@vulkara/kernel/session"
import { Effect } from "effect"
import { HttpApiSchema } from "effect/http-api"
import { missingSession } from "./session-error.js"

const failure = (error: Session.NotFoundError | Session.MessageDecodeError | Error) =>
  error instanceof Session.NotFoundError
    ? missingSession(error)
    : new ServiceUnavailableError({ message: error.message, service: "fleet" })

/** `fleet.*` in the `server.experimental` group: machines this server shares sessions with. */
export const makeFleet = Effect.gen(function* () {
  const fleet = yield* Fleet.Service

  return {
    status: () => fleet.status,
    setEnabled: (payload: { readonly enabled: boolean }) =>
      fleet.setEnabled(payload.enabled).pipe(Effect.map(() => HttpApiSchema.NoContent.make())),
    share: (payload: { readonly sessionID: Session.ID; readonly target: string }) =>
      fleet.share(payload).pipe(Effect.mapError(failure)),
  }
})
