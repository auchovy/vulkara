import { Project } from "@vulkara/core/project"
import { Session } from "@vulkara/core/session"
import { SessionExecution } from "@vulkara/core/session/execution"
import { Effect } from "effect"
import { HttpApiBuilder, HttpApiSchema } from "effect/http-api"
import { Api } from "../api"
import { ProjectNotFoundError, InvalidRequestError } from "@vulkara/protocol/errors"

function missingProject(projectID: Project.ID) {
  return new ProjectNotFoundError({ projectID, message: `Project not found: ${projectID}` })
}

export const ProjectHandler = HttpApiBuilder.group(Api, "server.project", (handlers) =>
  Effect.gen(function* () {
    const project = yield* Project.Service
    const session = yield* Session.Service
    const execution = yield* SessionExecution.Service

    // Session.remove first, so a running turn is interrupted and clients see session.deleted; the project row's
    // cascade then sweeps anything the list did not reach.
    const removeSessions = (projectID: Project.ID): Effect.Effect<void> =>
      session.list({ project: projectID, limit: 200 }).pipe(
        Effect.orDie,
        Effect.flatMap((page) => {
          if (page.data.length === 0) return Effect.void

          return Effect.forEach(
            page.data,
            (item) => session.remove(item.id).pipe(Effect.catchTag("Session.NotFoundError", () => Effect.void)),
            { concurrency: 1, discard: true },
          ).pipe(Effect.flatMap(() => removeSessions(projectID)))
        }),
      )

    return handlers
      .handle("project.list", (ctx) => project.list(ctx.query))
      .handle("experimental.project.create", (ctx) =>
        project.create(ctx.payload.directory).pipe(
          Effect.flatMap((resolved) => project.get(resolved.id)),
          Effect.flatMap((info) => (info ? Effect.succeed(info) : Effect.die("created project missing"))),
        ),
      )
      .handle("project.update", (ctx) =>
        project.update({ ...ctx.payload, projectID: ctx.params.projectID }).pipe(
          Effect.mapError((error) =>
            error._tag === "Project.InvalidDirectoryError"
              ? new InvalidRequestError({
                  message: error.directory
                    ? `Directory not found: ${error.directory}`
                    : "A project needs a folder",
                  field: "canonical",
                })
              : new ProjectNotFoundError({
                  projectID: ctx.params.projectID,
                  message: `Project not found: ${ctx.params.projectID}`,
                }),
          ),
        ),
      )
      .handle(
        "project.remove",
        Effect.fn(function* (ctx) {
          const projectID = ctx.params.projectID
          const existing = yield* project.get(projectID)

          if (!existing) return yield* missingProject(projectID)

          yield* removeSessions(projectID)
          yield* project.remove(projectID).pipe(Effect.mapError(() => missingProject(projectID)))

          return HttpApiSchema.NoContent.make()
        }),
      )
      .handle("experimental.project.trashed", () => project.list({ trashed: true }))
      .handle(
        "experimental.project.trash",
        Effect.fn(function* (ctx) {
          const projectID = ctx.params.projectID
          const existing = yield* project.get(projectID)

          if (!existing) return yield* missingProject(projectID)

          // The project leaves every list, so work the user can no longer see stops here instead of running unseen
          // until the retention window deletes the rows under it.
          const active = yield* execution.active
          yield* Effect.forEach(
            active,
            (sessionID) =>
              session.get(sessionID).pipe(
                Effect.orElseSucceed(() => undefined),
                Effect.flatMap((info) =>
                  info?.projectID === projectID ? execution.interrupt(sessionID) : Effect.void,
                ),
              ),
            { concurrency: 8, discard: true },
          )

          return yield* project.trash(projectID).pipe(Effect.mapError(() => missingProject(projectID)))
        }),
      )
      .handle(
        "experimental.project.restore",
        (ctx) =>
          project
            .restore(ctx.params.projectID)
            .pipe(Effect.mapError(() => missingProject(ctx.params.projectID))),
      )
  }),
)
