import { Project } from "@vulkara/schema/project"
import { AbsolutePath } from "@vulkara/schema/schema"
import { Schema, SchemaGetter, Struct } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api"
import { ProjectNotFoundError, InvalidRequestError } from "../errors.js"

const root = "/api/project"
const UpdatePayload = Schema.Struct(Struct.omit(Project.UpdateInput.fields, ["projectID"]))
const BooleanFromString = Schema.Literals(["true", "false"]).pipe(
  Schema.decodeTo(Schema.Boolean, {
    decode: SchemaGetter.transform((value) => value === "true"),
    encode: SchemaGetter.transform((value): "true" | "false" => (value ? "true" : "false")),
  }),
)

export const ProjectGroup = HttpApiGroup.make("server.project")
  .add(
    HttpApiEndpoint.get("project.list", root, {
      query: Schema.Struct({ archived: BooleanFromString.pipe(Schema.optional) }),
      success: Schema.Array(Project.Info),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "project.list",
        summary: "List projects",
        description: "List known projects. Archived projects are excluded unless archived=true.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.patch("project.update", `${root}/:projectID`, {
      params: { projectID: Project.ID },
      payload: UpdatePayload,
      success: Project.Info,
      error: [ProjectNotFoundError, InvalidRequestError],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "project.update",
        summary: "Update project",
        description: "Update the project canonical directory, display metadata, and workspace commands.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("experimental.project.create", "/api/experimental/project", {
      payload: Schema.Struct({ directory: AbsolutePath }),
      success: Project.Info,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "experimental.project.create",
        summary: "Create project",
        description:
          "Experimental: may change without compatibility guarantees. Registers a directory as a project. Resolving a directory never creates one.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.delete("project.remove", `${root}/:projectID`, {
      params: { projectID: Project.ID },
      success: HttpApiSchema.NoContent,
      error: ProjectNotFoundError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "project.remove",
        summary: "Delete project",
        description:
          "Delete a project and every session in it. Directories on disk are left untouched; resolving the directory again recreates the project.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.get("experimental.project.trashed", "/api/experimental/project/trashed", {
      success: Schema.Array(Project.Info),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "experimental.project.trashed",
        summary: "List trashed projects",
        description:
          "Experimental: may change without compatibility guarantees. List the projects waiting in the trash, most recently trashed first.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.delete("experimental.project.trash", "/api/experimental/project/:projectID", {
      params: { projectID: Project.ID },
      success: Project.Info,
      error: ProjectNotFoundError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "experimental.project.trash",
        summary: "Move project to trash",
        description:
          "Experimental: may change without compatibility guarantees. Move a project and its sessions to the trash, where restoring them, a permanent delete, or seven days ends it. Sessions still running stop.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("experimental.project.restore", "/api/experimental/project/:projectID/restore", {
      params: { projectID: Project.ID },
      success: Project.Info,
      error: ProjectNotFoundError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "experimental.project.restore",
        summary: "Restore project",
        description:
          "Experimental: may change without compatibility guarantees. Take a project and its sessions back out of the trash.",
      }),
    ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "project",
      description: "Project routes.",
    }),
  )
