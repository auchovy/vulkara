// PMT ISSUE [261228]: 知识库服务已迁至独立 @vulkara/knowledge 包，handler 改为从新包引入。
import { Knowledge } from "@vulkara/knowledge"
import { InvalidRequestError } from "@vulkara/protocol/errors"
import { HttpApiBuilder } from "effect/http-api"
import { Effect } from "effect"
import { Api } from "../api"

// A Project can only search a library the server has a copy of; the desktop app's stale assignment is a bad request.
const missingLibrary = (error: Knowledge.LibraryNotFoundError) =>
  Effect.fail(new InvalidRequestError({ message: error.message, kind: "knowledge" }))

export const KnowledgeHandler = HttpApiBuilder.group(Api, "server.knowledge", (handlers) =>
  handlers
    .handle("knowledge.list", () => Knowledge.Service.use((knowledge) => knowledge.list()))
    .handle("knowledge.create", (ctx) =>
      Knowledge.Service.use((knowledge) => knowledge.create(ctx.payload)),
    )
    .handle("knowledge.library", (ctx) =>
      Knowledge.Service.use((knowledge) =>
        knowledge.info(ctx.params.libraryID).pipe(Effect.catchTag("Knowledge.LibraryNotFoundError", missingLibrary)),
      ),
    )
    .handle("knowledge.update", (ctx) =>
      Knowledge.Service.use((knowledge) =>
        knowledge
          .update(ctx.params.libraryID, ctx.payload)
          .pipe(Effect.catchTag("Knowledge.LibraryNotFoundError", missingLibrary)),
      ),
    )
    .handle("knowledge.document-list", (ctx) =>
      Knowledge.Service.use((knowledge) =>
        knowledge
          .documents(ctx.params.libraryID)
          .pipe(Effect.catchTag("Knowledge.LibraryNotFoundError", missingLibrary)),
      ),
    )
    .handle("knowledge.patch-documents", (ctx) =>
      Knowledge.Service.use((knowledge) => knowledge.patchDocuments(ctx.params.libraryID, ctx.payload)),
    )
    .handle("knowledge.discards", (ctx) =>
      Knowledge.Service.use((knowledge) =>
        knowledge
          .discards(ctx.params.libraryID)
          .pipe(Effect.catchTag("Knowledge.LibraryNotFoundError", missingLibrary)),
      ),
    )
    .handle("knowledge.add-folder", (ctx) =>
      Knowledge.Service.use((knowledge) =>
        knowledge
          .addFolder(ctx.params.libraryID, ctx.payload.path)
          .pipe(Effect.catchTag("Knowledge.LibraryNotFoundError", missingLibrary)),
      ),
    )
    .handle("knowledge.remove-folder", (ctx) =>
      Knowledge.Service.use((knowledge) =>
        knowledge
          .removeFolder(ctx.params.libraryID, ctx.payload.path)
          .pipe(Effect.catchTag("Knowledge.LibraryNotFoundError", missingLibrary)),
      ),
    )
    .handle("knowledge.sync", (ctx) =>
      Knowledge.Service.use((knowledge) => knowledge.sync(ctx.params.libraryID, ctx.payload)),
    )
    .handle("knowledge.remove", (ctx) =>
      Knowledge.Service.use((knowledge) => knowledge.remove(ctx.params.libraryID)),
    )
    .handle("knowledge.document", (ctx) =>
      Knowledge.Service.use((knowledge) =>
        knowledge.read(ctx.query.libraryID, ctx.query.path).pipe(Effect.map((text) => ({ text }))),
      ),
    )
    .handle("knowledge.documents", (ctx) =>
      Knowledge.Service.use((knowledge) => knowledge.removeDocuments(ctx.query.libraryID, ctx.payload.paths)),
    )
    .handle("knowledge.index", (ctx) =>
      Knowledge.Service.use((knowledge) => knowledge.reindex(ctx.params.libraryID)),
    )
    .handle("knowledge.assigned", (ctx) =>
      Knowledge.Service.use((knowledge) => knowledge.assigned(ctx.params.projectID)),
    )
    .handle("knowledge.search", (ctx) =>
      Knowledge.Service.use((knowledge) =>
        knowledge.search({ query: ctx.query.query, projectID: ctx.query.projectID, limit: ctx.query.limit }),
      ),
    )
    .handle("knowledge.assign", (ctx) =>
      Knowledge.Service.use((knowledge) =>
        knowledge
          .assign({ projectID: ctx.params.projectID, libraryID: ctx.params.libraryID })
          .pipe(Effect.catchTag("Knowledge.LibraryNotFoundError", missingLibrary)),
      ),
    )
    .handle("knowledge.unassign", (ctx) =>
      Knowledge.Service.use((knowledge) =>
        knowledge
          .unassign({ projectID: ctx.params.projectID, libraryID: ctx.params.libraryID })
          .pipe(Effect.catchTag("Knowledge.LibraryNotFoundError", missingLibrary)),
      ),
    ),
)
