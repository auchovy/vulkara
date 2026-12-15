export * as Artifact from "./artifact.js"

import { randomUUID } from "node:crypto"
import fs from "node:fs/promises"
import { renameLocked } from "./filesystem/locked.js"
import path from "node:path"
import { lookup } from "mime-types"
import {
  Capability,
  Content,
  CreateInput,
  Event,
  ID,
  Info,
  Provider,
  ProviderID,
  UpdateInput,
} from "@vulkara/schema/artifact"
import type { SessionID } from "@vulkara/schema/session-id"
import { Global } from "@vulkara/util/global"
import { makeLocationNode } from "@vulkara/util/effect/app-node"
import { Cause, Clock, Context, Effect, Exit, Layer, Option, Schema } from "effect"
import { Bus } from "./bus.js"
import { Config } from "./config.js"
import { KeyedMutex } from "./effect/keyed-mutex.js"
import { KV } from "./kv.js"
import { Location } from "./location.js"
import { Mime } from "./mime.js"
import { Session } from "./session.js"
import { State } from "./state.js"

export { Capability, Content, CreateInput, Event, ID, Info, Provider, ProviderID, UpdateInput }

export const LocalProviderID = ProviderID.make("local")
const ItemPrefix = "artifact:item:"

export interface ProviderCreateInput {
  readonly id: ID
  readonly title: string
  readonly entry: string
  readonly files: Readonly<Record<string, Uint8Array>>
  readonly sessionID?: SessionID
}

export interface ProviderUpdateInput {
  readonly title: string
  readonly entry: string
  readonly files: Readonly<Record<string, Uint8Array>>
  readonly sessionID?: SessionID
}

export interface ProviderResult {
  readonly url?: string
}

export interface ProviderImplementation {
  readonly id: ProviderID
  readonly name: string
  readonly capabilities: readonly Capability[]
  readonly prompt: string
  readonly create: (input: ProviderCreateInput) => Effect.Effect<ProviderResult, unknown>
  readonly read: (id: ID) => Effect.Effect<Readonly<Record<string, Uint8Array>>, unknown>
  readonly update: (id: ID, input: ProviderUpdateInput) => Effect.Effect<ProviderResult, unknown>
  readonly delete: (id: ID) => Effect.Effect<void, unknown>
}

export interface LocalFile {
  readonly bytes: Uint8Array
  readonly mime: string
}

export interface ProviderPrompts {
  readonly defaultProvider: {
    readonly id: ProviderID
    readonly name: string
    readonly capabilities: readonly Capability[]
    readonly prompt: string
  }
  readonly others: readonly {
    readonly id: ProviderID
    readonly name: string
    readonly capabilities: readonly Capability[]
  }[]
}

export class DisabledError extends Schema.TaggedError<DisabledError>()("Artifact.DisabledError", {}) {
  override get message() {
    return "Artifacts are disabled; set experimental.artifacts in config"
  }
}

export class NotFoundError extends Schema.TaggedError<NotFoundError>()("Artifact.NotFoundError", {
  artifactID: ID,
}) {
  override get message() {
    return `Artifact not found: ${this.artifactID}`
  }
}

export class FileMissingError extends Schema.TaggedError<FileMissingError>()("Artifact.FileMissingError", {
  artifactID: ID,
  path: Schema.String,
}) {
  override get message() {
    return `Artifact file not found: ${this.path}`
  }
}

export class ProviderNotFoundError extends Schema.TaggedError<ProviderNotFoundError>()(
  "Artifact.ProviderNotFoundError",
  {
    providerID: ProviderID,
  },
) {
  override get message() {
    return `Artifact provider not found: ${this.providerID}`
  }
}

export class InvalidError extends Schema.TaggedError<InvalidError>()("Artifact.InvalidError", {
  reason: Schema.String,
  field: Schema.optional(Schema.String),
}) {
  override get message() {
    return this.reason
  }
}

export class ProviderError extends Schema.TaggedError<ProviderError>()("Artifact.ProviderError", {
  providerID: ProviderID,
  cause: Schema.Defect(),
}) {
  override get message() {
    return this.cause instanceof Error && this.cause.message
      ? `Artifact provider ${this.providerID} failed: ${this.cause.message}`
      : `Artifact provider ${this.providerID} failed`
  }
}

export type Error =
  | DisabledError
  | NotFoundError
  | FileMissingError
  | ProviderNotFoundError
  | InvalidError
  | ProviderError
  | Session.NotFoundError

export type Editor = {
  add: (provider: ProviderImplementation) => void
  remove: (id: ProviderID) => void
  default: {
    get: () => ProviderID | undefined
    set: (providerID: ProviderID | undefined) => void
  }
}

type Data = {
  readonly providers: Map<ProviderID, ProviderImplementation>
  selection?: ProviderID
}

export interface Interface extends State.Transformable<Editor> {
  readonly enabled: () => Effect.Effect<boolean>
  readonly providers: () => Effect.Effect<readonly Provider[], DisabledError>
  readonly prompts: () => Effect.Effect<ProviderPrompts>
  readonly list: (filter?: {
    readonly sessionID?: SessionID
    readonly provider?: ProviderID
  }) => Effect.Effect<readonly Info[], DisabledError | Session.NotFoundError>
  readonly create: (input: CreateInput) => Effect.Effect<Info, Error>
  readonly get: (id: ID) => Effect.Effect<Content, DisabledError | NotFoundError | ProviderNotFoundError | ProviderError>
  readonly info: (id: ID) => Effect.Effect<Info, DisabledError | NotFoundError>
  readonly update: (id: ID, input: UpdateInput) => Effect.Effect<Info, Error>
  readonly remove: (id: ID) => Effect.Effect<void, DisabledError | NotFoundError | ProviderError>
  readonly readLocalFile: (
    id: ID,
    subpath?: string,
  ) => Effect.Effect<LocalFile, DisabledError | NotFoundError | FileMissingError | InvalidError>
}

export class Service extends Context.Service<Service, Interface>()("@vulkara/Artifact") {}

const StoredRecord = Schema.Struct({
  info: Info,
  directory: Schema.String,
  projectID: Schema.String,
})
type StoredRecord = typeof StoredRecord.Type

const decodeStoredRecord = Schema.decodeUnknownOption(StoredRecord)
const encodeStoredRecord = Schema.encodeSync(StoredRecord)
const encoder = new TextEncoder()

/** Resolves the stored directory of an artifact for HTTP routes without an explicit location query. */
export const locate = (kv: KV.Interface, id: ID) =>
  kv.get(ItemPrefix + id).pipe(
    Effect.map((stored) => {
      if (stored === undefined) return undefined
      const decoded = decodeStoredRecord(stored)
      return Option.isSome(decoded) ? decoded.value.directory : undefined
    }),
  )

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const config = yield* Config.Service
    const global = yield* Global.Service
    const kv = yield* KV.Service
    const location = yield* Location.Service
    const sessions = yield* Session.Service
    // Serialize operations on the same artifact so directory swaps and KV records cannot interleave.
    const locks = KeyedMutex.makeUnsafe<ID>()

    const rootDir = path.join(global.data, "artifacts")
    const itemDir = (id: ID) => path.join(rootDir, id)
    const requireRecord = (id: ID) =>
      loadProjectRecord(kv, id, location.project.id).pipe(
        Effect.flatMap((existing) =>
          existing ? Effect.succeed(existing) : Effect.fail(new NotFoundError({ artifactID: id })),
        ),
      )

    const localProvider: ProviderImplementation = {
      id: LocalProviderID,
      name: "Local",
      capabilities: ["static"],
      prompt:
        "Artifacts are served as HTML by this Vulkara server. Only people who can reach this server can open them.",
      create: (input) =>
        replaceDirectoryFiles(itemDir(input.id), input.files).pipe(Effect.as({ url: viewURL(input.id) })),
      read: (id) => Effect.uninterruptible(readDirectoryFiles(itemDir(id))),
      update: (id, input) => replaceDirectoryFiles(itemDir(id), input.files).pipe(Effect.as({ url: viewURL(id) })),
      delete: (id) => Effect.uninterruptible(Effect.tryPromise(() => rmLocked(itemDir(id)))),
    }

    const snapshotProviders = (data: Data) =>
      Array.from(data.providers.values(), (provider) => ({
        id: provider.id,
        name: provider.name,
        capabilities: provider.capabilities,
        selection: data.selection,
      })).toSorted((a, b) => a.id.localeCompare(b.id))

    const state = State.create<Data, Editor>({
      initial: () => ({
        providers: new Map([[LocalProviderID, localProvider]]),
      }),
      editor: (draft) => ({
        add: (provider) => {
          draft.providers.set(provider.id, provider)
        },
        remove: (id) => {
          if (id === LocalProviderID) return
          draft.providers.delete(id)
          if (draft.selection === id) draft.selection = undefined
        },
        default: {
          get: () => draft.selection,
          set: (providerID) => {
            draft.selection = providerID
          },
        },
      }),
      notify: State.changes(snapshotProviders, () => bus.publish(Event.Updated, {}).pipe(Effect.asVoid)),
    })

    const isEnabled = Effect.fn("Artifact.enabled")(function* () {
      const entries = yield* config.entries()
      return Config.latest(entries, "experimental")?.artifacts === true
    })

    const requireEnabled = () =>
      isEnabled().pipe(Effect.flatMap((on) => (on ? Effect.void : Effect.fail(new DisabledError()))))

    const activeDefaultID = () => {
      const data = state.get()
      return data.selection && data.providers.has(data.selection) ? data.selection : LocalProviderID
    }

    const resolveProvider = (requested?: ProviderID) => {
      const data = state.get()
      const target = requested ?? activeDefaultID()
      const found = data.providers.get(target)
      return found ? Effect.succeed(found) : Effect.fail(new ProviderNotFoundError({ providerID: target }))
    }

    const checkSession = (sessionID?: SessionID) =>
      sessionID === undefined ? Effect.void : sessions.get(sessionID).pipe(Effect.asVoid)

    return Service.of({
      transform: state.transform,
      reload: state.reload,
      enabled: isEnabled,
      providers: Effect.fn("Artifact.providers")(function* () {
        yield* requireEnabled()
        const defaultID = activeDefaultID()
        return Array.from(state.get().providers.values(), (provider) =>
          Provider.make({
            id: provider.id,
            name: provider.name,
            capabilities: [...provider.capabilities],
            default: provider.id === defaultID,
          }),
        ).toSorted((a, b) => Number(b.default) - Number(a.default) || a.name.localeCompare(b.name))
      }),
      prompts: Effect.fn("Artifact.prompts")(function* () {
        const defaultID = activeDefaultID()
        const defaultProvider = state.get().providers.get(defaultID) ?? localProvider
        const others = Array.from(state.get().providers.values())
          .filter((item) => item.id !== defaultProvider.id)
          .toSorted((a, b) => a.name.localeCompare(b.name))
          .map((item) => ({ id: item.id, name: item.name, capabilities: item.capabilities }))
        return {
          defaultProvider: {
            id: defaultProvider.id,
            name: defaultProvider.name,
            capabilities: defaultProvider.capabilities,
            prompt: defaultProvider.prompt,
          },
          others,
        }
      }),
      list: Effect.fn("Artifact.list")(function* (filter) {
        yield* requireEnabled()
        if (filter?.sessionID !== undefined) yield* checkSession(filter.sessionID)
        const items = yield* scanProjectInfos(kv, location.project.id)
        return items
          .filter(
            (item) =>
              (filter?.sessionID === undefined || item.sessionID === filter.sessionID) &&
              (filter?.provider === undefined || item.provider === filter.provider),
          )
          .toSorted((a, b) => b.time.updated - a.time.updated || b.id.localeCompare(a.id))
      }),
      create: Effect.fn("Artifact.create")(function* (input) {
        yield* requireEnabled()
        yield* checkSession(input.sessionID)
        const title = input.title.trim()
        if (!title) return yield* new InvalidError({ reason: "Artifact title must not be empty", field: "title" })
        const files = yield* normalizeFiles(encodeStringFiles(input.files))
        const entry = yield* resolveEntry(files, input.entry)
        const provider = yield* resolveProvider(input.provider)
        const id = ID.create()
        const now = yield* Clock.currentTimeMillis
        let committed = false
        return yield* Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            // provider.create 期间恢复可中断，让取消在本地文件系统临界区落定后立即生效并进入回滚。
            const created = yield* restore(
              provider
                .create({ id, title, entry, files, sessionID: input.sessionID })
                .pipe(Effect.mapError((cause) => new ProviderError({ providerID: provider.id, cause }))),
            )
            const info = Info.make({
              id,
              provider: provider.id,
              ...(input.sessionID === undefined ? {} : { sessionID: input.sessionID }),
              title,
              entry,
              url: created.url ?? viewURL(id),
              time: { created: now, updated: now },
            })
            // KV 提交是提交点：位于不可中断区域；写成功后才标记 committed，随后到达的中断不再回滚文件。
            yield* kv.set(
              ItemPrefix + id,
              encodeStoredRecord({
                info,
                directory: location.directory,
                projectID: location.project.id,
              }),
            )
            committed = true
            return info
          }),
        ).pipe(
          // 从 provider.create 开始到 KV 提交之前失败或中断，都要等创建落定后回滚，避免留下无记录产物。
          Effect.onExit((exit) =>
            Exit.isSuccess(exit) || committed
              ? Effect.void
              : Effect.uninterruptible(
                  provider.delete(id).pipe(
                    Effect.catchCause((cause) =>
                      Effect.logWarning("artifact creation rollback failed", {
                        artifactID: id,
                        provider: provider.id,
                        cause: Cause.pretty(cause),
                      }),
                    ),
                  ),
                ),
          ),
        )
      }),
      info: Effect.fn("Artifact.info")(function* (id) {
        yield* requireEnabled()
        return yield* locks.withLock(id)(
          Effect.gen(function* () {
            const existing = yield* requireRecord(id)
            return existing.info
          }),
        )
      }),
      get: Effect.fn("Artifact.get")(function* (id) {
        yield* requireEnabled()
        return yield* locks.withLock(id)(
          Effect.gen(function* () {
            const existing = yield* requireRecord(id)
            const provider = yield* resolveProvider(existing.info.provider)
            const raw = yield* provider
              .read(id)
              .pipe(Effect.mapError((cause) => new ProviderError({ providerID: provider.id, cause })))
            return Content.make({
              info: existing.info,
              files: decodeReadFiles(raw),
            })
          }),
        )
      }),
      update: Effect.fn("Artifact.update")(function* (id, input) {
        yield* requireEnabled()
        yield* checkSession(input.sessionID)
        return yield* locks.withLock(id)(
          Effect.gen(function* () {
            const existing = yield* requireRecord(id)
            const title = input.title === undefined ? existing.info.title : input.title.trim()
            if (!title) return yield* new InvalidError({ reason: "Artifact title must not be empty", field: "title" })
            const files = yield* normalizeFiles(encodeStringFiles(input.files))
            const entry = yield* resolveEntry(
              files,
              input.entry ?? (files[existing.info.entry] ? existing.info.entry : undefined),
            )
            const provider = yield* resolveProvider(existing.info.provider)
            const now = yield* Clock.currentTimeMillis
            const sessionID = input.sessionID ?? existing.info.sessionID
            const updated = yield* provider
              .update(id, { title, entry, files, sessionID })
              .pipe(Effect.mapError((cause) => new ProviderError({ providerID: provider.id, cause })))
            const info = Info.make({
              id,
              provider: existing.info.provider,
              ...(sessionID === undefined ? {} : { sessionID }),
              title,
              entry,
              url: updated.url ?? existing.info.url,
              time: { created: existing.info.time.created, updated: now },
            })
            yield* kv.set(
              ItemPrefix + id,
              encodeStoredRecord({
                info,
                directory: existing.directory,
                projectID: existing.projectID,
              }),
            )
            return info
          }),
        )
      }),
      remove: Effect.fn("Artifact.remove")(function* (id) {
        yield* requireEnabled()
        return yield* locks.withLock(id)(
          Effect.gen(function* () {
            const existing = yield* requireRecord(id)
            const provider = state.get().providers.get(existing.info.provider)
            if (provider) {
              yield* provider
                .delete(id)
                .pipe(Effect.mapError((cause) => new ProviderError({ providerID: provider.id, cause })))
            }
            yield* kv.remove(ItemPrefix + id)
          }),
        )
      }),
      readLocalFile: Effect.fn("Artifact.readLocalFile")(function* (id, subpath) {
        yield* requireEnabled()
        return yield* locks.withLock(id)(
          Effect.gen(function* () {
            const existing = yield* requireRecord(id)
            if (existing.info.provider !== LocalProviderID) {
              return yield* new InvalidError({
                reason: `Artifact ${id} is hosted by provider "${existing.info.provider}", not the local server`,
                field: "artifactID",
              })
            }
            const requested = subpath?.trim() ? yield* normalizePath(subpath) : existing.info.entry
            const target = path.join(itemDir(id), ...requested.split("/"))
            const exists = yield* Effect.uninterruptible(
              Effect.promise(() =>
                fs
                  .stat(target)
                  .then((stat) => stat.isFile())
                  .catch(() => false),
              ),
            )
            if (!exists) return yield* new FileMissingError({ artifactID: id, path: requested })
            const bytes = yield* Effect.uninterruptible(
              Effect.promise(() => fs.readFile(target).then((buf) => new Uint8Array(buf))),
            )
            return { bytes, mime: detectFileMime(requested, bytes) }
          }),
        )
      }),
    })
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [Bus.node, Config.node, Global.node, KV.node, Location.node, Session.node],
})

function encodeStringFiles(files: Readonly<Record<string, string>>) {
  return Object.fromEntries(Object.entries(files).map(([filePath, content]) => [filePath, encoder.encode(content)]))
}

function decodeReadFiles(files: Readonly<Record<string, Uint8Array>>) {
  const decoder = new TextDecoder()
  return Object.fromEntries(Object.entries(files).map(([filePath, bytes]) => [filePath, decoder.decode(bytes)]))
}

function detectFileMime(filePath: string, bytes: Uint8Array) {
  const byName = lookup(filePath)
  if (typeof byName === "string") {
    return byName.startsWith("text/") || byName === "application/javascript" || byName === "application/json"
      ? `${byName}; charset=utf-8`
      : byName
  }
  return Mime.detect(bytes)
}

function normalizePath(raw: string): Effect.Effect<string, InvalidError> {
  const trimmed = raw
    .replaceAll("\\", "/")
    .replace(/^(?:\.\/)+/u, "")
    .replace(/^\/+/u, "")
  if (!trimmed || trimmed.includes("\0")) {
    return Effect.fail(
      new InvalidError({ reason: `Invalid artifact file path: ${JSON.stringify(raw)}`, field: "files" }),
    )
  }
  const segments = trimmed.split("/")
  if (segments.some((part) => !part || part === "." || part === "..")) {
    return Effect.fail(
      new InvalidError({ reason: `Artifact file path must stay relative: ${JSON.stringify(raw)}`, field: "files" }),
    )
  }
  return Effect.succeed(segments.join("/"))
}

function normalizeFiles(files: Readonly<Record<string, Uint8Array>>) {
  return Effect.gen(function* () {
    const entries = Object.entries(files)
    if (entries.length === 0) {
      return yield* new InvalidError({ reason: "Artifact must include at least one file", field: "files" })
    }
    const normalized = new Map<string, Uint8Array>()
    for (const [rawPath, content] of entries) {
      const clean = yield* normalizePath(rawPath)
      normalized.set(clean, content)
    }
    return Object.fromEntries(normalized)
  })
}

function resolveEntry(files: Readonly<Record<string, Uint8Array>>, requested?: string) {
  if (requested !== undefined) {
    return normalizePath(requested).pipe(
      Effect.flatMap((clean) =>
        files[clean] !== undefined
          ? Effect.succeed(clean)
          : Effect.fail(new InvalidError({ reason: `Entry file not found in files: ${clean}`, field: "entry" })),
      ),
    )
  }
  if (files["index.html"] !== undefined) return Effect.succeed("index.html")
  if (files["index.md"] !== undefined) return Effect.succeed("index.md")
  const keys = Object.keys(files)
  if (keys.length === 1 && keys[0] !== undefined) return Effect.succeed(keys[0])
  return Effect.fail(
    new InvalidError({
      reason: 'Include "index.html" or "index.md", or specify "entry" when publishing multiple files',
      field: "entry",
    }),
  )
}

function viewURL(id: ID) {
  return `/api/experimental/artifacts/${encodeURIComponent(id)}/view/`
}

function loadProjectRecord(kv: KV.Interface, id: ID, projectID: string) {
  return kv.get(ItemPrefix + id).pipe(
    Effect.map((stored) => {
      if (stored === undefined) return undefined
      const decoded = Option.getOrUndefined(decodeStoredRecord(stored))
      return decoded?.projectID === projectID ? decoded : undefined
    }),
  )
}

function scanProjectInfos(kv: KV.Interface, projectID: string) {
  return Effect.gen(function* () {
    const results: Info[] = []
    let after: string | undefined
    while (true) {
      const page = yield* kv.scan({ prefix: ItemPrefix, after, limit: 500 })
      results.push(
        ...page.entries.flatMap((entry) => {
          const decoded = decodeStoredRecord(entry.value)
          return Option.isSome(decoded) && decoded.value.projectID === projectID ? [decoded.value.info] : []
        }),
      )
      if (!page.next) return results
      after = page.next
    }
  })
}

function replaceDirectoryFiles(baseDir: string, files: Readonly<Record<string, Uint8Array>>) {
  // Effect.tryPromise 的 Promise 不可取消；持锁期间必须等底层文件操作落定后再响应中断，锁才会覆盖整个临界区。
  return Effect.uninterruptible(Effect.tryPromise(() => replaceDirectory(baseDir, files))).pipe(
    Effect.tap((warnings) =>
      Effect.forEach(
        warnings,
        (warning) => Effect.logWarning("artifact directory cleanup failed", warning),
        { discard: true },
      ),
    ),
    Effect.asVoid,
  )
}

type CleanupWarning = { readonly directory: string; readonly error: string }

async function replaceDirectory(baseDir: string, files: Readonly<Record<string, Uint8Array>>) {
  const parent = path.dirname(baseDir)
  await fs.mkdir(parent, { recursive: true })
  const nonce = randomUUID()
  const staging = `${baseDir}.staging-${nonce}`
  const backup = `${baseDir}.backup-${nonce}`
  const warnings: CleanupWarning[] = []
  try {
    await fs.mkdir(staging, { recursive: true })
    await Promise.all(
      Object.entries(files).map(async ([rel, bytes]) => {
        const dest = path.join(staging, ...rel.split("/"))
        await fs.mkdir(path.dirname(dest), { recursive: true })
        await fs.writeFile(dest, bytes)
      }),
    )
    const hadExisting = await pathExists(baseDir)
    if (hadExisting) await renameLocked(baseDir, backup)
    try {
      await renameLocked(staging, baseDir)
    } catch (error) {
      if (hadExisting) {
        try {
          await renameLocked(backup, baseDir)
        } catch (rollbackError) {
          throw new AggregateError(
            [error, rollbackError],
            `Artifact directory update failed (${errorMessage(error)}); the previous directory could not be restored (${errorMessage(rollbackError)})`,
          )
        }
      }
      throw error
    }
    if (hadExisting) {
      try {
        await rmLocked(backup)
      } catch (error) {
        warnings.push({ directory: backup, error: errorMessage(error) })
      }
    }
  } catch (error) {
    try {
      await rmLocked(staging)
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        `Artifact directory update failed (${errorMessage(error)}); staging cleanup failed (${errorMessage(cleanupError)} for ${staging})`,
      )
    }
    throw error
  }
  return warnings
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

function errorCode(error: unknown) {
  return error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined
}

async function pathExists(target: string) {
  try {
    await fs.stat(target)
    return true
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false
    throw error
  }
}

const removeLockedCodes = new Set(["EPERM", "EBUSY", "EACCES", "EAGAIN"])
const removeAttempts = 8

// Windows 会在文件刚关闭或被杀毒软件扫描时短暂拒绝删除；有界重试清掉占用，持续失败则按原错误抛出。
async function rmLocked(target: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      await fs.rm(target, { recursive: true, force: true })
      return
    } catch (error) {
      const code = errorCode(error)
      if (attempt >= removeAttempts || !code || !removeLockedCodes.has(code)) throw error
      await Bun.sleep(attempt * 50)
    }
  }
}

function readDirectoryFiles(baseDir: string) {
  return Effect.promise(async () => {
    const out: Record<string, Uint8Array> = {}
    const walk = async (current: string, prefix: string): Promise<void> => {
      const entries = await fs.readdir(current, { withFileTypes: true }).catch(() => [])
      await Promise.all(
        entries.map(async (entry) => {
          const rel = prefix ? `${prefix}/${entry.name}` : entry.name
          const full = path.join(current, entry.name)
          if (entry.isDirectory()) return walk(full, rel)
          if (entry.isFile()) out[rel] = new Uint8Array(await fs.readFile(full))
        }),
      )
    }
    await walk(baseDir, "")
    return out
  })
}
