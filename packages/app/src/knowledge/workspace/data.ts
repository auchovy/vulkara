import type { ExperimentalServerKnowledgeSearchOutput } from "@vulkara/client/promise"
import { usePlatform } from "@/runtime/platform/platform"
import { useServer } from "@/runtime/server/current"
import type { Knowledge } from "../model"
import { linkKnowledgeLibrary } from "../link"
import type { KnowledgeLibrary } from "../store"

export type SearchHit = ExperimentalServerKnowledgeSearchOutput[number]

/**
 * The server owns indexing, retrieval and the documents themselves; the desktop app keeps only the
 * list of what a library holds. A library is searchable by a project only after it is granted to
 * that project, and the server stores that grant per project, so the workspace reads and writes it
 * the same way instead of keeping a copy of its own.
 */
export function createWorkspaceData(knowledge: Knowledge) {
  const platform = usePlatform()
  const server = useServer()

  const projects = () => server.ctx.projects.list()
  const sdk = () => server.ctx.sdk
  const connected = () => sdk().connection.status() === "connected"

  /** Which projects may search one library. The server keys grants by project, so this asks once per project. */
  const grants = async (libraryID: string) => {
    const rows = await Promise.all(
      projects().map((project) =>
        sdk()
          .api.experimental["server.knowledge"]
          .assigned({ projectID: project.id })
          .then((list) => (list.some((library) => library.id === libraryID) ? project.id : undefined))
          .catch(() => undefined),
      ),
    )

    return new Set(rows.filter((id): id is string => id !== undefined))
  }

  /** Granting also copies the library to the server the first time; a copy that already exists is reused. */
  const grant = async (library: KnowledgeLibrary, projectID: string) => {
    await linkKnowledgeLibrary({ api: sdk().api, library, projectID })
  }

  const revoke = async (libraryID: string, projectID: string) => {
    await sdk().api.experimental["server.knowledge"].unassign({ projectID, libraryID })
  }

  /** The server owns the documents, so the workspace rereads them instead of a cached local list. */
  const refreshLibrary = () => knowledge.libraries.refresh()

  /** The server owns the library, so deleting it here deletes the only copy. */
  const removeLibrary = async (libraryID: string) => {
    await sdk().api.experimental["server.knowledge"].remove({ libraryID })
  }

  const removeDocuments = async (libraryID: string, paths: ReadonlyArray<string>) => {
    await sdk().api.experimental["server.knowledge"].documents({ libraryID, paths: [...paths] })
  }

  const search = async (query: string) => {
    if (!query.trim()) return []

    // The shelf lists every library, so the desk's own search covers all of them. Grants only bound
    // what an agent may retrieve; a person reading the desk already sees the whole shelf.
    return sdk().api.experimental["server.knowledge"].search({ query, limit: 30 })
  }

  /** Reads one document from the server, which holds the only copy of its text. */
  const readDocument = async (libraryID: string, path: string) => {
    const result = await sdk()
      .api.experimental["server.knowledge"]
      .document({ libraryID, path })
      .catch(() => undefined)

    return result?.text ?? ""
  }

  const exportText = async (libraryID: string, path: string, name: string) => {
    const save = platform.saveFile

    if (!save) return false
    const text = await readDocument(libraryID, path)

    return save({ defaultPath: name.endsWith(".md") ? name : `${name}.md` }, text)
  }

  const reveal = async (path: string, source: string) => {
    const revealPath = platform.revealPath

    if (!revealPath) return false

    return revealPath(source || path)
  }

  return {
    projects,
    connected,
    grants,
    grant,
    revoke,
    refreshLibrary,
    removeLibrary,
    removeDocuments,
    search,
    exportText,
    readDocument,
    reveal,
  }
}
