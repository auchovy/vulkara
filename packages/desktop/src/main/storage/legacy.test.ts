import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test"
import { mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { NodeFileSystem, NodePath } from "@effect/platform-node"
import { sql } from "drizzle-orm"
import { Effect, Layer } from "effect"
import { openDatabase } from "./database"
import { importLegacyStores } from "./legacy"

const now = new Date("2026-07-01T00:00:00.000Z")

const day = 24 * 60 * 60 * 1000

const roots: string[] = []

beforeEach(() => setSystemTime(now))

afterEach(() => {
  setSystemTime()

  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function tempRoot() {
  const root = mkdtempSync(path.join(tmpdir(), "vulkara-legacy-store-"))
  roots.push(root)

  return root
}

function writeStore(root: string, name: string, value: string, modified = now) {
  writeFileSync(path.join(root, name), value)
  utimesSync(path.join(root, name), modified, modified)
}

const listing = (root: string) => readdirSync(root).sort()

// The import marks each file it read in the `$legacy` namespace; the renderer's rows are everything else.
const rows = (db: ReturnType<typeof openDatabase>["db"]) =>
  db.all<{ name: string; key: string; value: string }>(
    sql`SELECT name, key, value FROM state WHERE name <> '$legacy' ORDER BY name, key`,
  )

const run = (db: ReturnType<typeof openDatabase>["db"], root: string) =>
  Effect.runPromise(
    importLegacyStores(db, root).pipe(Effect.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer))),
  )

describe("legacy store import", () => {
  test("copies every namespace into state and removes the files", async () => {
    const root = tempRoot()
    const database = openDatabase(":memory:")
    writeStore(root, "vulkara.global.dat", JSON.stringify({ model: "m", layout: { sidebar: 1 } }))
    writeStore(root, "vulkara.window.w1.dat", JSON.stringify({ tabs: "[]" }))
    writeStore(root, "vulkara.global.dat", JSON.stringify({ model: "n" }))
    writeStore(root, "default.dat", JSON.stringify({ "settings.v3": "{}" }))
    writeStore(root, "vulkara.settings", JSON.stringify({ keep: true }))
    writeStore(root, "unrelated.txt", "x")

    const result = await run(database.db, root)

    expect(result.imported).toBe(5)
    expect(rows(database.db)).toEqual([
      { name: "vulkara.global.dat", key: "model", value: "n" },
      { name: "default.dat", key: "settings.v3", value: "{}" },
      { name: "vulkara.global.dat", key: "layout", value: '{"sidebar":1}' },
      { name: "vulkara.global.dat", key: "model", value: "m" },
      { name: "vulkara.window.w1.dat", key: "tabs", value: "[]" },
    ])
    expect(listing(root)).toEqual(["vulkara.settings", "unrelated.txt"])
  })

  test("does not overwrite state that already exists", async () => {
    const root = tempRoot()
    const database = openDatabase(":memory:")
    database.db.run(sql`INSERT INTO state VALUES ('vulkara.global.dat', 'model', 'new', 0)`)
    writeStore(root, "vulkara.global.dat", JSON.stringify({ model: "old" }))

    await run(database.db, root)

    expect(rows(database.db)).toEqual([{ name: "vulkara.global.dat", key: "model", value: "new" }])
    expect(listing(root)).toEqual([])
  })

  test("a file whose removal failed is not imported again over a key the user deleted", async () => {
    const root = tempRoot()
    const database = openDatabase(":memory:")
    writeStore(root, "vulkara.global.dat", JSON.stringify({ model: "m" }))
    await run(database.db, root)
    database.db.run(sql`DELETE FROM state WHERE name = 'vulkara.global.dat' AND key = 'model'`)

    // The file survived the earlier removal, as it does while a scanner holds it.
    writeStore(root, "vulkara.global.dat", JSON.stringify({ model: "m" }))
    await run(database.db, root)

    expect(rows(database.db)).toEqual([])
    expect(listing(root)).toEqual([])
  })

  test("leaves unreadable files in place", async () => {
    const root = tempRoot()
    const database = openDatabase(":memory:")
    writeStore(root, "vulkara.global.dat", "{not json")
    writeStore(root, "vulkara.workspace.x.dat", JSON.stringify({ terminal: "{}" }))

    const result = await run(database.db, root)

    expect(result.imported).toBe(1)
    expect(listing(root)).toEqual(["vulkara.global.dat"])
  })

  test("applies draft retention: skips empty, stale, and excess draft files", async () => {
    const root = tempRoot()
    const database = openDatabase(":memory:")
    writeStore(root, "vulkara.draft.empty.dat", "{}")
    writeStore(
      root,
      "vulkara.draft.stale.dat",
      JSON.stringify({ "draft:prompt": "old" }),
      new Date(now.getTime() - 31 * day),
    )
    Array.from({ length: 102 }).forEach((_, index) =>
      writeStore(
        root,
        `vulkara.draft.${index}.dat`,
        JSON.stringify({ "draft:prompt": `${index}` }),
        new Date(now.getTime() - index * 1_000),
      ),
    )

    const result = await run(database.db, root)

    expect(result.imported).toBe(100)
    const names = rows(database.db).map((row) => row.name)
    expect(names).toContain("vulkara.draft.0.dat")
    expect(names).toContain("vulkara.draft.99.dat")
    expect(names).not.toContain("vulkara.draft.100.dat")
    expect(names).not.toContain("vulkara.draft.101.dat")
    expect(names).not.toContain("vulkara.draft.stale.dat")
    expect(names).not.toContain("vulkara.draft.empty.dat")
    expect(listing(root)).toEqual([])
  })
})
