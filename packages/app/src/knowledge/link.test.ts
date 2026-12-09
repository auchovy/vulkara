import { expect, test } from "bun:test"
import type { ServerApi } from "@/runtime/server/api"
import type { KnowledgeLibrary } from "./store"
import { linkKnowledgeLibrary } from "./link"

const library: KnowledgeLibrary = {
  id: "library-1",
  name: "Handbook",
  createdAt: 0,
  files: [
    {
      path: "handbook.md",
      name: "handbook.md",
      size: 18,
      kind: "text",
      root: "",
      source: "/tmp/handbook.md",
      hash: "hash",
      signature: "0000000000000000",
      length: 18,
      favorite: false,
      updatedAt: 0,
    },
  ],
  sources: [],
  stats: { scanned: 0, kept: 0, duplicates: 0, similar: 0, skipped: 0 },
  discards: [],
  flags: [],
  favorite: false,
  updatedAt: 0,
  folders: [],
  index: { status: "empty", embedded: 0, chunks: 0 },
}

/** Records each server call in order, so a test can assert what ran and what did not. */
function fakeServer(calls: string[]) {
  const knowledge = {
    assign: async () => {
      calls.push("assign")

      return { projectID: "project-1", libraryID: library.id }
    },
  }

  // SAFETY: linkKnowledgeLibrary only reaches assign, implemented above.
  return { api: { experimental: { "server.knowledge": knowledge } } as unknown as ServerApi }
}

test("assigns a library the import already uploaded", async () => {
  const calls: string[] = []
  const { api } = fakeServer(calls)

  await linkKnowledgeLibrary({ api, library, projectID: "project-1" })

  expect(calls).toEqual(["assign"])
})
