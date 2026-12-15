import { afterEach, describe, expect, test } from "bun:test"
import { NodeFileSystem, NodePath } from "@effect/platform-node"
import { Effect, FileSystem, Layer, Path } from "effect"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { openDatabase } from "../storage/database"
import { createKnowledgeRecords } from "./records"
import { createKnowledge, type LibraryChange } from "./service"

const scanLayer = Layer.merge(NodeFileSystem.layer, NodePath.layer)

const worlds: Array<Awaited<ReturnType<typeof world>>> = []

async function world() {
  const root = await mkdtemp(path.join(tmpdir(), "vulkara-knowledge-"))
  const docs = path.join(root, "docs")
  await mkdir(docs)
  const database = openDatabase(path.join(root, "test.sqlite"))
  const changes: Array<LibraryChange> = []
  const knowledge = createKnowledge(database.db, (change) => changes.push(change))
  const records = createKnowledgeRecords(database.db)
  let databaseClosed = false

  const run = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>) =>
    Effect.runPromise(effect.pipe(Effect.provide(scanLayer)))

  return {
    root,
    docs,
    database,
    records,
    knowledge,
    changes,
    run,
    closeDatabase() {
      if (databaseClosed) return
      databaseClosed = true
      database.close()
    },
    async close() {
      await knowledge.close()
      this.closeDatabase()
      await rm(root, { recursive: true, force: true })
    },
  }
}

async function openWorld() {
  const created = await world()
  worlds.push(created)

  return created
}

async function waitFor(condition: () => boolean, timeout = 4_000) {
  const deadline = Date.now() + timeout

  while (!condition() && Date.now() < deadline) await Bun.sleep(50)
}

afterEach(async () => {
  for (const item of worlds.splice(0)) await item.close()
})

describe("knowledge watcher lifecycle", () => {
  test("publishes changes from watched roots and close cancels pending scans and watchers", async () => {
    const env = await openWorld()
    const first = path.join(env.docs, "first.md")
    await writeFile(first, "# first\n")

    await env.run(env.knowledge.importPaths({ libraryID: "lib", paths: [env.docs], known: [] }))
    await env.run(env.knowledge.markSynced("lib", [first]))

    await writeFile(path.join(env.docs, "second.md"), "# second\n")
    await waitFor(() => env.changes.length > 0)
    expect(env.changes).toHaveLength(1)
    expect(env.changes[0].documents.map((document) => document.source)).toEqual([
      path.join(env.docs, "second.md"),
    ])

    // 先让一次变更进入防抖定时器，再关闭服务；定时器必须被取消，不能在关闭后扫描并发布。
    await writeFile(path.join(env.docs, "third.md"), "# third\n")
    await Bun.sleep(400)
    await env.knowledge.close()
    await env.knowledge.close()
    // 保持数据库打开，旧实现里残留的定时器会真的扫描并发布，从而让断言失败。
    await Bun.sleep(1_600)
    expect(env.changes).toHaveLength(1)

    // 关闭后监视器也要真正释放，后续写入不能再触发监听。
    await writeFile(path.join(env.docs, "fourth.md"), "# fourth\n")
    await Bun.sleep(1_600)
    expect(env.changes).toHaveLength(1)
  }, 15_000)

  test("forget prunes unwatched roots and stops pending scans for a library with no remaining documents", async () => {
    const env = await openWorld()
    const source = path.join(env.docs, "note.md")
    await writeFile(source, "# note\n")
    await env.run(env.knowledge.importPaths({ libraryID: "lib", paths: [env.docs], known: [] }))

    // 触发一个待执行的扫描，再立即移出库内唯一的文档。
    await writeFile(path.join(env.docs, "pending.md"), "# pending\n")
    await Bun.sleep(400)
    await env.run(env.knowledge.forget("lib", ["docs/note.md"]))

    expect(env.records.roots("lib")).toEqual([])
    expect(env.records.libraries()).toEqual([])

    await Bun.sleep(1_600)
    expect(env.changes).toEqual([])
  }, 15_000)
})
