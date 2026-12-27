import { describe, expect } from "bun:test"
import { sql } from "drizzle-orm"
import { Effect } from "effect"
import { Bus } from "@vulkara/kernel/bus"
import { Database } from "@vulkara/kernel/database/database"
import { migrations } from "@vulkara/kernel/database/migration.gen"
import { AppNodeBuilder } from "@vulkara/kernel/effect/app-node-builder"
import { Project } from "@vulkara/kernel/project"
import { ProjectTable } from "@vulkara/kernel/project/sql"
import { AbsolutePath } from "@vulkara/kernel/schema"
import { SessionSchema } from "@vulkara/kernel/session/schema"
import { SessionTable } from "@vulkara/kernel/session/sql"
import { Global } from "@vulkara/util/global"
import { LayerNode } from "@vulkara/util/effect/layer-node"
import { testEffect } from "./lib/effect"

const it = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node, Bus.node, Global.node])))

const LONG = "mem_23007a67-a16c-44e2-82c4-8a0cb657b379"
const SHORT = "mem_23007a67"
const REVISED = "mem_a55fa7a0-94e7-464c-b9f0-62b1644715a2"

describe("short_memory_ids migration", () => {
  it.effect("shortens ids, keeps superseded_by off the row itself, and rewrites a transcript row once", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const migration = migrations.find((entry) => entry.id === "20261130120000_short_memory_ids")
      if (migration === undefined) throw new Error("migration not registered")

      // `session_message.session_id` is a real foreign key, so the fixture needs its Session first.
      yield* db
        .insert(ProjectTable)
        .values({ id: Project.ID.global, worktree: AbsolutePath.make("/project"), sandboxes: [] })
        .onConflictDoNothing()
        .run()
        .pipe(Effect.orDie)
      yield* db
        .insert(SessionTable)
        .values({
          id: SessionSchema.ID.make("ses_migration_fixture"),
          project_id: Project.ID.global,
          slug: "short-ids-migration",
          directory: "/project",
          title: "short ids migration",
          version: "test",
        })
        .run()
        .pipe(Effect.orDie)

      yield* db.run(sql`
        INSERT INTO memory (id, version, scope, type, status, text, tags, tokens, text_hash, time_created, time_updated)
        VALUES (${REVISED}, 1, 'global', 'convention', 'superseded', 'third', '[]', '[]', 'h1', 1, 1),
               (${REVISED}, 2, 'global', 'convention', 'active', 'third v2', '[]', '[]', 'h2', 2, 2),
               (${LONG}, 1, 'global', 'convention', 'active', 'pp means push', '[]', '[]', 'h3', 3, 3)
      `)
      yield* db.run(sql`INSERT INTO memory_trigger (text, memory_id) VALUES ('pp', ${LONG})`)
      yield* db.run(sql`
        INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data)
        VALUES (${"msg_old"}, ${"ses_migration_fixture"}, ${"synthetic"}, 7, 7, 7,
          ${JSON.stringify({
            text: `## Memory\n[memory ${LONG}] pp means push`,
            metadata: { memories: [{ id: LONG, hash: "abc" }] },
          })})
      `)

      const run = () => db.transaction((tx) => migration.up(tx))
      yield* run()

      const ids = yield* db.all<{ id: string }>(sql`SELECT DISTINCT id FROM memory ORDER BY id`)
      expect(ids.map((row) => row.id)).toEqual([SHORT, "mem_a55fa7a0"])
      const pointers = yield* db.all<{ superseded_by: string | null }>(
        sql`SELECT superseded_by FROM memory WHERE id = ${"mem_a55fa7a0"} ORDER BY version`,
      )
      // Nothing pointed at a replacement, so the column stays empty rather than acquiring a self-reference.
      expect(pointers.every((row) => row.superseded_by === null)).toBe(true)

      const [row] = yield* db.all<{ data: string }>(sql`SELECT data FROM session_message WHERE id = ${"msg_old"}`)
      const data = JSON.parse(row!.data)
      expect(data.text).toBe(`<memory>\n<mem id="${SHORT}" topic="pp" seq="1">pp means push</mem>\n</memory>`)
      expect(data.metadata.memories[0].id).toBe(SHORT)

      // Idempotent: a second run leaves the migrated row byte-identical.
      yield* run()
      const [again] = yield* db.all<{ data: string }>(sql`SELECT data FROM session_message WHERE id = ${"msg_old"}`)
      expect(JSON.parse(again!.data).text).toBe(data.text)
    }),
  )
})
