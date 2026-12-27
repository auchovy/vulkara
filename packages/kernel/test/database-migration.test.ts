import { describe, expect, test } from "bun:test"
import { $ } from "bun"
import { fileURLToPath } from "url"
import path from "path"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import { EffectDrizzleSqlite } from "@vulkara/kernel/database/drizzle"
import { Deferred, Effect, Fiber, Layer } from "effect"
import { Reactivity } from "effect/reactivity"
import { SqlClient, Statement } from "effect/sql"
import { sql } from "drizzle-orm"
import { DatabaseMigration } from "@vulkara/kernel/database/migration"
import { migrations } from "@vulkara/kernel/database/migration.gen"
import workspaceNameMigration from "@vulkara/kernel/database/migration/20260410174513_workspace-name"
import { Database } from "@vulkara/kernel/database/database"
import { tmpdir } from "./fixture/tmpdir"
import { Global } from "@vulkara/util/global"

const run = <A, E>(
  effect: Effect.Effect<A, E, SqlClient.SqlClient | Global.Service>,
  global = Global.make({ data: path.join(process.cwd(), ".test-data") }),
) =>
  Effect.runPromise(
    effect.pipe(
      Effect.provideService(Global.Service, global),
      Effect.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true })),
      Effect.scoped,
    ),
  )

const makeDb = EffectDrizzleSqlite.makeWithDefaults()

const seedHistory = (db: EffectDrizzleSqlite.EffectSQLiteDatabase) =>
  Effect.gen(function* () {
    yield* db.run(sql`PRAGMA foreign_keys = ON`)
    yield* db.run(sql`CREATE TABLE migration (id text PRIMARY KEY, time_completed integer NOT NULL)`)
    yield* Effect.forEach(
      migrations.filter((item) => item.id !== "20261215090000_rename_session"),
      (item) => db.run(sql`INSERT INTO migration (id, time_completed) VALUES (${item.id}, 1)`),
    )
  })

const parkedClient = (arrived: Deferred.Deferred<void>, gate: Deferred.Deferred<void>) =>
  Layer.effect(
    SqlClient.SqlClient,
    Effect.gen(function* () {
      const client = yield* SqlClient.SqlClient
      const connection = yield* client.reserve
      const park = <A, E>(query: string, effect: Effect.Effect<A, E>) =>
        query.includes("sqlite_master")
          ? Deferred.succeed(arrived, undefined).pipe(Effect.andThen(Deferred.await(gate)), Effect.andThen(effect))
          : effect
      return yield* SqlClient.make({
        acquirer: Effect.succeed({
          ...connection,
          execute: (query, params, transform) => park(query, connection.execute(query, params, transform)),
          executeRaw: (query, params) => park(query, connection.executeRaw(query, params)),
        }),
        compiler: Statement.makeCompilerSqlite(),
        driver: client.driver,
        spanAttributes: [],
      })
    }),
  ).pipe(Layer.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true })), Layer.provide(Reactivity.layer))

describe("DatabaseMigration", () => {
  test("serializes concurrent embedded initialization for one database path", async () => {
    await using tmp = await tmpdir()
    const filename = path.join(tmp.path, "embedded.sqlite")

    await Effect.runPromise(
      Effect.all(
        [Database.layer({ path: filename }), Database.layer({ path: filename })].map((layer) =>
          Effect.scoped(Layer.build(layer)),
        ),
        { concurrency: "unbounded" },
      ).pipe(Effect.provideService(Global.Service, Global.make({ data: tmp.path }))),
    )
  })

  test("bootstraps distinct databases without waiting on each other's lock", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const arrived = yield* Deferred.make<void>()
        const gate = yield* Deferred.make<void>()
        const parked = yield* Effect.forkScoped(
          Layer.build(Database.layerFromClient.pipe(Layer.provide(parkedClient(arrived, gate)))),
        )
        yield* Deferred.await(arrived)

        yield* Layer.build(
          Database.layerFromClient.pipe(Layer.provide(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))),
        ).pipe(Effect.timeout("2 seconds"))

        expect(parked.pollUnsafe()).toBeUndefined()
        yield* Deferred.succeed(gate, undefined)
        yield* Fiber.join(parked)
      }).pipe(
        Effect.provideService(Global.Service, Global.make({ data: path.join(process.cwd(), ".test-data") })),
        Effect.scoped,
      ),
    )
  })

  if (process.platform === "linux") {
    test("declared schema has no ungenerated migrations", async () => {
      const result = await $`bun ${fileURLToPath(new URL("../script/migration.ts", import.meta.url))} --check`
        .quiet()
        .nothrow()
      expect(result.exitCode, result.stderr.toString()).toBe(0)
      expect(result.stdout.toString()).toContain("No schema changes, nothing to migrate")
    }, 30_000)
  }

  test("bootstraps the current schema and records the migration registry", async () => {
    await run(
      Effect.gen(function* () {
        const db = yield* makeDb
        yield* DatabaseMigration.apply(db)

        expect(yield* db.get(sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'session'`)).toEqual({
          name: "session",
        })
        expect(
          yield* db.get(sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'session_pending'`),
        ).toBeUndefined()
        expect(yield* db.get(sql`SELECT count(*) AS count FROM migration`)).toEqual({ count: migrations.length })
      }),
    )
  })

  test("renames the legacy session table in place without dropping its rows", async () => {
    await run(
      Effect.gen(function* () {
        const db = yield* makeDb
        yield* seedHistory(db)
        yield* db.run(
          sql`CREATE TABLE session_v2 (id text PRIMARY KEY, project_id text, workspace_id text, parent_id text, time_suspended integer, time_trashed integer, title text)`,
        )
        yield* db.run(
          sql`CREATE TABLE message (id text PRIMARY KEY, session_id text NOT NULL REFERENCES session_v2(id) ON DELETE CASCADE)`,
        )
        yield* db.run(sql`INSERT INTO session_v2 (id, title) VALUES ('ses_existing', 'Existing')`)
        yield* db.run(sql`INSERT INTO message (id, session_id) VALUES ('msg_existing', 'ses_existing')`)
        yield* db.run(sql`CREATE INDEX session_v2_project_idx ON session_v2 (project_id)`)
        yield* db.run(
          sql`CREATE INDEX session_v2_time_suspended_idx ON session_v2 (time_suspended) WHERE "session_v2"."time_suspended" is not null`,
        )

        yield* DatabaseMigration.apply(db)

        expect(yield* db.get(sql`SELECT id, title FROM session`)).toEqual({ id: "ses_existing", title: "Existing" })
        expect(yield* db.get(sql`SELECT id FROM message`)).toEqual({ id: "msg_existing" })
        expect(yield* db.all<{ table: string }>(sql`PRAGMA foreign_key_list(message)`)).toContainEqual(
          expect.objectContaining({ table: "session" }),
        )
        expect(yield* db.all(sql`SELECT name FROM sqlite_master WHERE name LIKE 'session_v2%'`)).toEqual([])
        expect(
          yield* db.get(sql`SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'session_project_idx'`),
        ).toEqual({ name: "session_project_idx" })
      }),
    )
  })

  test("archives a completed v1 session table before renaming session_v2", async () => {
    await run(
      Effect.gen(function* () {
        const db = yield* makeDb
        yield* seedHistory(db)
        yield* db.run(sql`
          CREATE TABLE session (
            id text PRIMARY KEY,
            project_id text NOT NULL,
            workspace_id text,
            parent_id text,
            slug text NOT NULL,
            directory text NOT NULL,
            title text NOT NULL,
            version text NOT NULL,
            cost real DEFAULT 0 NOT NULL,
            time_created integer NOT NULL,
            time_updated integer NOT NULL,
            time_compacting integer,
            time_archived integer
          )
        `)
        yield* db.run(
          sql`INSERT INTO session (id, project_id, slug, directory, title, version, time_created, time_updated) VALUES ('ses_old', 'project', 'old', '/tmp', 'Old', '1', 1, 2)`,
        )
        yield* db.run(sql`CREATE INDEX session_project_idx ON session (project_id)`)
        yield* db.run(sql`
          CREATE TABLE session_v2 (
            id text PRIMARY KEY,
            project_id text NOT NULL,
            workspace_id text,
            parent_id text,
            slug text NOT NULL,
            directory text NOT NULL,
            title text,
            version text NOT NULL,
            time_suspended integer,
            time_trashed integer
          )
        `)
        yield* db.run(
          sql`INSERT INTO session_v2 (id, project_id, slug, directory, version) VALUES ('ses_old', 'project', 'old', '/tmp', '1')`,
        )
        yield* db.run(
          sql`INSERT INTO session_v2 (id, project_id, slug, directory, version) VALUES ('ses_live', 'project', 'live', '/tmp', '1')`,
        )
        yield* db.run(sql`CREATE INDEX session_v2_project_idx ON session_v2 (project_id)`)
        yield* db.run(
          sql`CREATE TABLE message (id text PRIMARY KEY, session_id text NOT NULL REFERENCES session(id) ON DELETE CASCADE)`,
        )
        yield* db.run(sql`INSERT INTO message VALUES ('msg_old', 'ses_old')`)
        yield* db.run(
          sql`CREATE TABLE session_message (id text PRIMARY KEY, session_id text NOT NULL REFERENCES session_v2(id) ON DELETE CASCADE)`,
        )
        yield* db.run(sql`INSERT INTO session_message VALUES ('msg_live', 'ses_live')`)
        yield* db.run(
          sql`CREATE TABLE kv (key text PRIMARY KEY, value text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL)`,
        )
        yield* db.run(sql`INSERT INTO kv VALUES ('migration.v1-v2', '{"phase":"completed"}', 1, 1)`)

        yield* DatabaseMigration.apply(db)

        expect(yield* db.all(sql`SELECT id FROM session ORDER BY id`)).toEqual([{ id: "ses_live" }, { id: "ses_old" }])
        expect(yield* db.get(sql`SELECT id FROM session_v1_legacy`)).toEqual({ id: "ses_old" })
        expect(yield* db.get(sql`SELECT id FROM message`)).toEqual({ id: "msg_old" })
        expect(yield* db.get(sql`SELECT id FROM session_message`)).toEqual({ id: "msg_live" })
        expect(yield* db.all<{ table: string }>(sql`PRAGMA foreign_key_list(message)`)).toContainEqual(
          expect.objectContaining({ table: "session_v1_legacy" }),
        )
        expect(yield* db.all<{ table: string }>(sql`PRAGMA foreign_key_list(session_message)`)).toContainEqual(
          expect.objectContaining({ table: "session" }),
        )
        expect(
          (yield* db.all<{ name: string }>(
            sql`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'session' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
          )).map((row) => row.name),
        ).toEqual([
          "session_parent_idx",
          "session_project_idx",
          "session_time_suspended_idx",
          "session_time_trashed_idx",
          "session_workspace_idx",
        ])
        expect(
          yield* db.all(
            sql`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'session_v1_legacy' AND name NOT LIKE 'sqlite_%'`,
          ),
        ).toEqual([])
        expect(yield* db.all(sql`SELECT name FROM sqlite_master WHERE name LIKE 'session_v2%'`)).toEqual([])
      }),
    )
  })

  test("refuses to archive a legacy session table when the V1 migration is incomplete", async () => {
    await run(
      Effect.gen(function* () {
        const db = yield* makeDb
        yield* seedHistory(db)
        yield* db.run(sql`
          CREATE TABLE session (id text PRIMARY KEY, project_id text NOT NULL, workspace_id text, parent_id text, slug text NOT NULL, directory text NOT NULL, version text NOT NULL)
        `)
        yield* db.run(
          sql`INSERT INTO session (id, project_id, slug, directory, version) VALUES ('ses_old', 'project', 'old', '/tmp', '1')`,
        )
        yield* db.run(sql`
          CREATE TABLE session_v2 (id text PRIMARY KEY, project_id text, workspace_id text, parent_id text, time_suspended integer, time_trashed integer)
        `)
        yield* db.run(sql`INSERT INTO session_v2 (id) VALUES ('ses_live')`)
        yield* db.run(
          sql`CREATE TABLE kv (key text PRIMARY KEY, value text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL)`,
        )
        yield* db.run(sql`INSERT INTO kv VALUES ('migration.v1-v2', '{"phase":"sessions","cursor":"ses_a"}', 1, 1)`)

        const exit = yield* Effect.exit(DatabaseMigration.apply(db))
        expect(exit._tag).toBe("Failure")
        expect(yield* db.get(sql`SELECT id FROM session`)).toEqual({ id: "ses_old" })
        expect(yield* db.get(sql`SELECT id FROM session_v2`)).toEqual({ id: "ses_live" })
        expect(
          yield* db.get(sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'session_v1_legacy'`),
        ).toBeUndefined()
        expect(yield* db.get(sql`SELECT id FROM migration WHERE id = '20261215090000_rename_session'`)).toBeUndefined()
      }),
    )
  })

  test("archives a completed v1 session table even when session_v2 has deleted rows", async () => {
    await run(
      Effect.gen(function* () {
        const db = yield* makeDb
        yield* seedHistory(db)
        yield* db.run(sql`
          CREATE TABLE session (id text PRIMARY KEY, project_id text NOT NULL, workspace_id text, parent_id text, slug text NOT NULL, directory text NOT NULL, version text NOT NULL)
        `)
        yield* db.run(
          sql`INSERT INTO session (id, project_id, slug, directory, version) VALUES ('ses_deleted', 'project', 'old', '/tmp', '1')`,
        )
        yield* db.run(sql`
          CREATE TABLE session_v2 (id text PRIMARY KEY, project_id text, workspace_id text, parent_id text, time_suspended integer, time_trashed integer)
        `)
        yield* db.run(sql`INSERT INTO session_v2 (id) VALUES ('ses_live')`)
        yield* db.run(
          sql`CREATE TABLE kv (key text PRIMARY KEY, value text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL)`,
        )
        yield* db.run(sql`INSERT INTO kv VALUES ('migration.v1-v2', '{"phase":"completed"}', 1, 1)`)

        yield* DatabaseMigration.apply(db)

        expect(yield* db.all(sql`SELECT id FROM session`)).toEqual([{ id: "ses_live" }])
        expect(yield* db.all(sql`SELECT id FROM session_v1_legacy`)).toEqual([{ id: "ses_deleted" }])
        expect(
          yield* db.get(sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'session_v2'`),
        ).toBeUndefined()
        expect(yield* db.get(sql`SELECT id FROM migration WHERE id = '20261215090000_rename_session'`)).toEqual({
          id: "20261215090000_rename_session",
        })
      }),
    )
  })

  test("rejects legacy session tables that do not match the current schema", async () => {
    await run(
      Effect.gen(function* () {
        const db = yield* makeDb
        yield* seedHistory(db)
        yield* db.run(sql`CREATE TABLE session (id text PRIMARY KEY, title text)`)
        yield* db.run(sql`INSERT INTO session VALUES ('ses_legacy', 'Legacy')`)

        const exit = yield* Effect.exit(DatabaseMigration.apply(db))
        expect(exit._tag).toBe("Failure")
        expect(yield* db.get(sql`SELECT id FROM session`)).toEqual({ id: "ses_legacy" })
        expect(yield* db.get(sql`SELECT id FROM migration WHERE id = '20261215090000_rename_session'`)).toBeUndefined()
      }),
    )
  })

  test("rejects ambiguous dual tables that both match the current schema", async () => {
    await run(
      Effect.gen(function* () {
        const db = yield* makeDb
        yield* seedHistory(db)
        const columns =
          "id text PRIMARY KEY, project_id text, workspace_id text, parent_id text, time_suspended integer, time_trashed integer"
        yield* db.run(sql.raw(`CREATE TABLE session (${columns})`))
        yield* db.run(sql.raw(`CREATE TABLE session_v2 (${columns})`))
        yield* db.run(sql`INSERT INTO session (id) VALUES ('ses_current')`)
        yield* db.run(sql`INSERT INTO session_v2 (id) VALUES ('ses_v2')`)

        const exit = yield* Effect.exit(DatabaseMigration.apply(db))
        expect(exit._tag).toBe("Failure")
        expect(yield* db.get(sql`SELECT id FROM session`)).toEqual({ id: "ses_current" })
        expect(yield* db.get(sql`SELECT id FROM session_v2`)).toEqual({ id: "ses_v2" })
        expect(yield* db.get(sql`SELECT id FROM migration WHERE id = '20261215090000_rename_session'`)).toBeUndefined()
      }),
    )
  })

  test("detects the Drizzle journal without a migration table", async () => {
    await run(
      Effect.gen(function* () {
        const db = yield* makeDb
        yield* db.run(sql`PRAGMA foreign_keys = ON`)
        yield* db.run(
          sql`CREATE TABLE session_v2 (id text PRIMARY KEY, project_id text, workspace_id text, parent_id text, time_suspended integer, time_trashed integer)`,
        )
        yield* db.run(sql`
          CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY, hash text NOT NULL, created_at numeric, name text, applied_at TEXT)
        `)
        yield* Effect.forEach(
          migrations.filter((item) => item.id !== "20261215090000_rename_session"),
          (item) =>
            db.run(sql`
            INSERT INTO __drizzle_migrations (hash, created_at, name, applied_at)
            VALUES ('hash', 1, ${item.id}, ${new Date().toISOString()})
          `),
        )

        yield* DatabaseMigration.apply(db)

        expect(yield* db.get(sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'session'`)).toEqual({
          name: "session",
        })
        expect(yield* db.get(sql`SELECT count(*) AS count FROM migration`)).toEqual({ count: migrations.length })
      }),
    )
  })

  test("rejects a non-empty database without a migration history", async () => {
    await expect(
      run(
        Effect.gen(function* () {
          const db = yield* makeDb
          yield* db.run(sql`CREATE TABLE unrelated (id text PRIMARY KEY)`)
          yield* DatabaseMigration.apply(db)
        }),
      ),
    ).rejects.toThrow("Database is not empty and has no migration history")
  })

  test("bootstraps alongside underscore-prefixed embedder tables", async () => {
    await run(
      Effect.gen(function* () {
        const db = yield* makeDb
        yield* db.run(sql`CREATE TABLE _embedder_state (id text PRIMARY KEY)`)
        yield* DatabaseMigration.apply(db)
        expect(yield* db.get(sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'session'`)).toEqual({
          name: "session",
        })
      }),
    )
  })

  test("applies generic migrations once and records their order", async () => {
    await run(
      Effect.gen(function* () {
        const db = yield* makeDb
        const input = [
          {
            id: "first",
            up: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) =>
              tx.run(sql`CREATE TABLE applied (id text PRIMARY KEY)`),
          },
          {
            id: "second",
            up: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) =>
              tx.run(sql`INSERT INTO applied (id) VALUES ('second')`),
          },
        ]

        yield* DatabaseMigration.applyOnly(db, input)
        yield* DatabaseMigration.applyOnly(db, input)

        expect(yield* db.all(sql`SELECT id FROM applied`)).toEqual([{ id: "second" }])
        expect(yield* db.all(sql`SELECT id FROM migration ORDER BY time_completed, id`)).toEqual([
          { id: "first" },
          { id: "second" },
        ])
      }),
    )
  })

  test("rolls back a failed migration without recording it", async () => {
    await run(
      Effect.gen(function* () {
        const db = yield* makeDb
        const migration = {
          id: "failing",
          up: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) =>
            Effect.gen(function* () {
              yield* tx.run(sql`CREATE TABLE rolled_back (id text PRIMARY KEY)`)
              yield* Effect.fail(new Error("stop"))
            }),
        }

        expect((yield* Effect.exit(DatabaseMigration.applyOnly(db, [migration])))._tag).toBe("Failure")
        expect(
          yield* db.get(sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'rolled_back'`),
        ).toBeUndefined()
        expect(yield* db.get(sql`SELECT id FROM migration WHERE id = 'failing'`)).toBeUndefined()
      }),
    )
  })

  test("suspends foreign keys outside migrations that rebuild referenced tables", async () => {
    await run(
      Effect.gen(function* () {
        const db = yield* makeDb
        yield* db.run(sql`PRAGMA foreign_keys = ON`)
        yield* db.run(sql`CREATE TABLE session (id text PRIMARY KEY, title text NOT NULL)`)
        yield* db.run(
          sql`CREATE TABLE message (id text PRIMARY KEY, session_id text NOT NULL REFERENCES session(id) ON DELETE CASCADE)`,
        )
        yield* db.run(sql`INSERT INTO session VALUES ('session', 'title')`)
        yield* db.run(sql`INSERT INTO message VALUES ('message', 'session')`)

        yield* DatabaseMigration.applyOnly(db, [
          {
            id: "rebuild",
            foreignKeys: false,
            up: (tx) =>
              Effect.gen(function* () {
                yield* tx.run(sql`CREATE TABLE next_session (id text PRIMARY KEY, title text)`)
                yield* tx.run(sql`INSERT INTO next_session SELECT * FROM session`)
                yield* tx.run(sql`DROP TABLE session`)
                yield* tx.run(sql`ALTER TABLE next_session RENAME TO session`)
              }),
          },
        ])

        expect(yield* db.get(sql`SELECT id FROM message`)).toEqual({ id: "message" })
        expect(yield* db.get<{ foreign_keys: number }>(sql`PRAGMA foreign_keys`)).toEqual({ foreign_keys: 1 })
      }),
    )
  })

  test("imports unnamed legacy Drizzle journal entries by their actual migration timestamps", async () => {
    await run(
      Effect.gen(function* () {
        const db = yield* makeDb
        yield* db.run(sql`CREATE TABLE __drizzle_migrations (id integer PRIMARY KEY, hash text, created_at integer)`)
        yield* db.run(sql`
          INSERT INTO __drizzle_migrations (hash, created_at)
          VALUES ('', ${Date.UTC(2026, 3, 10, 17, 45, 13)})
        `)

        yield* DatabaseMigration.applyOnly(db, [workspaceNameMigration])

        expect(yield* db.all(sql`SELECT id FROM migration`)).toEqual([{ id: "20260410174513_workspace-name" }])
      }),
    )
  })

  test("rejects unknown legacy Drizzle journal timestamps instead of guessing completed migrations", async () => {
    await expect(
      run(
        Effect.gen(function* () {
          const db = yield* makeDb
          yield* db.run(sql`CREATE TABLE __drizzle_migrations (id integer PRIMARY KEY, hash text, created_at integer)`)
          yield* db.run(sql`INSERT INTO __drizzle_migrations (hash, created_at) VALUES ('', 1234567890000)`)
          yield* DatabaseMigration.applyOnly(db, [workspaceNameMigration])
        }),
      ),
    ).rejects.toThrow("does not match any known migration")
  })

  test("imports an existing Drizzle migration journal once", async () => {
    await run(
      Effect.gen(function* () {
        const db = yield* makeDb
        yield* db.run(
          sql`CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY, hash text NOT NULL, created_at numeric, name text, applied_at TEXT)`,
        )
        yield* db.run(sql`
          INSERT INTO __drizzle_migrations (hash, created_at, name, applied_at)
          VALUES ('hash', 1, 'legacy', ${new Date().toISOString()})
        `)

        yield* DatabaseMigration.applyOnly(db, [])
        expect(yield* db.all(sql`SELECT id FROM migration`)).toEqual([{ id: "legacy" }])

        yield* db.run(sql`INSERT INTO migration (id, time_completed) VALUES ('existing', 1)`)
        yield* db.run(sql`UPDATE __drizzle_migrations SET name = 'ignored'`)
        yield* DatabaseMigration.applyOnly(db, [])
        expect(yield* db.all(sql`SELECT id FROM migration ORDER BY id`)).toEqual([{ id: "existing" }, { id: "legacy" }])
      }),
    )
  })
})
