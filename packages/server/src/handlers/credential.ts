import { Credential } from "@vulkara/kernel/credential"
import { FileSystem } from "@vulkara/kernel/filesystem"
import { Location } from "@vulkara/kernel/location"
import { LocationServiceMap } from "@vulkara/kernel/location-services"
import { AbsolutePath } from "@vulkara/kernel/schema"
import { ConflictError } from "@vulkara/protocol/errors"
import { Global } from "@vulkara/util/global"
import { Effect } from "effect"
import { HttpApiBuilder, HttpApiSchema } from "effect/http-api"
import { Api } from "../api"
import { requireConnectable } from "./integration"

export const CredentialHandler = HttpApiBuilder.group(Api, "server.credential", (handlers) =>
  Effect.gen(function* () {
    const global = yield* Global.Service
    const locations = yield* LocationServiceMap.Service
    // Credentials are global, so `integration.connect` is read from the global config Location, which carries managed
    // policy, the Console document, and user config.
    const services = locations.get(Location.Ref.make({ directory: AbsolutePath.make(global.config) }))
    return handlers
      .handle(
        "credential.list",
        Effect.fn(function* () {
          const credential = yield* Credential.Service
          const rows = yield* credential.all()
          return { data: entries(rows, yield* selectedIDs(credential, rows)) }
        }),
      )
      .handle(
        "credential.create",
        Effect.fn(function* (ctx) {
          yield* requireConnectable(ctx.payload.integrationID).pipe(
            Effect.provide(services),
            // The global config directory always exists.
            Effect.catchIf((error) => error instanceof FileSystem.DirectoryNotFoundError, Effect.die),
          )
          const credential = yield* Credential.Service
          if (ctx.payload.id && (yield* credential.get(ctx.payload.id)))
            return yield* new ConflictError({
              resource: ctx.payload.id,
              message: `Credential already exists: ${ctx.payload.id}`,
            })
          const created = yield* credential.create(ctx.payload)
          const rows = yield* credential.list(created.integrationID)
          const entry = entries(rows, yield* selectedIDs(credential, rows)).find((item) => item.id === created.id)
          return { data: entry ?? { ...created, active: false } }
        }),
      )
      .handle(
        "credential.update",
        Effect.fn(function* (ctx) {
          const credential = yield* Credential.Service
          yield* credential.update(ctx.params.credentialID, { label: ctx.payload.label })
          return HttpApiSchema.NoContent.make()
        }),
      )
      .handle(
        "credential.activate",
        Effect.fn(function* (ctx) {
          const credential = yield* Credential.Service
          yield* credential.activate(ctx.params.credentialID)
          return HttpApiSchema.NoContent.make()
        }),
      )
      .handle(
        "credential.remove",
        Effect.fn(function* (ctx) {
          const credential = yield* Credential.Service
          yield* credential.remove(ctx.params.credentialID)
          return HttpApiSchema.NoContent.make()
        }),
      )
  }),
)

// Listings keep creation order, which never moves a row when another credential is selected.
function entries(
  credentials: readonly Credential.Info[],
  selected: ReadonlyMap<Credential.Info["integrationID"], Credential.ID | undefined>,
) {
  return credentials.map((item) => ({
    id: item.id,
    integrationID: item.integrationID,
    label: item.label,
    active: selected.get(item.integrationID) === item.id,
    value: item.value,
  }))
}

function selectedIDs(credential: Credential.Interface, credentials: readonly Credential.Info[]) {
  return Effect.forEach(
    [...new Set(credentials.map((item) => item.integrationID))],
    (integrationID) => credential.selected(integrationID).pipe(Effect.map((row) => [integrationID, row?.id] as const)),
    { concurrency: "unbounded" },
  ).pipe(Effect.map((pairs) => new Map(pairs)))
}
