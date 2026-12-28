// PMT ISSUE [261228]: 独立包测试改为使用 bun:test 的 test 直接运行，不再依赖 kernel 的 testEffect 辅助器。
import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { Database } from "@vulkara/kernel/database/database"
import { AppNodeBuilder } from "@vulkara/kernel/effect/app-node-builder"
// PMT ISSUE [261228]: 知识库测试随实现迁入 @vulkara/knowledge 包，改为引用新包导出的 Knowledge 节点。
import { Knowledge } from "../src/index.js"
import { Project } from "@vulkara/kernel/project"
import { LayerNode } from "@vulkara/util/effect/layer-node"

// PMT ISSUE [261228]: 直接构建数据库、项目与知识库节点的测试 Layer。
const layer = AppNodeBuilder.build(LayerNode.group([Database.node, Project.node, Knowledge.node]))

describe("Knowledge.sync", () => {
  // PMT ISSUE [261228]: 独立包测试直接以生成的 Layer 运行该用例。
  test("drops the discard once the same file is stored", () =>
    Effect.runPromise(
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
      }).pipe(Effect.scoped, Effect.provide(layer)),
    ),
  )
})
