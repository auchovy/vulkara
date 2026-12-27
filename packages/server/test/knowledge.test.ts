import path from "node:path"
import { expect } from "bun:test"
import { Vulkara } from "@vulkara/client"
import { Effect } from "effect"
import { tmpdirScoped } from "../../kernel/test/fixture/tmpdir"
import { it } from "../../kernel/test/lib/effect"
import { ServerFetch } from "../src/fetch"

const client = (handler: (request: Request) => Promise<Response>) =>
  Vulkara.make({
    baseUrl: "http://vulkara.local",
    fetch: Object.assign((input: string | URL | Request, init?: RequestInit) => handler(new Request(input, init)), {
      preconnect: fetch.preconnect,
    }),
  })

it.live("rejects assigning a library the server has no copy of and lists a synced library once assigned", () =>
  Effect.gen(function* () {
    const dir = (yield* tmpdirScoped("vulkara-knowledge-api-")).path
    const handler = yield* ServerFetch.make({
      app: { version: "test" },
      database: { path: path.join(dir, "vulkara.db") },
      config: { directory: dir, project: true, claude: false },
      models: { fetch: false },
      fs: { filewatcher: false },
    })
    const api = client(handler)
    const route = (method: string, path: string) =>
      handler(new Request(`http://vulkara.local${path}`, { method }))

    yield* Effect.promise(async () => {
      // A Session creates the Project that knowledge assignments hang off.
      const session = await api.session.create({ location: { directory: dir } })
      const projectID = session.projectID

      // project_knowledge's foreign key rejects a library the server has no copy of, which must read as a bad request.
      const missing = await route("PUT", `/api/experimental/knowledge/assigned/${projectID}/missing-library`)
      expect(missing.status).toBe(400)
      expect(await missing.json()).toMatchObject({
        _tag: "InvalidRequestError",
        kind: "knowledge",
        message: "Knowledge library not found: missing-library",
      })
      const unassigned = await route("DELETE", `/api/experimental/knowledge/assigned/${projectID}/missing-library`)
      expect(unassigned.status).toBe(400)

      // A library synced first has a server copy, so assigning it succeeds and the Project lists it.
      await api.experimental["server.knowledge"].sync({
        libraryID: "synced-library",
        name: "Synced",
        documents: [
          {
            path: "guide.md",
            name: "guide",
            kind: "document",
            size: 11,
            root: "",
            source: "/tmp/guide.md",
            hash: "guide-hash",
            signature: "0000000000000000",
            length: 11,
            text: "hello world",
          },
        ],
        sources: [],
        stats: { scanned: 1, kept: 1, duplicates: 0, similar: 0, skipped: 0 },
        discards: [],
      })
      const assigned = await route("PUT", `/api/experimental/knowledge/assigned/${projectID}/synced-library`)
      expect(assigned.status).toBe(204)
      expect(await api.experimental["server.knowledge"].assigned({ projectID })).toMatchObject([
        { id: "synced-library" },
      ])
    })
  }).pipe(Effect.scoped),
)

it.live("creates a library, lists documents, files and trashes them, and keeps import discards", () =>
  Effect.gen(function* () {
    const dir = (yield* tmpdirScoped("vulkara-knowledge-state-")).path
    const handler = yield* ServerFetch.make({
      app: { version: "test" },
      database: { path: path.join(dir, "vulkara.db") },
      config: { directory: dir, project: true, claude: false },
      models: { fetch: false },
      fs: { filewatcher: false },
    })
    const knowledge = client(handler).experimental["server.knowledge"]

    yield* Effect.promise(async () => {
      const created = await knowledge.create({ name: "Handbook", description: "Team docs" })
      expect(created).toMatchObject({
        name: "Handbook",
        description: "Team docs",
        status: "empty",
        favorite: false,
        folders: [],
        sources: [],
        stats: { scanned: 0, kept: 0, duplicates: 0, similar: 0, skipped: 0 },
      })

      await knowledge.sync({
        libraryID: created.id,
        name: "Handbook",
        documents: [
          {
            path: "guide.md",
            name: "guide",
            kind: "document",
            size: 5,
            root: "/docs",
            source: "/docs/guide.md",
            hash: "guide-hash",
            signature: "0000000000000000",
            length: 5,
            text: "alpha",
          },
        ],
        sources: ["/docs"],
        stats: { scanned: 2, kept: 1, duplicates: 1, similar: 0, skipped: 0 },
        discards: [{ reason: "duplicate", path: "/docs/copy.md", name: "copy", matched: "guide.md" }],
      })

      const synced = await knowledge.library({ libraryID: created.id })
      expect(synced).toMatchObject({
        documentCount: 1,
        sources: ["/docs"],
        stats: { scanned: 2, kept: 1, duplicates: 1, similar: 0, skipped: 0 },
      })

      await knowledge.update({ libraryID: created.id, favorite: true, opened: true })
      const pinned = await knowledge.library({ libraryID: created.id })
      expect(pinned.favorite).toBe(true)
      expect(pinned.openedAt).toBeDefined()

      const listed = await knowledge["document-list"]({ libraryID: created.id })
      expect(listed).toMatchObject([
        { path: "guide.md", root: "/docs", source: "/docs/guide.md", favorite: false },
      ])
      expect(listed[0]!.deletedAt).toBeUndefined()

      await knowledge["patch-documents"]({
        libraryID: created.id,
        paths: ["guide.md"],
        favorite: true,
        folder: "Guides",
        flag: "noise",
      })
      const patched = await knowledge["document-list"]({ libraryID: created.id })
      expect(patched[0]).toMatchObject({ favorite: true, folder: "Guides", flag: "noise" })

      await knowledge["patch-documents"]({ libraryID: created.id, paths: ["guide.md"], deleted: true })
      expect((await knowledge["document-list"]({ libraryID: created.id }))[0]!.deletedAt).toBeDefined()

      await knowledge["patch-documents"]({ libraryID: created.id, paths: ["guide.md"], deleted: false, flag: null })
      const restored = (await knowledge["document-list"]({ libraryID: created.id }))[0]!
      expect(restored.deletedAt).toBeUndefined()
      expect(restored.flag).toBeUndefined()

      await knowledge["add-folder"]({ libraryID: created.id, path: "Guides" })
      expect((await knowledge.library({ libraryID: created.id })).folders).toEqual(["Guides"])
      await knowledge["remove-folder"]({ libraryID: created.id, path: "Guides" })
      expect((await knowledge.library({ libraryID: created.id })).folders).toEqual([])

      expect(await knowledge.discards({ libraryID: created.id })).toMatchObject([
        { reason: "duplicate", path: "/docs/copy.md", name: "copy", matched: "guide.md" },
      ])
    })
  }).pipe(Effect.scoped),
)

it.live("keeps document text on the server, merges a re-upload, and drops removed documents", () =>
  Effect.gen(function* () {
    const dir = (yield* tmpdirScoped("vulkara-knowledge-documents-")).path
    const handler = yield* ServerFetch.make({
      app: { version: "test" },
      database: { path: path.join(dir, "vulkara.db") },
      config: { directory: dir, project: true, claude: false },
      models: { fetch: false },
      fs: { filewatcher: false },
    })
    const api = client(handler)
    const knowledge = api.experimental["server.knowledge"]

    yield* Effect.promise(async () => {
      const document = (path: string) => knowledge.document({ libraryID: "library-1", path })

      await knowledge.sync({
        libraryID: "library-1",
        name: "Handbook",
        documents: [
          {
            path: "a.md",
            name: "a",
            kind: "document",
            size: 5,
            root: "",
            source: "/tmp/a.md",
            hash: "a1",
            signature: "0000000000000000",
            length: 5,
            text: "alpha",
          },
          {
            path: "b.md",
            name: "b",
            kind: "document",
            size: 4,
            root: "",
            source: "/tmp/b.md",
            hash: "b1",
            signature: "0000000000000000",
            length: 4,
            text: "beta",
          },
        ],
        sources: [],
        stats: { scanned: 2, kept: 2, duplicates: 0, similar: 0, skipped: 0 },
        discards: [],
      })

      // The server is the only place the text lives, so a preview reads it back from here.
      expect(await document("a.md")).toEqual({ text: "alpha" })

      // A re-upload of one changed document merges: the untouched one keeps its text and slices.
      await knowledge.sync({
        libraryID: "library-1",
        name: "Handbook",
        documents: [
          {
            path: "b.md",
            name: "b",
            kind: "document",
            size: 5,
            root: "",
            source: "/tmp/b.md",
            hash: "b2",
            signature: "0000000000000000",
            length: 5,
            text: "beta2",
          },
        ],
        sources: [],
        stats: { scanned: 1, kept: 1, duplicates: 0, similar: 0, skipped: 0 },
        discards: [],
      })
      expect(await document("a.md")).toEqual({ text: "alpha" })
      expect(await document("b.md")).toEqual({ text: "beta2" })

      await knowledge.documents({ libraryID: "library-1", paths: ["a.md"] })
      expect(await document("a.md")).toEqual({ text: "" })
      expect((await knowledge.list())[0]).toMatchObject({ id: "library-1", documentCount: 1 })

      // Reindexing is the server's own job now that it owns the text.
      await knowledge.index({ libraryID: "library-1" })
    })
  }).pipe(Effect.scoped),
)
