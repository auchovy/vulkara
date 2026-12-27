export * as Project from "./project.js"

import { Cache, Clock, Context, Duration, Effect, Layer, Schedule, Schema, Scope } from "effect"
import { SessionEvent } from "@vulkara/schema/session-event"
import { ChildProcess } from "effect/process"
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, ne, sql } from "drizzle-orm"
import path from "path"
import { AbsolutePath, RelativePath } from "./schema.js"
import { Bus } from "./bus.js"
import { Database } from "./database/database.js"
import { Worktree } from "@vulkara/schema/worktree"
import { FSUtil } from "@vulkara/util/fs-util"
import { Git } from "./git.js"
import { AppProcess } from "@vulkara/util/process"
import { makeGlobalNode } from "@vulkara/util/effect/app-node"
import { Hash } from "@vulkara/util/hash"
import { Global } from "@vulkara/util/global"
import { PluginPaths } from "@vulkara/vkx/paths"
import { ProjectSchema } from "./project/schema.js"
import { ProjectTable, upsertProject } from "./project/sql.js"
import { ProjectIcon } from "./project/icon.js"
import { WorktreeTable } from "./worktree/sql.js"
import { SessionTable } from "./session/sql.js"

export const ID = ProjectSchema.ID
export type ID = ProjectSchema.ID

export const Vcs = ProjectSchema.Vcs
export type Vcs = ProjectSchema.Vcs

export const Current = ProjectSchema.Current
export type Current = ProjectSchema.Current

export const Info = ProjectSchema.Info
export interface Info extends Schema.Schema.Type<typeof Info> {}

export const UpdateInput = ProjectSchema.UpdateInput
export type UpdateInput = ProjectSchema.UpdateInput

export class NotFoundError extends Schema.TaggedError<NotFoundError>()("Project.NotFoundError", {
  projectID: ID,
}) {}

export class InvalidDirectoryError extends Schema.TaggedError<InvalidDirectoryError>()(
  "Project.InvalidDirectoryError",
  { directory: AbsolutePath },
) {}

export interface Resolved {
  readonly previous?: ID
  readonly id: ID
  readonly directory: AbsolutePath
  // This checkout's main directory; the stored project canonical may be another clone.
  readonly canonical: AbsolutePath
  readonly vcs?: Vcs
}

// Keep this filesystem-only; permission checks use it and should not execute VCS commands.
export const root = Effect.fn("Project.root")(
  function* (
    fs: { readonly exists: (path: string) => Effect.Effect<boolean, unknown> },
    input: AbsolutePath,
    markers: readonly string[] = [".git", ".hg"],
  ) {
    for (let current: string = input; ; current = path.dirname(current)) {
      for (const marker of markers) {
        if (yield* fs.exists(path.join(current, marker))) return AbsolutePath.make(current)
      }
      if (path.dirname(current) === current) return undefined
    }
  },
  Effect.orElseSucceed(() => undefined),
)

export const ACTIVATE_INTERVAL = 60_000
const SWEEP_INTERVAL = Duration.hours(1)
/** How long a trashed Project keeps its sessions before the sweep deletes it for good. */
export const TRASH_RETENTION = Duration.days(7)

export interface Options {
  readonly now?: () => number
}

const Now = Context.Reference<() => number>("@vulkara/Project/Now", { defaultValue: () => Date.now })

export interface ListInput {
  /** Includes archived Projects when true. */
  readonly archived?: boolean
  /** Returns only the Projects waiting in the trash when true. */
  readonly trashed?: boolean
}

export interface ActivateOptions {
  /** Forks unthrottled persistence writes into `forkIn` instead of blocking the caller. */
  readonly forkIn?: Scope.Scope
}

export interface Interface {
  readonly list: (input?: ListInput) => Effect.Effect<ReadonlyArray<Info>>
  /** Reads one Project without resolving a directory, for readers that already know the ID. */
  readonly get: (projectID: ID) => Effect.Effect<Info | undefined>
  readonly update: (input: UpdateInput) => Effect.Effect<Info, NotFoundError | InvalidDirectoryError>
  /**
   * Deletes a Project row; its worktrees, directories, permissions and remaining Sessions go with it. Callers remove
   * Sessions through `Session.remove` first so running turns stop and clients see each `session.deleted`; the cascade
   * here is the backstop. Directories on disk are never touched.
   */
  readonly remove: (projectID: ID) => Effect.Effect<void, NotFoundError>
  /**
   * Moves a Project to the trash: it leaves the lists and every session listing, and the hourly sweep deletes it for
   * good once it has waited `TRASH_RETENTION`. Moving it again keeps the original time, so hiding a Project twice does
   * not extend its stay.
   */
  readonly trash: (projectID: ID) => Effect.Effect<Info, NotFoundError>
  /** Takes a Project back out of the trash. */
  readonly restore: (projectID: ID) => Effect.Effect<Info, NotFoundError>
  /** Records Project activity for recency ordering, at most once per minute per Project. */
  readonly activate: (projectID: ID, options?: ActivateOptions) => Effect.Effect<void>
  /** Resolves the owning Project without creating a row for an unregistered directory. */
  readonly resolve: (input: AbsolutePath) => Effect.Effect<Resolved>
  /**
   * Resolves a location opened by the user, refreshing an already-registered Project (unarchiving it and tracking a
   * renamed canonical directory) without registering an unknown directory.
   */
  readonly open: (input: AbsolutePath) => Effect.Effect<Resolved>
  /** Resolves a location and guarantees its Project row exists; the single durability boundary for session placement. */
  readonly ensureOwner: (input: AbsolutePath) => Effect.Effect<Resolved>
  /** Registers a directory as a Project. Only user-initiated project creation should call this. */
  readonly create: (input: AbsolutePath) => Effect.Effect<Resolved>
  /** Archives Projects whose known directories are all gone; opening a Project unarchives it. */
  readonly sweep: () => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@vulkara/Project") {}

function fromRow(row: typeof ProjectTable.$inferSelect): Info {
  const icon =
    row.icon_url || row.icon_url_override || row.icon_color
      ? {
          url: row.icon_url ?? undefined,
          override: row.icon_url_override ?? undefined,
          color: row.icon_color ?? undefined,
        }
      : undefined
  return {
    id: row.id,
    canonical: row.worktree,
    vcs: row.vcs ?? undefined,
    name: row.name ?? undefined,
    icon,
    commands: row.commands ?? undefined,
    prompt: row.prompt ?? undefined,
    time: {
      created: row.time_created,
      updated: row.time_updated,
      active: row.time_active,
      archived: row.time_archived ?? undefined,
      trashed: row.time_trashed ?? undefined,
    },
    sandboxes: row.sandboxes,
  }
}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const now = yield* Now
    const fs = yield* FSUtil.Service
    const git = yield* Git.Service
    const proc = yield* AppProcess.Service
    const bus = yield* Bus.Service
    const global = yield* Global.Service
    // Plugin data anchors Sessions that run inside a plugin's own directory. It is app state, not a workspace, so
    // listing workspaces leaves it out; resolving and reading a Project by id still work.
    const pluginData = PluginPaths.root(global.home)
    const db = (yield* Database.Service).db
    const scope = yield* Scope.Scope

    const announcing = new Set<string>()
    // Markerless Projects beneath a repository directory are adopted when that directory gains an identity.
    const adoptedMarkerless = Effect.fnUntraced(function* (projectID: ID, directory: AbsolutePath) {
      const candidates = yield* db
        .select({ id: ProjectTable.id, directory: ProjectTable.worktree })
        .from(ProjectTable)
        .where(
          and(
            isNull(ProjectTable.vcs),
            isNull(ProjectTable.time_trashed),
            gte(ProjectTable.worktree, directory),
            lte(ProjectTable.worktree, AbsolutePath.make(directory + "\uffff")),
          ),
        )
        .all()
        .pipe(Effect.orDie)
      return yield* Effect.filter(candidates, (candidate) =>
        Effect.gen(function* () {
          if (candidate.id === projectID) return false
          if (!FSUtil.contains(directory, candidate.directory)) return false
          const found = yield* fs
            .up({ targets: [".git", ".hg"], start: candidate.directory, stop: directory, mode: "first" })
            .pipe(Effect.orElseSucceed(() => []))
          if (!found[0]) return false
          return (yield* fs.resolve(path.dirname(found[0]))) === directory
        }),
      )
    })
    const persist = Effect.fnUntraced(function* (project: Resolved) {
      const previous = yield* db
        .select({ canonical: ProjectTable.worktree })
        .from(ProjectTable)
        .where(eq(ProjectTable.id, project.id))
        .get()
        .pipe(Effect.orDie)
      yield* upsertProject(db, project).pipe(Effect.orDie)
      const unarchived = yield* db
        .update(ProjectTable)
        .set({ time_archived: null, time_updated: sql`${ProjectTable.time_updated}` })
        .where(and(eq(ProjectTable.id, project.id), isNotNull(ProjectTable.time_archived)))
        .returning()
        .get()
        .pipe(Effect.orDie)
      // Clones share a project ID; only replace a canonical directory that is gone.
      const replaced =
        previous &&
        previous.canonical !== project.canonical &&
        !(yield* fs.exists(previous.canonical).pipe(Effect.orElseSucceed(() => true)))
          ? yield* db
              .update(ProjectTable)
              .set({ worktree: project.canonical })
              .where(eq(ProjectTable.id, project.id))
              .returning()
              .get()
              .pipe(Effect.orDie)
          : undefined
      const changed = replaced ?? unarchived
      if (changed) yield* bus.publish(ProjectSchema.Event.Updated, fromRow(changed))
      yield* ProjectIcon.refresh(fs, db, project.id).pipe(
        Effect.flatMap((row) => (row ? bus.publish(ProjectSchema.Event.Updated, fromRow(row)) : Effect.void)),
        Effect.ignoreCause,
        Effect.forkIn(scope),
      )
      if (!project.vcs) return project
      const directories: Array<{ projectID: ID; directory: AbsolutePath; strategy?: Worktree.StrategyID }> = [
        { projectID: project.id, directory: project.canonical },
      ]
      if (project.directory !== project.canonical)
        directories.push({
          projectID: project.id,
          directory: project.directory,
          strategy: project.vcs.type === "git" ? Worktree.StrategyID.make("git") : undefined,
        })
      // A missing directory row means this directory's resolution is a new durable
      // fact. The row insert commits atomically with the event, so a crash between
      // checks retries on the next resolve instead of stranding the announcement.
      // The in-flight set keeps concurrent resolves from publishing the same fact
      // twice.
      for (const item of directories) {
        const key = item.projectID + "\u0000" + item.directory
        if (announcing.has(key)) continue
        announcing.add(key)
        yield* Effect.gen(function* () {
          const stored = yield* db
            .select({ directory: WorktreeTable.directory })
            .from(WorktreeTable)
            .where(and(eq(WorktreeTable.project_id, item.projectID), eq(WorktreeTable.directory, item.directory)))
            .get()
            .pipe(Effect.orDie)
          if (stored) return
          const directory = AbsolutePath.make(yield* fs.resolve(item.directory))
          const adopted = yield* adoptedMarkerless(item.projectID, directory)
          const replaced = [
            ...new Set(
              [ID.global, project.previous].filter(
                (owner): owner is ID => owner !== undefined && owner !== item.projectID,
              ),
            ),
          ]
          yield* bus.publish(
            Worktree.Event.Resolved,
            {
              projectID: item.projectID,
              directory: item.directory,
              previous: project.previous ?? ID.global,
              ...(adopted.length ? { adopted: adopted.map((candidate) => candidate.id) } : {}),
            },
            {
              commit: () =>
                Effect.gen(function* () {
                  if (replaced.length)
                    yield* db
                      .delete(WorktreeTable)
                      .where(
                        and(eq(WorktreeTable.directory, item.directory), inArray(WorktreeTable.project_id, replaced)),
                      )
                      .run()
                  yield* db
                    .insert(WorktreeTable)
                    .values({ project_id: item.projectID, directory: item.directory, strategy: item.strategy })
                    .onConflictDoNothing()
                    .run()
                }).pipe(Effect.orDie, Effect.asVoid),
            },
          )
        }).pipe(Effect.ensuring(Effect.sync(() => announcing.delete(key))))
      }
      return project
    })

    const list = Effect.fn("Project.list")(function* (input?: ListInput) {
      const rows = yield* db
        .select()
        .from(ProjectTable)
        // The trash is its own list: a trashed Project is in no other one, archived or not.
        .where(
          input?.trashed
            ? isNotNull(ProjectTable.time_trashed)
            : and(isNull(ProjectTable.time_trashed), input?.archived ? undefined : isNull(ProjectTable.time_archived)),
        )
        .orderBy(
          ...(input?.trashed
            ? [desc(ProjectTable.time_trashed), asc(ProjectTable.id)]
            : [desc(ProjectTable.time_active), asc(ProjectTable.id)]),
        )
        .all()
        .pipe(Effect.orDie)
      return rows.filter((row) => !FSUtil.contains(pluginData, row.worktree)).map(fromRow)
    })

    const get = Effect.fn("Project.get")(function* (projectID: ID) {
      const row = yield* db.select().from(ProjectTable).where(eq(ProjectTable.id, projectID)).get().pipe(Effect.orDie)
      return row ? fromRow(row) : undefined
    })

    // A project's canonical directory is where its sessions open. Repointing the project has to bring the
    // sessions that lived under the old directory along, otherwise every one of them is stranded on a
    // folder the user no longer uses — and after a move on disk, no longer has.
    const relocateSessions = Effect.fnUntraced(function* (projectID: ID, from: AbsolutePath, to: AbsolutePath) {
      const rows = yield* db
        .select({ id: SessionTable.id, directory: SessionTable.directory, path: SessionTable.path })
        .from(SessionTable)
        .where(
          and(
            eq(SessionTable.project_id, projectID),
            // A workspace session owns its own isolated directory; moving it with the project would
            // tear it away from the backend that created it.
            isNull(SessionTable.workspace_id),
            gte(SessionTable.directory, from),
            lte(SessionTable.directory, AbsolutePath.make(from + "\uffff")),
          ),
        )
        .all()
        .pipe(Effect.orDie)
      // A session's subpath is relative to the checkout that contains it, which is the folder itself only
      // when it carries no repository marker.
      const base = (yield* root(fs, to)) ?? to
      yield* Effect.forEach(
        rows,
        Effect.fnUntraced(function* (row) {
          // The range above also catches siblings that merely share the prefix.
          if (!FSUtil.contains(from, row.directory)) return
          // Preserve a session's place inside the folder when the folder moved as a whole; a session from a
          // subdirectory the new folder does not have opens at its root instead of a path that is not there.
          const mirror = path.join(to, path.relative(from, row.directory))
          const directory = AbsolutePath.make(
            (yield* fs.isDir(mirror).pipe(Effect.orElseSucceed(() => false))) ? mirror : to,
          )
          yield* bus.publish(SessionEvent.Moved, {
            sessionID: row.id,
            location: { directory },
            projectID,
            subpath: RelativePath.make(path.relative(base, directory).replaceAll("\\", "/")),
          })
        }),
        { concurrency: 1, discard: true },
      )
    })

    // A Project in the trash hides every Session in it, and clients only learn that from `session.trashed`.
    // Stamping the rows keeps them hidden after a restore of their own, and the restore threshold tells them
    // apart from Sessions that entered the trash before the Project did.
    const trashProjectSessions = Effect.fnUntraced(function* (projectID: ID) {
      const sessions = yield* db
        .select({ id: SessionTable.id })
        .from(SessionTable)
        .where(and(eq(SessionTable.project_id, projectID), isNull(SessionTable.time_trashed)))
        .all()
        .pipe(Effect.orDie)
      yield* Effect.forEach(sessions, (session) => bus.publish(SessionEvent.Trashed, { sessionID: session.id }), {
        discard: true,
      })
    })

    const restoreProjectSessions = Effect.fnUntraced(function* (projectID: ID, since: number) {
      const sessions = yield* db
        .select({ id: SessionTable.id })
        .from(SessionTable)
        .where(and(eq(SessionTable.project_id, projectID), gte(SessionTable.time_trashed, since)))
        .all()
        .pipe(Effect.orDie)
      yield* Effect.forEach(sessions, (session) => bus.publish(SessionEvent.Restored, { sessionID: session.id }), {
        discard: true,
      })
    })

    const update = Effect.fn("Project.update")(function* (input: UpdateInput) {
      const previous = yield* db
        .select({ canonical: ProjectTable.worktree })
        .from(ProjectTable)
        .where(eq(ProjectTable.id, input.projectID))
        .get()
        .pipe(Effect.orDie)
      if (!previous) return yield* new NotFoundError({ projectID: input.projectID })

      // A folder that is not there would quietly strand the project's sessions and hand it to the archive
      // sweep, so the requested directory is checked before the write instead of after.
      let canonical: AbsolutePath | undefined
      if (input.canonical !== undefined) {
        const value = input.canonical.trim()
        if (!value) return yield* new InvalidDirectoryError({ directory: AbsolutePath.make(value) })
        canonical = AbsolutePath.make(yield* fs.resolve(value))
        if (!(yield* fs.isDir(canonical).pipe(Effect.orElseSucceed(() => false))))
          return yield* new InvalidDirectoryError({ directory: canonical })
      }

      const row = yield* db
        .update(ProjectTable)
        .set({
          worktree: canonical,
          name: input.name === undefined ? undefined : input.name || null,
          icon_url_override: input.icon?.override === undefined ? undefined : input.icon.override || null,
          icon_color: input.icon?.color === undefined ? undefined : input.icon.color || null,
          commands:
            input.commands?.start === undefined
              ? undefined
              : input.commands.start
                ? { start: input.commands.start }
                : null,
          prompt: input.prompt === undefined ? undefined : input.prompt.trim() || null,
          time_updated: Date.now(),
        })
        .where(eq(ProjectTable.id, input.projectID))
        .returning()
        .get()
        .pipe(Effect.orDie)
      if (!row) return yield* new NotFoundError({ projectID: input.projectID })
      const project = fromRow(row)
      if (canonical !== undefined && canonical !== previous.canonical) {
        // A plain directory has no identity of its own, so the new path must be recorded as one of this
        // project's directories for a later resolve to keep the project instead of creating a new one.
        const added = yield* db
          .insert(WorktreeTable)
          .values({ project_id: project.id, directory: canonical })
          .onConflictDoNothing()
          .returning({ directory: WorktreeTable.directory })
          .get()
          .pipe(Effect.orDie)
        yield* relocateSessions(project.id, previous.canonical, canonical)
        if (added) yield* bus.publish(Worktree.Event.Updated, { projectID: project.id })
      }
      yield* bus.publish(ProjectSchema.Event.Updated, project)
      return project
    })

    const remove = Effect.fn("Project.remove")(function* (projectID: ID) {
      // Sessions go before the cascade deletes their rows, so clients learn each `session.deleted` instead of
      // keeping ghosts of them in lists cached before the deletion.
      const sessions = yield* db
        .select({ id: SessionTable.id })
        .from(SessionTable)
        .where(eq(SessionTable.project_id, projectID))
        .all()
        .pipe(Effect.orDie)
      const row = yield* db
        .delete(ProjectTable)
        .where(eq(ProjectTable.id, projectID))
        .returning({ id: ProjectTable.id })
        .get()
        .pipe(Effect.orDie)
      if (!row) return yield* new NotFoundError({ projectID })
      yield* bus.publish(ProjectSchema.Event.Deleted, { projectID })
      yield* Effect.forEach(
        sessions,
        (session) =>
          Effect.gen(function* () {
            yield* bus.publish(SessionEvent.Deleted, { sessionID: session.id })
            yield* bus.remove(session.id)
          }),
        { discard: true },
      )
    })

    // Trashing only moves the Project out of the lists: the row, its sessions and their history stay in the database
    // so a restore brings the whole Project back. The sweep deletes those rows once the retention window closes.
    // A second trash keeps the first timestamp, so hiding a Project twice does not extend its stay.
    const trash = Effect.fn("Project.trash")(function* (projectID: ID) {
      const existing = yield* db
        .select()
        .from(ProjectTable)
        .where(eq(ProjectTable.id, projectID))
        .get()
        .pipe(Effect.orDie)
      if (!existing) return yield* new NotFoundError({ projectID })
      if (existing.time_trashed !== null) return fromRow(existing)
      // Read the trash time from the same clock the bus stamps events with, so the sessions trashed with the Project
      // compare at or after this value when the Project is restored.
      const trashedAt = yield* Clock.currentTimeMillis
      const row = yield* db
        .update(ProjectTable)
        .set({ time_trashed: trashedAt })
        .where(and(eq(ProjectTable.id, projectID), isNull(ProjectTable.time_trashed)))
        .returning()
        .get()
        .pipe(Effect.orDie)
      if (!row) return fromRow(existing)
      const project = fromRow(row)
      yield* bus.publish(ProjectSchema.Event.Updated, project)
      yield* trashProjectSessions(projectID)
      return project
    })

    const restore = Effect.fn("Project.restore")(function* (projectID: ID) {
      const existing = yield* db
        .select({ time_trashed: ProjectTable.time_trashed })
        .from(ProjectTable)
        .where(eq(ProjectTable.id, projectID))
        .get()
        .pipe(Effect.orDie)
      if (!existing) return yield* new NotFoundError({ projectID })
      const row = yield* db
        .update(ProjectTable)
        .set({ time_trashed: null })
        .where(eq(ProjectTable.id, projectID))
        .returning()
        .get()
        .pipe(Effect.orDie)
      const project = fromRow(row)
      yield* bus.publish(ProjectSchema.Event.Updated, project)
      if (existing.time_trashed !== null) yield* restoreProjectSessions(projectID, existing.time_trashed)
      return project
    })

    const activated = new Map<ID, number>()
    const persistActivate = Effect.fn("Project.activate")(function* (projectID: ID, timestamp: number) {
      const row = yield* db
        .update(ProjectTable)
        // Activity is not a metadata edit, so keep time_updated out of the implicit bump.
        .set({ time_active: timestamp, time_updated: sql`${ProjectTable.time_updated}` })
        .where(eq(ProjectTable.id, projectID))
        .returning()
        .get()
        .pipe(Effect.orDie)
      if (row) yield* bus.publish(ProjectSchema.Event.Updated, fromRow(row))
    })
    const activate = (projectID: ID, options?: ActivateOptions): Effect.Effect<void> =>
      Effect.suspend(() => {
        const timestamp = now()
        const last = activated.get(projectID)
        if (last !== undefined && timestamp - last < ACTIVATE_INTERVAL) return Effect.void
        activated.set(projectID, timestamp)
        const write = persistActivate(projectID, timestamp)
        return options?.forkIn ? write.pipe(Effect.forkIn(options.forkIn), Effect.asVoid) : write
      })

    const cached = Effect.fnUntraced(function* (dir: string) {
      return yield* fs.readFileString(path.join(dir, "vulkara")).pipe(
        Effect.map((value) => value.trim()),
        Effect.map((value) => (value ? ID.make(value) : undefined)),
        Effect.orElseSucceed(() => undefined),
      )
    })

    const remote = Effect.fnUntraced(function* (repo: Git.Repository) {
      const origin = yield* git.remote.get(repo)
      if (!origin) return undefined
      const normalized = url(origin)
      if (!normalized) return undefined
      return ID.make(Hash.fast(`git-remote:${normalized}`))
    })

    function url(input: string) {
      const value = input.trim()
      if (!value) return undefined

      const parsed = URL.parse(value)
      if (parsed) {
        if (parsed.protocol === "file:") return undefined
        return parts(parsed.hostname, parsed.pathname)
      }
      const scp = value.match(/^([^@/:]+@)?([^/:]+):(.+)$/)
      if (scp) return parts(scp[2], scp[3])
      return undefined
    }

    function parts(host: string, name: string) {
      const pathname = name
        .replace(/^\/+/, "")
        .replace(/\.git\/?$/, "")
        .replace(/\/+$/, "")
      if (!host || !pathname) return undefined
      return `${host.toLowerCase()}/${pathname}`
    }

    const rootCommit = Effect.fnUntraced(function* (repo: Git.Repository) {
      const root = (yield* git.history.rootCommits(repo))[0]
      return root ? ID.make(root) : undefined
    })

    // Failures resolve like dev (no remote / no root / own worktree) but aren't cached.
    const gitDiscover = Effect.fnUntraced(function* (dotGit: AbsolutePath) {
      const repo = yield* git.repo.discover(AbsolutePath.make(path.dirname(dotGit)))
      if (!repo) return { resolved: undefined, cacheable: false }
      let cacheable = true
      const fallback = <A>(value: A) =>
        Effect.orElseSucceed(() => {
          cacheable = false
          return value
        })
      const previous = yield* cached(repo.commonDirectory)
      const id =
        (yield* remote(repo).pipe(fallback(undefined))) ??
        previous ??
        (yield* rootCommit(repo).pipe(fallback(undefined)))
      const canonical =
        repo.gitDirectory === repo.commonDirectory
          ? repo.worktree
          : yield* git.worktree.list(repo).pipe(
              Effect.map((items) => items.find((item) => item.kind === "main")?.directory ?? repo.worktree),
              fallback(repo.worktree),
            )
      const resolved: Resolved = {
        previous,
        id: id ?? ID.global,
        directory: repo.worktree,
        canonical,
        vcs: { type: "git" as const, store: repo.commonDirectory },
      }
      return { resolved, cacheable }
    })

    // Keyed by `.git` path plus its metadata fingerprint, so repeat resolves spawn no git.
    const gitCache = yield* Cache.make({
      capacity: 512,
      lookup: (key: string) => gitDiscover(AbsolutePath.make(key.slice(0, key.indexOf("\u0000")))),
    })

    // Mercurial identity uses the cached ID or the first root changeset; remote-derived
    // identity (the git `remote()` path) is a follow-up.
    const hgRoot = Effect.fnUntraced(function* (worktree: AbsolutePath) {
      const result = yield* proc
        .run(
          ChildProcess.make("hg", ["log", "-r", "roots(all())", "-T", "{node}\n"], {
            cwd: worktree,
            env: { HGPLAIN: "1" },
            extendEnv: true,
            stdin: "ignore",
          }),
        )
        .pipe(Effect.orElseSucceed(() => undefined))
      if (!result || result.exitCode !== 0) return undefined
      const node = result.stdout
        .toString("utf8")
        .split("\n")
        .map((item) => item.trim())
        .filter(Boolean)
        .toSorted()[0]
      return node ? ID.make(node) : undefined
    })

    const hgDiscover = Effect.fnUntraced(function* (dotHg: AbsolutePath) {
      const worktree = AbsolutePath.make(path.dirname(dotHg))
      const previous = yield* cached(dotHg)
      const id = previous ?? (yield* hgRoot(worktree))
      return {
        previous,
        id: id ?? ID.global,
        directory: worktree,
        vcs: { type: "hg" as const, store: dotHg },
      }
    })

    // A linked worktree's canonical checkout already belongs to the Project, so a worktree opened for the
    // first time shares that identity instead of deriving a new one.
    const worktreeOwner = Effect.fnUntraced(function* (project: Resolved) {
      const directories =
        project.canonical === project.directory ? [project.directory] : [project.directory, project.canonical]
      const owners = yield* db
        .select({ projectID: WorktreeTable.project_id, directory: WorktreeTable.directory })
        .from(WorktreeTable)
        .where(inArray(WorktreeTable.directory, directories))
        .all()
        .pipe(Effect.orDie)
      return owners.toSorted(
        (a, b) =>
          Number(a.projectID === ID.global) - Number(b.projectID === ID.global) ||
          Number(a.directory !== project.directory) - Number(b.directory !== project.directory) ||
          a.projectID.localeCompare(b.projectID),
      )[0]?.projectID
    })

    // Repository identity comes from the remote, so renaming a repository upstream changes the id of a
    // directory that already belongs to a Project. The directory keeps the Project that owns it, otherwise
    // the rename strands its sessions, name, and settings under the old id.
    const keepOwner = Effect.fnUntraced(function* (project: Resolved) {
      const stored = yield* db
        .select({ id: ProjectTable.id })
        .from(ProjectTable)
        .where(eq(ProjectTable.id, project.id))
        .get()
        .pipe(Effect.orDie)
      if (stored) return project
      const owner = yield* worktreeOwner(project)
      // The global fallback owns sessions only until a repository gains its real identity.
      if (owner === undefined || (owner === ID.global && project.id !== ID.global)) return project
      return { ...project, id: owner }
    })

    const discover = Effect.fnUntraced(function* (input: AbsolutePath) {
      const directory = AbsolutePath.make(yield* fs.resolve(input))
      const native = yield* fs.up({ targets: [".git", ".hg"], start: directory, mode: "first" }).pipe(
        Effect.map((matches) => matches[0]),
        Effect.orElseSucceed(() => undefined),
      )
      if (native && path.basename(native) === ".git") {
        const dotGit = AbsolutePath.make(native)
        const fingerprint = yield* git.repo.fingerprint(dotGit)
        const key = `${dotGit}\u0000${fingerprint}`
        const discovered = fingerprint
          ? yield* Cache.get(gitCache, key).pipe(
              Effect.tap((entry) => (entry.cacheable ? Effect.void : Cache.invalidate(gitCache, key))),
            )
          : yield* gitDiscover(dotGit)
        if (discovered.resolved) return yield* keepOwner(discovered.resolved)
      }

      const hg = native && path.basename(native) === ".hg" ? yield* hgDiscover(AbsolutePath.make(native)) : undefined
      if (hg) {
        return yield* keepOwner({
          ...hg,
          canonical: hg.directory,
        })
      }

      return yield* keepOwner({
        id: ID.make(Hash.fast(`directory:${directory}`)),
        directory,
        canonical: directory,
        vcs: undefined,
      })
    })

    const resolve = Effect.fn("Project.resolve")(function* (input: AbsolutePath) {
      // Resolving observes identity without writing: durable updates belong to open, ensureOwner and explicit
      // Project actions.
      return yield* discover(input)
    })

    const open = Effect.fn("Project.open")(function* (input: AbsolutePath) {
      const resolved = yield* discover(input)
      const stored = yield* db
        .select({ id: ProjectTable.id })
        .from(ProjectTable)
        .where(eq(ProjectTable.id, resolved.id))
        .get()
        .pipe(Effect.orDie)
      if (!stored) return resolved
      // A missing directory must not unarchive or rewrite a Project that discovery only observed.
      if (!(yield* fs.exists(resolved.directory).pipe(Effect.orElseSucceed(() => false)))) return resolved
      // Opening an existing Project brings it back from the archive and tracks its canonical directory, while an
      // unregistered directory stays read-only until an explicit Project or Session placement owns it.
      return yield* persist(resolved)
    })

    const ensureOwner = Effect.fn("Project.ensureOwner")(function* (input: AbsolutePath) {
      return yield* persist(yield* discover(input))
    })

    const create = Effect.fn("Project.create")(function* (input: AbsolutePath) {
      const resolved = yield* ensureOwner(input)
      // Adding the folder again is the user asking for the Project back, so it leaves the trash it may have sat in.
      const trashed = yield* db
        .select({ time_trashed: ProjectTable.time_trashed })
        .from(ProjectTable)
        .where(and(eq(ProjectTable.id, resolved.id), isNotNull(ProjectTable.time_trashed)))
        .get()
        .pipe(Effect.orDie)
      if (!trashed || trashed.time_trashed === null) return resolved
      const row = yield* db
        .update(ProjectTable)
        .set({ time_trashed: null })
        .where(eq(ProjectTable.id, resolved.id))
        .returning()
        .get()
        .pipe(Effect.orDie)
      yield* bus.publish(ProjectSchema.Event.Updated, fromRow(row))
      yield* restoreProjectSessions(resolved.id, trashed.time_trashed)
      return resolved
    })

    const sweep = Effect.fn("Project.sweep")(function* () {
      // A Project that has waited out the retention window is deleted for good: its sessions and their stored data
      // cascade with the row, and the folders on disk stay where they are.
      const expired = yield* db
        .transaction((tx) =>
          Effect.gen(function* () {
            const projects = yield* tx
              .select({ id: ProjectTable.id })
              .from(ProjectTable)
              .where(
                and(
                  isNotNull(ProjectTable.time_trashed),
                  lt(ProjectTable.time_trashed, Date.now() - Duration.toMillis(TRASH_RETENTION)),
                ),
              )
              .all()
            if (projects.length === 0) return { projects: [], sessions: [] }
            const ids = projects.map((project) => project.id)
            const sessions = yield* tx
              .select({ id: SessionTable.id })
              .from(SessionTable)
              .where(inArray(SessionTable.project_id, ids))
              .all()
            yield* tx.delete(ProjectTable).where(inArray(ProjectTable.id, ids)).run()
            return { projects: ids, sessions: sessions.map((session) => session.id) }
          }),
        )
        .pipe(Effect.orDie)
      yield* Effect.forEach(expired.projects, (projectID) => bus.publish(ProjectSchema.Event.Deleted, { projectID }), {
        discard: true,
      })
      yield* Effect.forEach(
        expired.sessions,
        (sessionID) =>
          Effect.gen(function* () {
            yield* bus.publish(SessionEvent.Deleted, { sessionID })
            yield* bus.remove(sessionID)
          }),
        { discard: true },
      )

      const cutoff = Date.now() - Duration.toMillis(SWEEP_INTERVAL)
      // Projects touched since the cutoff are left alone. Checking again in the update means a
      // resolve that moves the canonical directory mid-sweep bumps time_updated and wins.
      const idle = and(
        isNull(ProjectTable.time_archived),
        lt(ProjectTable.time_updated, cutoff),
        lt(ProjectTable.time_active, cutoff),
      )
      const projects = yield* db
        .select({ id: ProjectTable.id, canonical: ProjectTable.worktree })
        .from(ProjectTable)
        .where(and(idle, ne(ProjectTable.id, ID.global)))
        .all()
        .pipe(Effect.orDie)
      const worktrees = yield* db.select().from(WorktreeTable).all().pipe(Effect.orDie)
      // Treat unreadable paths as present so transient filesystem errors never archive a Project.
      const exists = (directory: AbsolutePath) => fs.exists(directory).pipe(Effect.orElseSucceed(() => true))
      yield* Effect.forEach(
        projects,
        Effect.fnUntraced(function* (project) {
          if (yield* exists(project.canonical)) return
          const known = worktrees.filter(
            (item) => item.project_id === project.id && item.directory !== project.canonical,
          )
          const surviving = yield* Effect.filter(known, (item) => exists(item.directory))
          // Linked worktrees carry a strategy; only another main checkout can become the canonical directory.
          const main = surviving.find((item) => !item.strategy)
          if (!main && surviving.length) return
          const row = yield* db
            .update(ProjectTable)
            .set(
              main
                ? { worktree: main.directory }
                : { time_archived: Date.now(), time_updated: sql`${ProjectTable.time_updated}` },
            )
            .where(and(eq(ProjectTable.id, project.id), idle))
            .returning()
            .get()
            .pipe(Effect.orDie)
          if (row) yield* bus.publish(ProjectSchema.Event.Updated, fromRow(row))
        }),
        { concurrency: 8, discard: true },
      )
    })

    return Service.of({
      list,
      get,
      update,
      remove,
      trash,
      restore,
      activate,
      resolve,
      open,
      ensureOwner,
      create,
      sweep,
    })
  }),
)

export function configured(options?: Options) {
  return makeGlobalNode({
    service: Service,
    layer: options?.now ? layer.pipe(Layer.provide(Layer.succeed(Now, options.now))) : layer,
    deps: [Bus.node, Database.node, FSUtil.node, Git.node, AppProcess.node, Global.node],
  })
}

export const node = configured()

export const sweepNode = makeGlobalNode({
  name: "project-archive-sweep",
  layer: Layer.effectDiscard(
    Effect.gen(function* () {
      const project = yield* Service
      yield* project
        .sweep()
        .pipe(
          Effect.ignoreCause({ log: "Error", message: "Project archive sweep failed" }),
          Effect.repeat(Schedule.spaced(SWEEP_INTERVAL)),
          Effect.forkScoped,
        )
    }),
  ),
  deps: [node],
})
