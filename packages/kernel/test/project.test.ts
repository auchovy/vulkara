import { describe, expect } from "bun:test"
import { $ } from "bun"
import fs from "fs/promises"
import path from "path"
import { Duration, Effect, Layer, Stream } from "effect"
import { TestClock } from "effect/testing"
import { eq } from "drizzle-orm"
import { AppNodeBuilder } from "@vulkara/kernel/effect/app-node-builder"
import { LayerNode } from "@vulkara/util/effect/layer-node"
import { Bus } from "@vulkara/kernel/bus"
import { Database } from "@vulkara/kernel/database/database"
import { Project, TRASH_RETENTION } from "@vulkara/kernel/project"
import { ProjectSchema } from "@vulkara/kernel/project/schema"
import { ProjectTable } from "@vulkara/kernel/project/sql"
import { SessionTable } from "@vulkara/kernel/session/sql"
import { SessionProjector } from "@vulkara/kernel/session/projector"
import { SessionStore } from "@vulkara/kernel/session/store"
import { WorktreeTable } from "@vulkara/kernel/worktree/sql"
import { SessionEvent } from "@vulkara/schema/session-event"
import { Session } from "@vulkara/schema/session"
import { AbsolutePath } from "@vulkara/kernel/schema"
import { Hash } from "@vulkara/util/hash"
import { Global } from "@vulkara/util/global"
import { PluginPaths } from "@vulkara/vkx/paths"
import { initGit } from "./fixture/git"
import { countingSpawner } from "./fixture/spawn"
import { tmpdirScoped } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"

const it = testEffect(AppNodeBuilder.build(LayerNode.group([Project.node, Database.node, Bus.node, Global.node])))
const itSessions = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      Project.node,
      Database.node,
      Bus.node,
      Global.node,
      SessionProjector.node,
      SessionStore.node,
    ]),
  ),
)

describe("Project.list", () => {
  it.effect("returns complete projects ordered by recent activity", () =>
    Effect.gen(function* () {
      const db = (yield* Database.Service).db
      const project = yield* Project.Service
      yield* db
        .insert(ProjectTable)
        .values([
          {
            id: Project.ID.make("older"),
            worktree: abs("/older"),
            vcs: "git",
            name: "Older",
            icon_color: "#000000",
            commands: { start: "bun dev" },
            sandboxes: [abs("/older/sandbox")],
            time_created: 1,
            time_updated: 1,
            time_active: 4,
          },
          {
            id: Project.ID.make("newer"),
            worktree: abs("/newer"),
            sandboxes: [],
            time_created: 2,
            time_updated: 2,
            time_initialized: 3,
            time_active: 3,
          },
        ])
        .run()

      expect(yield* project.list()).toEqual([
        {
          id: Project.ID.make("older"),
          canonical: abs("/older"),
          vcs: "git",
          name: "Older",
          icon: { color: "#000000" },
          commands: { start: "bun dev" },
          time: { created: 1, updated: 1, active: 4 },
          sandboxes: [abs("/older/sandbox")],
        },
        {
          id: Project.ID.make("newer"),
          canonical: abs("/newer"),
          time: { created: 2, updated: 2, active: 3 },
          sandboxes: [],
        },
      ])
    }),
  )

  // A plugin's data directory anchors the Sessions it spawns. It is app state, so no workspace list offers it, but its
  // Project still resolves by id for those Sessions.
  it.effect("omits plugin data directories while still reading them by id", () =>
    Effect.gen(function* () {
      const db = (yield* Database.Service).db
      const global = yield* Global.Service
      const project = yield* Project.Service
      const worktree = abs(path.join(PluginPaths.root(global.home), "tank-arena", "characters", "one"))
      yield* db
        .insert(ProjectTable)
        .values({
          id: Project.ID.make("character"),
          worktree,
          sandboxes: [],
          time_created: 1,
          time_updated: 1,
          time_active: 1,
        })
        .run()

      expect(yield* project.list()).toEqual([])
      expect((yield* project.get(Project.ID.make("character")))?.canonical).toBe(worktree)
    }),
  )
})

describe("Project.update", () => {
  it.effect("updates and clears project metadata", () =>
    Effect.gen(function* () {
      const db = (yield* Database.Service).db
      const project = yield* Project.Service
      const id = Project.ID.make("update")
      yield* db
        .insert(ProjectTable)
        .values({
          id,
          worktree: abs("/update"),
          sandboxes: [],
          time_created: 1,
          time_updated: 1,
          time_active: 1,
        })
        .run()

      expect(
        yield* project.update({
          projectID: id,
          name: "Updated",
          icon: { color: "blue", override: "data:image/png;base64,test" },
          commands: { start: "bun install" },
          prompt: "  Prefer bun over npm.  ",
        }),
      ).toMatchObject({
        id,
        name: "Updated",
        icon: { color: "blue", override: "data:image/png;base64,test" },
        commands: { start: "bun install" },
        prompt: "Prefer bun over npm.",
      })
      expect((yield* project.list()).find((item) => item.id === id)).toMatchObject({ prompt: "Prefer bun over npm." })

      expect(
        yield* project.update({
          projectID: id,
          name: "",
          icon: { color: "", override: "" },
          commands: { start: "" },
          prompt: "",
        }),
      ).toMatchObject({ id })
      expect((yield* project.list())[0]).toEqual({
        id,
        canonical: abs("/update"),
        time: { created: 1, updated: expect.any(Number), active: 1 },
        sandboxes: [],
      })
    }),
  )
})

describe("Project.update canonical", () => {
  it.live("moves the project and its sessions to the new directory", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const from = path.join(tmp.path, "from")
      const to = path.join(tmp.path, "to")
      const nested = path.join(to, "nested")
      const sibling = `${from}-sibling`
      yield* Effect.promise(() =>
        Promise.all([fs.mkdir(from), fs.mkdir(sibling), fs.mkdir(nested, { recursive: true })]),
      )
      const db = (yield* Database.Service).db
      const project = yield* Project.Service
      const bus = yield* Bus.Service
      const created = yield* project.create(abs(from))
      yield* db
        .insert(SessionTable)
        .values([
          {
            id: Session.ID.make("ses_root"),
            project_id: created.id,
            slug: "root",
            directory: abs(from),
            path: "",
            version: "1",
          },
          {
            id: Session.ID.make("ses_nested"),
            project_id: created.id,
            slug: "nested",
            directory: abs(path.join(from, "nested")),
            path: "nested",
            version: "1",
          },
          {
            // Kept: it merely shares the old canonical's prefix.
            id: Session.ID.make("ses_sibling"),
            project_id: created.id,
            slug: "sibling",
            directory: abs(sibling),
            path: "",
            version: "1",
          },
        ])
        .run()
      const moves: Array<{ sessionID: string; directory: string; subpath?: string }> = []
      yield* bus.subscribe(SessionEvent.Moved).pipe(
        Stream.runForEach((event) =>
          Effect.sync(() =>
            moves.push({
              sessionID: event.data.sessionID,
              directory: event.data.location.directory,
              subpath: event.data.subpath,
            }),
          ),
        ),
        Effect.forkScoped({ startImmediately: true }),
      )

      const updated = yield* project.update({ projectID: created.id, canonical: abs(to) })
      yield* Effect.yieldNow

      expect(updated.canonical).toBe(abs(to))
      expect(moves.toSorted((a, b) => a.sessionID.localeCompare(b.sessionID))).toEqual([
        { sessionID: "ses_nested", directory: abs(nested), subpath: "nested" },
        { sessionID: "ses_root", directory: abs(to), subpath: "" },
      ])
      // The new path keeps the project's identity even without a repository to derive it from.
      expect((yield* project.resolve(abs(to))).id).toBe(created.id)
    }),
  )

  it.effect("rejects a canonical directory that is not there", () =>
    Effect.gen(function* () {
      const db = (yield* Database.Service).db
      const project = yield* Project.Service
      const id = Project.ID.make("missing-target")
      yield* db
        .insert(ProjectTable)
        .values({
          id,
          worktree: abs("/missing-target"),
          sandboxes: [],
          time_created: 1,
          time_updated: 1,
          time_active: 1,
        })
        .run()

      const error = yield* project
        .update({ projectID: id, canonical: abs("/vulkara-missing-directory") })
        .pipe(Effect.flip)

      expect(error._tag).toBe("Project.InvalidDirectoryError")
      expect((yield* project.get(id))?.canonical).toBe(abs("/missing-target"))
      expect(yield* db.select().from(WorktreeTable).all().pipe(Effect.orDie)).toEqual([])
    }),
  )
})

describe("Project.activate", () => {
  it.effect("records activity without editing metadata time and throttles repeats", () =>
    Effect.gen(function* () {
      const db = (yield* Database.Service).db
      const project = yield* Project.Service
      const id = Project.ID.make("activate")
      yield* db
        .insert(ProjectTable)
        .values({ id, worktree: abs("/activate"), sandboxes: [], time_created: 1, time_updated: 1, time_active: 1 })
        .run()

      yield* project.activate(id)
      const first = (yield* project.list())[0]
      expect(first?.time.updated).toBe(1)
      expect(first?.time.active).toBeGreaterThan(1)

      yield* db.update(ProjectTable).set({ time_active: 2, time_updated: 1 }).run()
      yield* project.activate(id)
      expect((yield* project.list())[0]?.time).toEqual({ created: 1, updated: 1, active: 2 })
    }),
  )
})

describe("Project archiving", () => {
  it.effect("lists archived projects only when requested", () =>
    Effect.gen(function* () {
      const db = (yield* Database.Service).db
      const project = yield* Project.Service
      yield* db
        .insert(ProjectTable)
        .values([
          { id: Project.ID.make("active"), worktree: abs("/active"), sandboxes: [], time_active: 2 },
          {
            id: Project.ID.make("archived"),
            worktree: abs("/archived"),
            sandboxes: [],
            time_active: 1,
            time_archived: 5,
          },
        ])
        .run()

      expect((yield* project.list()).map((item) => item.id)).toEqual([Project.ID.make("active")])
      const all = yield* project.list({ archived: true })
      expect(all.map((item) => item.id)).toEqual([Project.ID.make("active"), Project.ID.make("archived")])
      expect(all[1]?.time.archived).toBe(5)
    }),
  )

  it.live("archives projects whose directories are gone and unarchives them when opened", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const kept = path.join(tmp.path, "kept")
      const removed = path.join(tmp.path, "removed")
      yield* Effect.promise(() => Promise.all([fs.mkdir(kept), fs.mkdir(removed)]))
      const project = yield* Project.Service
      const bus = yield* Bus.Service
      const keptProject = yield* project.create(abs(kept))
      const removedProject = yield* project.create(abs(removed))
      yield* project.update({ projectID: removedProject.id, name: "Removed" })
      yield* idle()
      const updated = (yield* project.list()).find((item) => item.id === removedProject.id)?.time.updated
      const updates: Project.Info[] = []
      yield* bus.subscribe(ProjectSchema.Event.Updated).pipe(
        Stream.runForEach((event) => Effect.sync(() => updates.push(event.data))),
        Effect.forkScoped({ startImmediately: true }),
      )

      yield* Effect.promise(() => fs.rm(removed, { recursive: true }))
      yield* project.sweep()
      yield* project.sweep()
      yield* Effect.yieldNow

      expect((yield* project.list()).map((item) => item.id)).toEqual([keptProject.id])
      const archived = (yield* project.list({ archived: true })).find((item) => item.id === removedProject.id)
      expect(archived?.time.archived).toBeNumber()
      expect(archived?.time.updated).toBe(updated)
      expect(updates).toEqual([archived!])

      yield* Effect.promise(() => fs.mkdir(removed))
      yield* project.open(abs(removed))
      yield* project.open(abs(removed))
      yield* Effect.yieldNow

      const restored = (yield* project.list()).find((item) => item.id === removedProject.id)
      expect(restored).toMatchObject({ name: "Removed", time: { updated } })
      expect(restored?.time.archived).toBeUndefined()
      expect(updates).toEqual([archived!, restored!])
    }),
  )

  it.live("moves the canonical directory to a surviving clone instead of archiving", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const main = path.join(tmp.path, "repo")
      const clone = path.join(tmp.path, "clone")
      const linked = path.join(tmp.path, "linked")
      yield* Effect.promise(async () => {
        await fs.mkdir(main)
        await initRepo(main, { commit: true, remote: "git@github.com:owner/repo.git" })
        await $`git clone --no-hardlinks ${main} ${clone}`.quiet()
        await $`git remote set-url origin git@github.com:owner/repo.git`.cwd(clone).quiet()
        await $`git worktree add ${linked} -b linked`.cwd(main).quiet()
      })
      const project = yield* Project.Service
      const initial = yield* project.create(abs(main))
      yield* project.ensureOwner(abs(linked))
      yield* project.ensureOwner(abs(clone))
      yield* idle()

      yield* Effect.promise(() => fs.rm(main, { recursive: true }))
      yield* project.sweep()

      const info = (yield* project.list()).find((item) => item.id === initial.id)
      expect(info?.canonical).toBe(yield* real(clone))
      expect(info?.time.archived).toBeUndefined()
    }),
  )

  it.live("skips projects updated or active within the last sweep interval", () =>
    Effect.gen(function* () {
      const db = (yield* Database.Service).db
      const project = yield* Project.Service
      const old = Date.now() - 2 * 60 * 60 * 1000
      yield* db
        .insert(ProjectTable)
        .values([
          {
            id: Project.ID.make("updated"),
            worktree: abs("/vulkara-missing-updated"),
            sandboxes: [],
            time_active: old,
          },
          {
            id: Project.ID.make("active"),
            worktree: abs("/vulkara-missing-active"),
            sandboxes: [],
            time_updated: old,
          },
          {
            id: Project.ID.make("idle"),
            worktree: abs("/vulkara-missing-idle"),
            sandboxes: [],
            time_updated: old,
            time_active: old,
          },
        ])
        .run()

      yield* project.sweep()

      expect((yield* project.list()).map((item) => item.id).toSorted()).toEqual([
        Project.ID.make("active"),
        Project.ID.make("updated"),
      ])
    }),
  )

  it.effect("never archives the global project", () =>
    Effect.gen(function* () {
      const db = (yield* Database.Service).db
      const project = yield* Project.Service
      yield* db
        .insert(ProjectTable)
        .values({
          id: Project.ID.global,
          worktree: abs("/vulkara-missing-global"),
          sandboxes: [],
          time_updated: 1,
          time_active: 1,
        })
        .run()

      yield* project.sweep()

      expect((yield* project.list()).map((item) => item.id)).toEqual([Project.ID.global])
    }),
  )
})

// Backdates every Project past the sweep's recent-activity window.
const idle = Effect.fn(function* () {
  const db = (yield* Database.Service).db
  yield* db.update(ProjectTable).set({ time_updated: 1, time_active: 1 }).run()
})

function remoteID(remote: string) {
  return Project.ID.make(Hash.fast(`git-remote:${remote}`))
}

function abs(value: string) {
  return AbsolutePath.make(value)
}

function real(value: string) {
  return Effect.promise(() => fs.realpath(value)).pipe(Effect.map((value) => AbsolutePath.make(value)))
}

async function initRepo(dir: string, opts?: { commit?: boolean; remote?: string }) {
  await initGit(dir)
  if (opts?.commit) await $`git commit --allow-empty -m root`.cwd(dir).quiet()
  if (opts?.remote) await $`git remote add origin ${opts.remote}`.cwd(dir).quiet()
}

async function rootCommit(dir: string) {
  return (await $`git rev-list --max-parents=0 HEAD`.cwd(dir).text()).trim()
}

describe("Project.resolve", () => {
  it.live("creates distinct deterministic projects for exact markerless directories", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const project = yield* Project.Service
      const nested = path.join(tmp.path, "notes", "drafts")
      yield* Effect.promise(() => fs.mkdir(nested, { recursive: true }))

      const result = yield* project.resolve(abs(tmp.path))
      const repeated = yield* project.resolve(abs(`${tmp.path}${path.sep}.`))
      const child = yield* project.resolve(abs(nested))

      expect(result.id).not.toBe(Project.ID.global)
      expect(repeated.id).toBe(result.id)
      expect(child.id).not.toBe(result.id)
      expect(result.directory).toBe(yield* real(tmp.path))
      expect(child.directory).toBe(yield* real(nested))
      expect(result.canonical).toBe(result.directory)
      expect(result.previous).toBeUndefined()
      expect(result.vcs).toBeUndefined()
    }),
  )

  it.live("repository markers override markerless directory projects", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const nested = path.join(tmp.path, "packages", "app")
      yield* Effect.promise(() => fs.mkdir(nested, { recursive: true }))
      const project = yield* Project.Service
      const root = yield* project.resolve(abs(tmp.path))
      const child = yield* project.resolve(abs(nested))

      yield* Effect.promise(() => initRepo(tmp.path, { commit: true }))
      const repository = yield* project.resolve(abs(nested))

      expect(root.id).not.toBe(child.id)
      expect(repository.id).not.toBe(root.id)
      expect(repository.id).not.toBe(child.id)
      expect(repository.directory).toBe(yield* real(tmp.path))
      expect(repository.vcs?.type).toBe("git")
    }),
  )

  it.live("does not publish project updates for first or repeated resolutions", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* Effect.promise(() => initRepo(tmp.path, { commit: true, remote: "git@github.com:owner/repo.git" }))
      const project = yield* Project.Service
      const bus = yield* Bus.Service
      const updates: Project.Info[] = []
      yield* bus.subscribe(ProjectSchema.Event.Updated).pipe(
        Stream.runForEach((event) => Effect.sync(() => updates.push(event.data))),
        Effect.forkScoped({ startImmediately: true }),
      )

      yield* project.resolve(abs(tmp.path))
      yield* project.resolve(abs(tmp.path))
      yield* Effect.yieldNow

      expect(updates).toEqual([])
    }),
  )

  it.live("publishes preserved project metadata when its canonical directory is renamed", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const before = path.join(tmp.path, "before")
      const after = path.join(tmp.path, "after")
      yield* Effect.promise(() => fs.mkdir(before))
      yield* Effect.promise(() => initRepo(before, { commit: true, remote: "git@github.com:owner/repo.git" }))
      const project = yield* Project.Service
      const bus = yield* Bus.Service
      const initial = yield* project.create(abs(before))
      yield* project.update({ projectID: initial.id, name: "Preserved name" })
      const updates: Project.Info[] = []
      yield* bus.subscribe(ProjectSchema.Event.Updated).pipe(
        Stream.runForEach((event) => Effect.sync(() => updates.push(event.data))),
        Effect.forkScoped({ startImmediately: true }),
      )

      yield* Effect.promise(() => fs.rename(before, after))
      const renamed = yield* project.open(abs(after))
      yield* Effect.yieldNow

      expect(renamed.id).toBe(initial.id)
      expect(renamed.canonical).toBe(yield* real(after))
      expect(updates).toHaveLength(1)
      expect(updates).toEqual((yield* project.list()).filter((item) => item.id === initial.id))
      expect(updates[0]).toMatchObject({
        id: initial.id,
        canonical: yield* real(after),
        name: "Preserved name",
      })
    }),
  )

  it.live("keeps the registered project when its repository is renamed upstream", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* Effect.promise(() => initRepo(tmp.path, { commit: true, remote: "git@github.com:owner/before.git" }))
      const project = yield* Project.Service
      const bus = yield* Bus.Service
      const initial = yield* project.create(abs(tmp.path))
      yield* project.update({ projectID: initial.id, name: "Preserved name" })
      const updates: Project.Info[] = []
      yield* bus.subscribe(ProjectSchema.Event.Updated).pipe(
        Stream.runForEach((event) => Effect.sync(() => updates.push(event.data))),
        Effect.forkScoped({ startImmediately: true }),
      )

      yield* Effect.promise(() => $`git remote set-url origin git@github.com:owner/after.git`.cwd(tmp.path).quiet())
      const resolved = yield* project.resolve(abs(tmp.path))
      yield* Effect.yieldNow

      expect(initial.id).toBe(remoteID("github.com/owner/before"))
      expect(resolved.id).toBe(initial.id)
      expect((yield* project.list()).map((item) => item.id)).toEqual([initial.id])
      expect(updates).toEqual([])
    }),
  )

  it.live("keeps the canonical project directory when opening another clone", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const main = path.join(tmp.path, "repo")
      const clone = path.join(tmp.path, "other-clone")
      const linked = path.join(tmp.path, "linked")
      yield* Effect.promise(async () => {
        await fs.mkdir(main)
        await initRepo(main, { commit: true, remote: "git@github.com:owner/repo.git" })
        await $`git clone --no-hardlinks ${main} ${clone}`.quiet()
        await $`git remote set-url origin https://github.com/owner/repo.git`.cwd(clone).quiet()
        await $`git worktree add ${linked} -b linked`.cwd(main).quiet()
      })
      const project = yield* Project.Service
      const bus = yield* Bus.Service
      const initial = yield* project.create(abs(main))
      const updates: Project.Info[] = []
      yield* bus.subscribe(ProjectSchema.Event.Updated).pipe(
        Stream.runForEach((event) => Effect.sync(() => updates.push(event.data))),
        Effect.forkScoped({ startImmediately: true }),
      )

      for (const directory of [clone, linked, main, clone]) {
        const resolved = yield* project.resolve(abs(directory))
        expect(resolved.id).toBe(initial.id)
        expect(resolved.directory).toBe(abs(directory))
        expect(resolved.canonical).toBe(abs(directory === clone ? clone : main))
        expect((yield* project.list()).find((item) => item.id === initial.id)?.canonical).toBe(abs(main))
      }
      yield* Effect.yieldNow

      expect(updates).toEqual([])
    }),
  )

  it.live("returns git global for repo with no commits and no remote", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* Effect.promise(() => initRepo(tmp.path))
      const project = yield* Project.Service

      const result = yield* project.resolve(abs(tmp.path))

      expect(result.id).toBe(Project.ID.make("global"))
      expect(result.directory).toBe(yield* real(tmp.path))
      expect(result.canonical).toBe(result.directory)
      expect(result.previous).toBeUndefined()
      expect(result.vcs?.type).toBe("git")
    }),
  )

  it.live("falls back to root commit when origin is missing", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* Effect.promise(() => initRepo(tmp.path, { commit: true }))
      const project = yield* Project.Service

      const result = yield* project.resolve(abs(tmp.path))

      expect(result.id).toBe(Project.ID.make(yield* Effect.promise(() => rootCommit(tmp.path))))
      expect(result.directory).toBe(yield* real(tmp.path))
      expect(result.canonical).toBe(result.directory)
      expect(result.previous).toBeUndefined()
      expect(result.vcs?.type).toBe("git")
    }),
  )

  it.live("prefers normalized origin over root commit", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* Effect.promise(() => initRepo(tmp.path, { commit: true, remote: "git@github.com:Acme/App.git" }))
      const project = yield* Project.Service

      const result = yield* project.resolve(abs(tmp.path))

      expect(result.id).toBe(remoteID("github.com/Acme/App"))
      expect(result.id).not.toBe(Project.ID.make(yield* Effect.promise(() => rootCommit(tmp.path))))
      expect(result.directory).toBe(yield* real(tmp.path))
      expect(result.vcs?.type).toBe("git")
    }),
  )

  it.live("normalizes ssh and https remotes to the same id", () =>
    Effect.gen(function* () {
      const ssh = yield* tmpdirScoped()
      const https = yield* tmpdirScoped()
      yield* Effect.promise(() => initRepo(ssh.path, { commit: true, remote: "git@github.com:owner/repo.git" }))
      yield* Effect.promise(() => initRepo(https.path, { commit: true, remote: "https://github.com/owner/repo.git" }))
      const project = yield* Project.Service

      const a = yield* project.resolve(abs(ssh.path))
      const b = yield* project.resolve(abs(https.path))

      expect(a.id).toBe(remoteID("github.com/owner/repo"))
      expect(b.id).toBe(a.id)
    }),
  )

  it.live("ignores file remotes and falls back to root commit", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* Effect.promise(() => initRepo(tmp.path, { commit: true, remote: `file://${tmp.path}` }))
      const project = yield* Project.Service

      const result = yield* project.resolve(abs(tmp.path))

      expect(result.id).toBe(Project.ID.make(yield* Effect.promise(() => rootCommit(tmp.path))))
    }),
  )

  it.live("returns previous cached id from common dir", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* Effect.promise(() => initRepo(tmp.path, { commit: true, remote: "git@github.com:owner/repo.git" }))
      yield* Effect.promise(() => Bun.write(path.join(tmp.path, ".git", "opencode"), "old-id"))
      const project = yield* Project.Service

      const result = yield* project.resolve(abs(tmp.path))

      expect(result.previous).toBe(Project.ID.make("old-id"))
      expect(result.id).toBe(remoteID("github.com/owner/repo"))
    }),
  )

  it.live("does not write the cache while resolving", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* Effect.promise(() => initRepo(tmp.path, { commit: true, remote: "git@github.com:owner/repo.git" }))
      const project = yield* Project.Service

      yield* project.resolve(abs(tmp.path))

      expect(yield* Effect.promise(() => Bun.file(path.join(tmp.path, ".git", "opencode")).exists())).toBe(false)
    }),
  )

  it.live("resolves from nested directories to repo root", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* Effect.promise(() => initRepo(tmp.path, { commit: true }))
      yield* Effect.promise(() => fs.mkdir(path.join(tmp.path, "a", "b"), { recursive: true }))
      const project = yield* Project.Service

      const result = yield* project.resolve(abs(path.join(tmp.path, "a", "b")))

      expect(result.directory).toBe(yield* real(tmp.path))
    }),
  )

  it.live("prefers git when both git and mercurial metadata exist", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* Effect.promise(() => initRepo(tmp.path, { commit: true }))
      yield* Effect.promise(() => fs.mkdir(path.join(tmp.path, ".hg")))
      const project = yield* Project.Service

      const result = yield* project.resolve(abs(tmp.path))

      expect(result.vcs?.type).toBe("git")
    }),
  )

  it.live("prefers the nearest mercurial marker over an outer git repository", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const nested = path.join(tmp.path, "nested")
      yield* Effect.promise(async () => {
        await initRepo(tmp.path, { commit: true })
        await fs.mkdir(path.join(nested, ".hg"), { recursive: true })
        await fs.mkdir(path.join(nested, "app"))
      })
      const project = yield* Project.Service

      const result = yield* project.resolve(abs(path.join(nested, "app")))

      expect(result.vcs?.type).toBe("hg")
      expect(result.directory).toBe(yield* real(nested))
    }),
  )

  it.live("prefers the nearest git marker over an outer mercurial repository", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const nested = path.join(tmp.path, "nested")
      yield* Effect.promise(async () => {
        await fs.mkdir(path.join(tmp.path, ".hg"))
        await fs.mkdir(path.join(nested, "app"), { recursive: true })
        await initRepo(nested, { commit: true })
      })
      const project = yield* Project.Service

      const result = yield* project.resolve(abs(path.join(nested, "app")))

      expect(result.vcs?.type).toBe("git")
      expect(result.directory).toBe(yield* real(nested))
    }),
  )

  it.live("returns global id for unreadable mercurial metadata", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* Effect.promise(() => fs.mkdir(path.join(tmp.path, ".hg")))
      const project = yield* Project.Service

      const result = yield* project.resolve(abs(tmp.path))

      expect(result.vcs?.type).toBe("hg")
      expect(result.id).toBe(Project.ID.make("global"))
    }),
  )

  it.live("shares the canonical checkout's project with an unregistered linked worktree", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const main = path.join(tmp.path, "repo")
      const linked = path.join(tmp.path, "linked")
      yield* Effect.promise(async () => {
        await fs.mkdir(main)
        await initRepo(main, { commit: true, remote: "git@github.com:owner/repo.git" })
        await $`git worktree add ${linked} -b linked`.cwd(main).quiet()
      })
      const db = (yield* Database.Service).db
      const project = yield* Project.Service
      const id = Project.ID.make("existing-owner")
      yield* db
        .insert(ProjectTable)
        .values({ id, worktree: abs(main), vcs: "git", sandboxes: [] })
        .run()
      yield* db
        .insert(WorktreeTable)
        .values({ project_id: id, directory: abs(main) })
        .run()

      const resolved = yield* project.resolve(abs(linked))

      expect(resolved.id).toBe(id)
      expect(resolved.directory).toBe(yield* real(linked))
      expect(resolved.canonical).toBe(yield* real(main))
    }),
  )

  it.live("linked worktree returns opened worktree directory and previous from common dir", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const worktree = `${tmp.path}-worktree`
      yield* Effect.addFinalizer(() =>
        Effect.promise(() => $`rm -rf ${worktree}`.quiet().nothrow()).pipe(Effect.ignore),
      )
      yield* Effect.promise(() => initRepo(tmp.path, { commit: true, remote: "git@github.com:owner/repo.git" }))
      yield* Effect.promise(() => Bun.write(path.join(tmp.path, ".git", "opencode"), "old-id"))
      yield* Effect.promise(() => $`git worktree add ${worktree} -b test-${Date.now()}`.cwd(tmp.path).quiet())
      const project = yield* Project.Service
      const db = (yield* Database.Service).db
      const id = remoteID("github.com/owner/repo")
      yield* db
        .insert(ProjectTable)
        .values({
          id,
          worktree: abs("/stale-worktree"),
          vcs: "hg",
          name: "Preserved name",
          icon_color: "#123456",
          commands: { start: "bun dev" },
          sandboxes: [abs("/preserved-sandbox")],
          time_created: 1,
          time_updated: 1,
          time_initialized: 2,
        })
        .run()

      const result = yield* project.resolve(abs(worktree))

      expect(result.directory).toBe(yield* real(worktree))
      expect(result.canonical).toBe(yield* real(tmp.path))
      expect(result.previous).toBe(Project.ID.make("old-id"))
      expect(result.id).toBe(id)
      expect(result.vcs?.type).toBe("git")
      expect((yield* project.list()).find((item) => item.id === id)).toMatchObject({
        canonical: yield* real(tmp.path),
        vcs: "git",
        name: "Preserved name",
        icon: { color: "#123456" },
        commands: { start: "bun dev" },
        sandboxes: [abs("/preserved-sandbox")],
        time: { created: 1 },
      })
    }),
  )

  const counted = (fail?: (args: readonly string[]) => boolean) => {
    const counter = countingSpawner(fail)
    return {
      spawns: counter.spawns,
      layer: AppNodeBuilder.build(LayerNode.group([Project.node, Database.node, Bus.node]), [counter.node]),
    }
  }

  testEffect(Layer.empty).live("reuses git discovery until git metadata changes", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const nested = path.join(tmp.path, "packages", "app")
      yield* Effect.promise(async () => {
        await initRepo(tmp.path, { commit: true })
        await fs.mkdir(nested, { recursive: true })
      })
      const rootSha = Project.ID.make(yield* Effect.promise(() => rootCommit(tmp.path)))
      const { layer, spawns } = counted()
      yield* Effect.gen(function* () {
        const project = yield* Project.Service
        expect((yield* project.resolve(abs(nested))).id).toBe(rootSha)
        expect(spawns()).toBeGreaterThan(0)

        const before = spawns()
        expect((yield* project.resolve(abs(nested))).id).toBe(rootSha)
        expect((yield* project.resolve(abs(tmp.path))).id).toBe(rootSha)
        expect(spawns()).toBe(before)

        yield* Effect.promise(() => $`git remote add origin git@github.com:owner/repo.git`.cwd(tmp.path).quiet())
        expect((yield* project.resolve(abs(nested))).id).toBe(remoteID("github.com/owner/repo"))
        expect(spawns()).toBeGreaterThan(before)
      }).pipe(Effect.provide(layer))
    }),
  )

  testEffect(Layer.empty).live("does not cache a transient git failure", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* Effect.promise(() => initRepo(tmp.path, { commit: true, remote: "git@github.com:owner/repo.git" }))
      let failRemote = true
      const { layer } = counted((args) => {
        if (!failRemote || !args.includes("remote")) return false
        failRemote = false
        return true
      })
      yield* Effect.gen(function* () {
        const project = yield* Project.Service
        // Falls back like dev: the remote spawn failed, so identity comes from the root commit.
        expect((yield* project.resolve(abs(tmp.path))).id).toBe(
          Project.ID.make(yield* Effect.promise(() => rootCommit(tmp.path))),
        )
        expect((yield* project.resolve(abs(tmp.path))).id).toBe(remoteID("github.com/owner/repo"))
      }).pipe(Effect.provide(layer))
    }),
  )

  testEffect(Layer.empty).live("sees the first commit in a reftable repository", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const supported = yield* Effect.promise(
        async () => (await $`git init -q --ref-format=reftable ${tmp.path}`.nothrow().quiet()).exitCode === 0,
      )
      if (!supported) return
      yield* Effect.gen(function* () {
        const project = yield* Project.Service
        expect((yield* project.resolve(abs(tmp.path))).id).toBe(Project.ID.global)
        yield* Effect.promise(() =>
          $`git -c user.name=Test -c user.email=test@vulkara.test -c commit.gpgsign=false commit --allow-empty -qm root`
            .cwd(tmp.path)
            .quiet(),
        )
        expect((yield* project.resolve(abs(tmp.path))).id).toBe(
          Project.ID.make(yield* Effect.promise(() => rootCommit(tmp.path))),
        )
      }).pipe(Effect.provide(counted().layer))
    }),
  )
})

describe("Project.trash", () => {
  it.effect("takes a Project out of the lists until it is restored", () =>
    Effect.gen(function* () {
      const db = (yield* Database.Service).db
      const project = yield* Project.Service
      const id = Project.ID.make("trash")
      yield* db
        .insert(ProjectTable)
        .values({
          id,
          worktree: abs("/trash"),
          sandboxes: [],
          time_created: 1,
          time_updated: 1,
          time_active: 1,
        })
        .run()

      yield* TestClock.adjust(1)
      const trashed = yield* project.trash(id)
      expect(trashed.time.trashed).toBeGreaterThan(0)
      expect(yield* project.list()).toEqual([])
      expect(yield* project.list({ trashed: true })).toMatchObject([{ id, canonical: abs("/trash") }])

      // Trashing again keeps the first window instead of extending the Project's stay.
      expect((yield* project.trash(id)).time.trashed).toBe(trashed.time.trashed)

      expect((yield* project.restore(id)).time.trashed).toBeUndefined()
      expect((yield* project.list()).map((item) => item.id)).toEqual([id])
      expect(yield* project.list({ trashed: true })).toEqual([])
    }),
  )

  itSessions.effect("hides its sessions with the Project and brings back only the ones it took", () =>
    Effect.gen(function* () {
      const db = (yield* Database.Service).db
      const project = yield* Project.Service
      const store = yield* SessionStore.Service
      const bus = yield* Bus.Service
      const id = Project.ID.make("trash-sessions")
      const alone = Session.ID.make("ses_trashed_alone")
      const together = Session.ID.make("ses_trashed_with_project")
      yield* db
        .insert(ProjectTable)
        .values({
          id,
          worktree: abs("/trash-sessions"),
          sandboxes: [],
          time_created: 1,
          time_updated: 1,
          time_active: 1,
        })
        .run()
      yield* db
        .insert(SessionTable)
        .values([
          {
            id: alone,
            project_id: id,
            slug: "alone",
            directory: abs("/trash-sessions"),
            path: "",
            version: "1",
            time_trashed: 1,
          },
          {
            id: together,
            project_id: id,
            slug: "together",
            directory: abs("/trash-sessions"),
            path: "",
            version: "1",
          },
        ])
        .run()
      yield* TestClock.adjust(1_000)

      const trashed: Session.ID[] = []
      const restored: Session.ID[] = []
      yield* bus.subscribe(SessionEvent.Trashed).pipe(
        Stream.runForEach((event) => Effect.sync(() => trashed.push(event.data.sessionID))),
        Effect.forkScoped({ startImmediately: true }),
      )
      yield* bus.subscribe(SessionEvent.Restored).pipe(
        Stream.runForEach((event) => Effect.sync(() => restored.push(event.data.sessionID))),
        Effect.forkScoped({ startImmediately: true }),
      )

      yield* project.trash(id)
      yield* Effect.yieldNow

      expect(trashed).toEqual([together])
      expect((yield* store.get(together))?.time.trashed).toBeDefined()
      expect((yield* store.get(alone))?.time.trashed).toBeDefined()
      expect(yield* store.list({ project: id })).toEqual([])

      yield* project.restore(id)
      yield* Effect.yieldNow

      expect(restored).toEqual([together])
      expect((yield* store.get(together))?.time.trashed).toBeUndefined()
      // A session trashed on its own before the Project stays in the trash after the Project is restored.
      expect((yield* store.get(alone))?.time.trashed).toBeDefined()
    }),
  )

  itSessions.effect("announces every session when the Project is deleted for good", () =>
    Effect.gen(function* () {
      const db = (yield* Database.Service).db
      const project = yield* Project.Service
      const store = yield* SessionStore.Service
      const bus = yield* Bus.Service
      const id = Project.ID.make("remove-sessions")
      const sessionID = Session.ID.make("ses_remove_with_project")
      yield* db
        .insert(ProjectTable)
        .values({
          id,
          worktree: abs("/remove-sessions"),
          sandboxes: [],
          time_created: 1,
          time_updated: 1,
          time_active: 1,
          time_trashed: 1,
        })
        .run()
      yield* db
        .insert(SessionTable)
        .values({
          id: sessionID,
          project_id: id,
          slug: "remove",
          directory: abs("/remove-sessions"),
          path: "",
          version: "1",
          time_trashed: 1,
        })
        .run()
      expect(yield* store.projectSessions(id)).toEqual([sessionID])

      const deleted: Session.ID[] = []
      yield* bus.subscribe(SessionEvent.Deleted).pipe(
        Stream.runForEach((event) => Effect.sync(() => deleted.push(event.data.sessionID))),
        Effect.forkScoped({ startImmediately: true }),
      )

      yield* project.remove(id)
      yield* Effect.yieldNow

      expect(deleted).toEqual([sessionID])
      expect(yield* store.get(sessionID)).toBeUndefined()
    }),
  )

  itSessions.effect("announces sessions of Projects swept out of the trash", () =>
    Effect.gen(function* () {
      const db = (yield* Database.Service).db
      const project = yield* Project.Service
      const bus = yield* Bus.Service
      const id = Project.ID.make("sweep-sessions")
      const sessionID = Session.ID.make("ses_sweep_with_project")
      yield* db
        .insert(ProjectTable)
        .values({
          id,
          worktree: abs("/sweep-sessions"),
          sandboxes: [],
          time_created: 1,
          time_updated: 1,
          time_active: 1,
          time_trashed: Date.now() - Duration.toMillis(TRASH_RETENTION) - 1_000,
        })
        .run()
      yield* db
        .insert(SessionTable)
        .values({
          id: sessionID,
          project_id: id,
          slug: "sweep",
          directory: abs("/sweep-sessions"),
          path: "",
          version: "1",
          time_trashed: Date.now() - Duration.toMillis(TRASH_RETENTION) - 1_000,
        })
        .run()

      const deleted: Session.ID[] = []
      yield* bus.subscribe(SessionEvent.Deleted).pipe(
        Stream.runForEach((event) => Effect.sync(() => deleted.push(event.data.sessionID))),
        Effect.forkScoped({ startImmediately: true }),
      )

      yield* project.sweep()
      yield* Effect.yieldNow

      expect(deleted).toEqual([sessionID])
    }),
  )

  it.effect("deletes a Project that waited out the retention window and leaves a fresh one in the trash", () =>
    Effect.gen(function* () {
      const db = (yield* Database.Service).db
      const project = yield* Project.Service
      const now = Date.now()
      const expired = Project.ID.make("expired")
      const fresh = Project.ID.make("fresh")
      const row = (id: Project.ID, directory: string, trashed: number) => ({
        id,
        worktree: abs(directory),
        sandboxes: [],
        time_created: 1,
        time_updated: 1,
        time_active: 1,
        time_trashed: trashed,
      })
      yield* db
        .insert(ProjectTable)
        .values([
          row(expired, "/expired", now - Duration.toMillis(TRASH_RETENTION) - 1_000),
          row(fresh, "/fresh", now - Duration.toMillis(TRASH_RETENTION) + 60_000),
        ])
        .run()
      yield* db
        .insert(SessionTable)
        .values({
          id: Session.ID.make("ses_expired"),
          project_id: expired,
          slug: "expired",
          directory: abs("/expired"),
          path: "",
          version: "1",
        })
        .run()

      yield* project.sweep()

      expect(yield* project.get(expired)).toBeUndefined()
      // The sessions cascade with the row, so nothing is left behind for the lists to find again.
      expect(
        yield* db
          .select()
          .from(SessionTable)
          .where(eq(SessionTable.id, Session.ID.make("ses_expired")))
          .all(),
      ).toEqual([])
      expect((yield* project.list({ trashed: true })).map((item) => item.id)).toEqual([fresh])
    }),
  )
  it.live("resolve observes project state without writing rows or events", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const directory = path.join(tmp.path, "observed")
      yield* Effect.promise(() => fs.mkdir(directory))
      const project = yield* Project.Service
      const created = yield* project.create(abs(directory))
      const db = (yield* Database.Service).db
      yield* db.update(ProjectTable).set({ time_archived: 123 }).where(eq(ProjectTable.id, created.id)).run()
      const bus = yield* Bus.Service
      const updates: Project.Info[] = []
      yield* bus.subscribe(ProjectSchema.Event.Updated).pipe(
        Stream.runForEach((event) => Effect.sync(() => updates.push(event.data))),
        Effect.forkScoped({ startImmediately: true }),
      )

      const resolved = yield* project.resolve(abs(directory))
      yield* Effect.yieldNow

      expect(resolved.id).toBe(created.id)
      expect((yield* project.get(created.id))?.time.archived).toBe(123)
      expect(updates).toEqual([])
    }),
  )

  it.live("open refreshes registered projects without registering unknown directories", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const registered = path.join(tmp.path, "registered")
      const unknown = path.join(tmp.path, "unknown")
      yield* Effect.promise(() => Promise.all([fs.mkdir(registered), fs.mkdir(unknown)]))
      const project = yield* Project.Service
      const db = (yield* Database.Service).db
      const created = yield* project.create(abs(registered))
      yield* db.update(ProjectTable).set({ time_archived: 42 }).where(eq(ProjectTable.id, created.id)).run()

      const opened = yield* project.open(abs(registered))

      expect(opened.id).toBe(created.id)
      expect((yield* project.get(created.id))?.time.archived).toBeUndefined()
      const rows = yield* db.select().from(ProjectTable).all()
      const unknownOpened = yield* project.open(abs(unknown))
      expect(unknownOpened.directory).toBe(abs(unknown))
      expect(yield* db.select().from(ProjectTable).all()).toEqual(rows)
    }),
  )

  it.live("open leaves a registered project unchanged when its directory is missing", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const directory = path.join(tmp.path, "detached")
      yield* Effect.promise(() => fs.mkdir(directory))
      const project = yield* Project.Service
      const db = (yield* Database.Service).db
      const created = yield* project.create(abs(directory))
      yield* db
        .update(ProjectTable)
        .set({ name: "Detached", vcs: "git", time_archived: 77 })
        .where(eq(ProjectTable.id, created.id))
        .run()
      const before = yield* db.select().from(ProjectTable).where(eq(ProjectTable.id, created.id)).get()
      yield* Effect.promise(() => fs.rm(directory, { recursive: true }))
      const bus = yield* Bus.Service
      const updates: Project.Info[] = []
      yield* bus.subscribe(ProjectSchema.Event.Updated).pipe(
        Stream.runForEach((event) => Effect.sync(() => updates.push(event.data))),
        Effect.forkScoped({ startImmediately: true }),
      )

      const opened = yield* project.open(abs(directory))
      yield* Effect.yieldNow

      expect(opened.id).toBe(created.id)
      expect(yield* db.select().from(ProjectTable).where(eq(ProjectTable.id, created.id)).get()).toEqual(before)
      expect(updates).toEqual([])
    }),
  )

  it.live("ensureOwner replaces replaced owners without touching unrelated worktrees", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const directory = path.join(tmp.path, "repo")
      yield* Effect.promise(async () => {
        await fs.mkdir(directory)
        await initRepo(directory, { commit: true, remote: "git@github.com:owner/fresh.git" })
      })
      const db = (yield* Database.Service).db
      const project = yield* Project.Service
      yield* Effect.promise(() => Bun.write(path.join(directory, ".git", "vulkara"), "previous-owner"))
      const id = remoteID("github.com/owner/fresh")
      const previous = Project.ID.make("previous-owner")
      const other = Project.ID.make("other")
      yield* db
        .insert(ProjectTable)
        .values([
          { id: Project.ID.global, worktree: abs("/global"), sandboxes: [] },
          { id, worktree: abs(directory), sandboxes: [] },
          { id: previous, worktree: abs("/previous"), sandboxes: [] },
          { id: other, worktree: abs("/other"), sandboxes: [] },
        ])
        .run()
      yield* db
        .insert(WorktreeTable)
        .values([
          { project_id: Project.ID.global, directory: abs(directory) },
          { project_id: previous, directory: abs(directory) },
          { project_id: other, directory: abs(directory) },
        ])
        .run()

      const resolved = yield* project.ensureOwner(abs(directory))
      const owners = yield* db
        .select({ projectID: WorktreeTable.project_id })
        .from(WorktreeTable)
        .where(eq(WorktreeTable.directory, abs(directory)))
        .all()

      expect(resolved.id).toBe(id)
      expect(owners).toEqual(expect.arrayContaining([{ projectID: id }, { projectID: other }]))
      expect(owners).toHaveLength(2)
    }),
  )
})
