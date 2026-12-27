import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { Database } from "@vulkara/kernel/database/database"
import { AppNodeBuilder } from "@vulkara/kernel/effect/app-node-builder"
import { Knowledge } from "@vulkara/kernel/knowledge"
import { Project } from "@vulkara/kernel/project"
import { LayerNode } from "@vulkara/util/effect/layer-node"
import { testEffect } from "./lib/effect"

const it = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node, Project.node, Knowledge.node])))

describe("Knowledge.sync", () => {
  it.effect("drops the discard once the same file is stored", () =>
    Effect.gen(function* () {
      const knowledge = yield* Knowledge.Service
      const library = yield* knowledge.create({ name: "账号" })
      const path = "/docs/账号.xlsx"
      const run = (input: {
        documents: ReadonlyArray<Parameters<Knowledge.Interface["sync"]>[1]["documents"][number]>
        discards: Parameters<Knowledge.Interface["sync"]>[1]["discards"]
      }) =>
        knowledge.sync(library.id, {
          name: library.name,
          sources: ["/docs"],
          stats: { scanned: 1, kept: input.documents.length, duplicates: 0, similar: 0, skipped: input.discards.length },
          ...input,
        })

      // The first run could not read the file, so the library remembers it as skipped.
      yield* run({ documents: [], discards: [{ reason: "empty", path, name: "账号.xlsx" }] })

      expect((yield* knowledge.discards(library.id)).map((row) => row.path)).toEqual([path])

      // A later run reads it fine; the document is in the library now, so it cannot stay skipped.
      yield* run({
        documents: [
          {
            path,
            name: "账号.xlsx",
            kind: "spreadsheet",
            size: 1024,
            root: "/docs",
            source: path,
            hash: "hash-1",
            signature: "0000000000000001",
            length: 12,
            text: "# 账号\n\n| 环境 |\n| --- |",
          },
        ],
        discards: [],
      })

      expect(yield* knowledge.discards(library.id)).toEqual([])
    }),
  )
})
