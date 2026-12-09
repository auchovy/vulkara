import { Knowledge } from "@vulkara/schema/knowledge"
import { Project } from "@vulkara/schema/project"
import { optional } from "@vulkara/schema/schema"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api"
import { InvalidRequestError } from "../errors.js"

const root = "/api/experimental/knowledge"
const EXPERIMENTAL = "Experimental: may change without compatibility guarantees."
const annotations = (identifier: string, summary: string, description: string) =>
  OpenApi.annotations({
    identifier: `experimental.knowledge.${identifier}`,
    summary,
    description: `${description} ${EXPERIMENTAL}`,
    // The routes share the `server.experimental` group with the persistent PTY prototype; tag them on their own.
    transform: (operation) => ({ ...operation, tags: ["experimental"] }),
  })

const libraryParams = { libraryID: Schema.String }
const assignedParams = { projectID: Project.ID, libraryID: Schema.String }

/**
 * The server copy of each knowledge library. The desktop app owns the documents and pushes their text here; indexing
 * and retrieval stay on the server.
 */
export const KnowledgeGroup = HttpApiGroup.make("server.knowledge")
  .add(
    HttpApiEndpoint.get("knowledge.list", root, {
      success: Schema.Array(Knowledge.Info),
    })
      .annotateMerge(
      annotations(
        "list",
        "List knowledge libraries",
        "List every knowledge library this server has a copy of, with its index status. `embeddedChunkCount` reports how many slices carry a vector; below `chunkCount`, search is running on keywords for the rest.",
      ),
    ),
  )
  .add(
    HttpApiEndpoint.post("knowledge.create", root, {
      payload: Knowledge.CreateInput,
      success: Knowledge.Info,
    })
      .annotateMerge(
      annotations(
        "create",
        "Create knowledge library",
        "Create an empty library the server owns. The server assigns the id, so the desktop app holds no library record of its own.",
      ),
    ),
  )
  .add(
    HttpApiEndpoint.get("knowledge.library", `${root}/library/:libraryID`, {
      params: libraryParams,
      success: Knowledge.Info,
      error: [InvalidRequestError],
    })
      .annotateMerge(
      annotations(
        "library",
        "Read knowledge library",
        "One library with its index status, totals, folders and sources.",
      ),
    ),
  )
  .add(
    HttpApiEndpoint.patch("knowledge.update", `${root}/:libraryID`, {
      params: libraryParams,
      payload: Knowledge.UpdateInput,
      success: Knowledge.Info,
      error: [InvalidRequestError],
    })
      .annotateMerge(
      annotations(
        "update",
        "Update knowledge library",
        "Rename a library, edit its description, pin it, or record that it was opened. `null` clears a field; an omitted field is left alone.",
      ),
    ),
  )
  .add(
    HttpApiEndpoint.get("knowledge.document-list", `${root}/:libraryID/document-list`, {
      params: libraryParams,
      success: Schema.Array(Knowledge.DocumentInfo),
      error: [InvalidRequestError],
    })
      .annotateMerge(
      annotations(
        "document-list",
        "List knowledge documents",
        "Everything a library holds, as list entries. The text stays on the server and is read one document at a time.",
      ),
    ),
  )
  .add(
    HttpApiEndpoint.patch("knowledge.patch-documents", `${root}/:libraryID/document-patch`, {
      params: libraryParams,
      payload: Knowledge.DocumentPatch,
      success: HttpApiSchema.NoContent,
      error: [InvalidRequestError],
    })
      .annotateMerge(
      annotations(
        "patch-documents",
        "Update knowledge documents",
        "Apply one change to the listed documents: file them into a folder, rename them, pin them, move them to the trash or restore them, or set and clear an import flag.",
      ),
    ),
  )
  .add(
    HttpApiEndpoint.get("knowledge.discards", `${root}/:libraryID/discards`, {
      params: libraryParams,
      success: Schema.Array(Knowledge.Discard),
      error: [InvalidRequestError],
    })
      .annotateMerge(
      annotations(
        "discards",
        "List knowledge discards",
        "Every file an import left out, with the rule that dropped it or the document it matched.",
      ),
    ),
  )
  .add(
    HttpApiEndpoint.post("knowledge.add-folder", `${root}/:libraryID/folders`, {
      params: libraryParams,
      payload: Knowledge.FolderInput,
      success: HttpApiSchema.NoContent,
      error: [InvalidRequestError],
    })
      .annotateMerge(
      annotations("add-folder", "Create knowledge folder", "Add a folder the user files documents into."),
    ),
  )
  .add(
    HttpApiEndpoint.delete("knowledge.remove-folder", `${root}/:libraryID/folders`, {
      params: libraryParams,
      payload: Knowledge.FolderInput,
      success: HttpApiSchema.NoContent,
      error: [InvalidRequestError],
    })
      .annotateMerge(
      annotations("remove-folder", "Remove knowledge folder", "Remove a folder the user created. The documents stay."),
    ),
  )
  .add(
    HttpApiEndpoint.put("knowledge.sync", `${root}/:libraryID`, {
      params: libraryParams,
      payload: Knowledge.SyncInput,
      success: Knowledge.Info,
    })
      .annotateMerge(
      annotations(
        "sync",
        "Sync knowledge library",
        "Replace a library's stored documents with the text the desktop app just read. Unchanged content keeps the current index; changed content rebuilds it in the background. Indexing reports `failed` when a configured embedding runtime cannot be reached.",
      ),
    ),
  )
  .add(
    HttpApiEndpoint.get("knowledge.document", `${root}/document`, {
      query: { libraryID: Schema.String, path: Schema.String },
      success: Schema.Struct({ text: Schema.String }),
    })
      .annotateMerge(
        annotations(
          "document",
          "Read a knowledge document",
          "Return the stored text of one document, so the desktop app can preview or export it without a local copy.",
        ),
      ),
  )
  .add(
    HttpApiEndpoint.delete("knowledge.documents", `${root}/documents`, {
      query: { libraryID: Schema.String },
      payload: Schema.Struct({ paths: Schema.Array(Schema.String) }),
      success: HttpApiSchema.NoContent,
    })
      .annotateMerge(
        annotations(
          "documents",
          "Remove knowledge documents",
          "Delete documents and their indexed slices from a library. The library itself stays.",
        ),
      ),
  )
  .add(
    HttpApiEndpoint.post("knowledge.index", `${root}/:libraryID/index`, {
      params: libraryParams,
      success: HttpApiSchema.NoContent,
    })
      .annotateMerge(
        annotations(
          "index",
          "Reindex knowledge library",
          "Rebuild a library's index on the server: embed slices that are still missing a vector.",
        ),
      ),
  )
  .add(
    HttpApiEndpoint.delete("knowledge.remove", `${root}/:libraryID`, {
      params: libraryParams,
      success: HttpApiSchema.NoContent,
    })
      .annotateMerge(
      annotations(
        "remove",
        "Remove knowledge library",
        "Delete the server copy of a library, including its documents, chunks, and assignments.",
      ),
    ),
  )
  .add(
    HttpApiEndpoint.get("knowledge.search", `${root}/search`, {
      query: {
        query: Schema.String,
        projectID: optional(Project.ID),
        limit: optional(Schema.NumberFromString),
      },
      success: Schema.Array(Knowledge.SearchHit),
    })
      .annotateMerge(
      annotations(
        "search",
        "Search knowledge",
        "Find the indexed passages that best match a query, best first. Pass a Project to search only the libraries assigned to it; omit it to search every library on the server.",
      ),
    ),
  )
  .add(
    HttpApiEndpoint.get("knowledge.assigned", `${root}/assigned/:projectID`, {
      params: { projectID: Project.ID },
      success: Schema.Array(Knowledge.Info),
    })
      .annotateMerge(
      annotations(
        "assigned",
        "List assigned knowledge libraries",
        "List the knowledge libraries a Project's sessions may search.",
      ),
    ),
  )
  .add(
    HttpApiEndpoint.put("knowledge.assign", `${root}/assigned/:projectID/:libraryID`, {
      params: assignedParams,
      success: HttpApiSchema.NoContent,
      error: [InvalidRequestError],
    })
      .annotateMerge(
      annotations(
        "assign",
        "Assign knowledge library",
        "Let a Project search a library. The first assignment indexes any slices that are still missing a vector.",
      ),
    ),
  )
  .add(
    HttpApiEndpoint.delete("knowledge.unassign", `${root}/assigned/:projectID/:libraryID`, {
      params: assignedParams,
      success: HttpApiSchema.NoContent,
      error: [InvalidRequestError],
    })
      .annotateMerge(
      annotations(
        "unassign",
        "Unassign knowledge library",
        "Stop a Project from searching a library. The server copy and its index stay.",
      ),
    ),
  )
