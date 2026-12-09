import type { ServerApi } from "@/runtime/server/api"
import type { KnowledgeLibrary } from "./store"

/**
 * Importing already put the library's documents on the server, so linking only assigns it: the
 * server owns the copy and its index, and a Project only decides who may search it.
 */
export async function linkKnowledgeLibrary(input: {
  api: ServerApi
  library: KnowledgeLibrary
  projectID: string
}) {
  await input.api.experimental["server.knowledge"].assign({
    projectID: input.projectID,
    libraryID: input.library.id,
  })
}
