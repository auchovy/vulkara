import { Plugin } from "@vulkara/kernel/plugin"
import { App } from "@vulkara/kernel/app"
import { PluginBundle } from "@vulkara/vkx/bundle"
import { PluginInbox } from "@vulkara/kernel/plugin/inbox"
import { PluginLocal } from "@vulkara/vkx/local"
import { PluginSupervisor } from "@vulkara/kernel/plugin/supervisor"
import { PluginUpdate } from "@vulkara/kernel/plugin/update"
import { Global } from "@vulkara/util/global"
import { InvalidRequestError, PluginNotFoundError, ServiceUnavailableError } from "@vulkara/protocol/errors"
import { Cause, Effect, Exit } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { KV } from "@vulkara/kernel/kv"
import { createHash } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { Api } from "../api"
import { response } from "../location"
import { catalog, merge, readme } from "../registry"

export const PluginHandler = HttpApiBuilder.group(Api, "server.plugin", (handlers) =>
  handlers
    .handle("plugin.list", () =>
      Effect.gen(function* () {
        return yield* response(Plugin.Service.use((plugin) => plugin.list()))
      }),
    )
    .handle("plugin.gui", (ctx) =>
      Effect.gen(function* () {
        const plugins = yield* Plugin.Service
        const bundle = yield* plugins.gui(ctx.query.id)
        if (!bundle)
          return yield* new PluginNotFoundError({
            pluginID: ctx.query.id,
            message: `No active plugin with a ./gui-experimental bundle: ${ctx.query.id}`,
          })
        return yield* response(Effect.succeed(bundle))
      }),
    )
    .handle("plugin.reload", (ctx) =>
      Effect.gen(function* () {
        const plugins = yield* Plugin.Service
        const inventory = yield* plugins.list()
        const plugin = inventory.find((entry) => entry.id === ctx.payload.id)
        if (!plugin)
          return yield* new PluginNotFoundError({
            pluginID: ctx.payload.id,
            message: `Plugin is not in the current server inventory: ${ctx.payload.id}`,
          })
        // A retry clears this target's backoff and asks the supervisor to activate again; the trigger queue coalesces it
        // with any reload already waiting, so this never starts a second activation chain.
        const supervisor = yield* PluginSupervisor.Service
        yield* supervisor.retry(
          plugin.source.type === "package"
            ? plugin.source.target
            : plugin.source.type === "local"
              ? plugin.source.path
              : ctx.payload.id,
        )
        return yield* response(Effect.succeed({ id: ctx.payload.id }))
      }),
    )
    .handle("plugin.runtimeRetry", (ctx) =>
      Effect.gen(function* () {
        const plugins = yield* Plugin.Service
        const inventory = yield* plugins.list()
        const plugin = inventory.find((entry) => entry.id === ctx.payload.id)
        if (!plugin?.runtime)
          return yield* new PluginNotFoundError({
            pluginID: ctx.payload.id,
            message: `Plugin is not in the current server inventory with a runtime: ${ctx.payload.id}`,
          })
        // Retrying prepares the environment only: the plugin stays loaded, and the status changes arrive through
        // Plugin.Event.Updated like any other inventory change.
        yield* plugins.runtimeRetry(ctx.payload.id)
        return yield* response(Effect.succeed({ id: ctx.payload.id }))
      }),
    )
    .handle("plugin.inbox.list", () =>
      Effect.gen(function* () {
        const kv = yield* KV.Service
        return yield* response(PluginInbox.list(kv))
      }),
    )
    .handle("plugin.inbox.publish", (ctx) =>
      Effect.gen(function* () {
        const kv = yield* KV.Service
        const id = yield* PluginInbox.make(kv, ctx.payload.plugin).publish(ctx.payload)
        return yield* response(Effect.succeed({ id }))
      }),
    )
    .handle("plugin.inbox.mark", (ctx) =>
      Effect.gen(function* () {
        const kv = yield* KV.Service
        yield* PluginInbox.mark(kv, ctx.payload.id)
      }),
    )
    .handle("plugin.inbox.delete", (ctx) =>
      Effect.gen(function* () {
        const kv = yield* KV.Service
        yield* PluginInbox.remove(kv, ctx.payload.id)
      }),
    )
    .handle("plugin.check", (ctx) =>
      Effect.gen(function* () {
        const plugins = yield* Plugin.Service
        const inventory = yield* plugins.list()
        const targets = [
          ...new Set(inventory.flatMap((plugin) => (plugin.source.type === "package" ? [plugin.source.target] : []))),
        ].filter((target) => ctx.payload.target === undefined || target === ctx.payload.target)
        if (ctx.payload.target !== undefined && !targets.length)
          return yield* new InvalidRequestError({
            message: `Plugin package is not in the current server inventory: ${ctx.payload.target}`,
            field: "target",
          })
        const updates = yield* PluginUpdate.Service
        const outdated = new Map(
          yield* Effect.forEach(
            targets,
            (target) => updates.check(target, { refresh: true }).pipe(Effect.map((value) => [target, value] as const)),
            { concurrency: "unbounded" },
          ),
        )
        return yield* response(
          Effect.succeed(
            inventory.map((plugin) => {
              if (plugin.source.type !== "package" || !outdated.has(plugin.source.target)) return plugin
              return {
                ...plugin,
                source: {
                  type: "package" as const,
                  target: plugin.source.target,
                  ...(plugin.source.version ? { version: plugin.source.version } : {}),
                  ...(outdated.get(plugin.source.target) ? { outdated: true as const } : {}),
                  ...(plugin.source.updating ? { updating: true as const } : {}),
                },
              }
            }),
          ),
        )
      }),
    )
    .handle("plugin.local", () =>
      Effect.gen(function* () {
        const global = yield* Global.Service
        const entries = yield* Effect.promise(() => PluginLocal.list({ home: global.home }))
        return yield* response(Effect.succeed(entries))
      }),
    )
    .handle("plugin.catalog", () =>
      Effect.gen(function* () {
        const global = yield* Global.Service
        const local = yield* Effect.promise(() => PluginLocal.list({ home: global.home }))
        // A registry that is down or unconfigured must not take the local catalog with it.
        const published = yield* Effect.promise(() => catalog()).pipe(
          Effect.catch((error) =>
            Effect.logWarning("registry catalog unavailable", { cause: error }).pipe(
              Effect.as({ plugins: [], skills: [] }),
            ),
          ),
        )
        return yield* response(Effect.succeed(merge(local, published.plugins)))
      }),
    )
    .handle("plugin.readme", (ctx) =>
      Effect.gen(function* () {
        const details = yield* Effect.tryPromise({
          try: () => readme(ctx.query.id, ctx.query.version),
          catch: (error) =>
            new PluginNotFoundError({
              pluginID: ctx.query.id,
              message: error instanceof Error ? error.message : String(error),
            }),
        })
        return yield* response(Effect.succeed({ details }))
      }),
    )
    .handle("plugin.bundle", (ctx) =>
      Effect.gen(function* () {
        const global = yield* Global.Service
        const app = yield* App.Metadata
        // A published bundle is fetched and checked before anything is unpacked; a local one is used where it lies.
        const bundle = ctx.payload.bundle
        const staged = bundle
          ? yield* Effect.tryPromise({
              try: (signal) => download(bundle, signal),
              catch: (error) =>
                new InvalidRequestError({
                  message: error instanceof Error ? error.message : String(error),
                  field: "bundle",
                }),
            })
          : undefined
        const installed = yield* Effect.tryPromise({
          try: () =>
            PluginBundle.install({
              id: ctx.payload.id,
              version: ctx.payload.version,
              config: global.config,
              cwd: process.cwd(),
              home: global.home,
              vulkaraVersion: app.version,
              ...(staged ? { file: staged.file } : {}),
            }),
          catch: (error) =>
            new InvalidRequestError({
              message: error instanceof Error ? error.message : String(error),
              field: "id",
            }),
        }).pipe(
          Effect.ensuring(
            staged
              ? Effect.promise(() => staged.remove()).pipe(
                  Effect.catchCause((cause) =>
                    Effect.logWarning("failed to remove staged plugin bundle", {
                      file: staged.file,
                      cause: Cause.pretty(cause),
                    }),
                  ),
                )
              : Effect.void,
          ),
        )
        // The install only wrote files. Wait for the plugin source to reload and activate so every session's next
        // step and this response observe the same settled inventory.
        yield* settle(ctx.payload.id, true)
        return yield* response(Effect.succeed({ ...installed, id: ctx.payload.id }))
      }),
    )
    .handle("plugin.uninstall", (ctx) =>
      Effect.gen(function* () {
        const global = yield* Global.Service
        const plugins = yield* Plugin.Service
        // Run the plugin's own cleanup while its files still exist; the directory is removed next.
        yield* plugins.uninstall(Plugin.ID.make(ctx.payload.id))
        const removed = yield* Effect.tryPromise({
          try: () => PluginBundle.uninstall({ id: ctx.payload.id, home: global.home, config: global.config }),
          catch: (error) =>
            new InvalidRequestError({
              message: error instanceof Error ? error.message : String(error),
              field: "id",
            }),
        })
        yield* settle(ctx.payload.id, false)
        return yield* response(Effect.succeed({ ...removed, id: ctx.payload.id }))
      }),
    )
    .handle("plugin.update", (ctx) =>
      Effect.gen(function* () {
        const plugins = yield* Plugin.Service
        const inventory = new Set(
          (yield* plugins.list()).flatMap((plugin) => (plugin.source.type === "package" ? [plugin.source.target] : [])),
        )
        const unknown = ctx.payload.targets.filter((target) => !inventory.has(target))
        if (unknown.length)
          return yield* new InvalidRequestError({
            message: `Plugin packages are not in the current server inventory: ${unknown.join(", ")}`,
            field: "targets",
          })
        const updates = yield* PluginUpdate.Service
        // Let every update run to completion instead of interrupting the rest on the first failure.
        const failures = yield* Effect.forEach(
          ctx.payload.targets,
          (target) =>
            updates.update(target).pipe(
              Effect.exit,
              Effect.map((exit) => (Exit.isFailure(exit) ? [`${target}: ${Cause.pretty(exit.cause)}`] : [])),
            ),
          { concurrency: "unbounded" },
        ).pipe(Effect.map((results) => results.flat()))
        if (failures.length)
          return yield* new ServiceUnavailableError({
            message: `Failed to update plugin packages: ${failures.join("; ")}`,
            service: "plugin",
          })
      }),
    ),
)

/** Bounded wait until the plugin inventory reflects an install or uninstall, so callers never read the old state. */
function settle(pluginID: Plugin.ID, present: boolean) {
  return Effect.gen(function* () {
    const plugins = yield* Plugin.Service
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline) {
      const listed = (yield* plugins.list()).some((plugin) => plugin.id === pluginID)
      if (listed === present) return
      yield* Effect.sleep(100)
    }
  })
}

/** The largest bundle the store may hand over in one install, so a bad catalog cannot fill the disk. */
const MAX_BUNDLE_BYTES = 512 * 1024 * 1024

type Staged = { readonly file: string; readonly remove: () => Promise<void> }

/**
 * Fetches a published bundle before it is installed. What the catalog said about it is the whole point: a file that
 * is bigger than announced, or that hashes to something else, is refused before it can be unpacked. Redirects are not
 * followed, so a catalog cannot hand the download on to somewhere else.
 */
async function download(
  bundle: { url: string; sha256?: string; size?: number },
  signal: AbortSignal,
): Promise<Staged> {
  const url = new URL(bundle.url)

  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new Error(`A bundle must be downloaded over http or https: ${bundle.url}`)

  const limit = bundle.size ?? MAX_BUNDLE_BYTES

  if (limit > MAX_BUNDLE_BYTES) throw new Error(`This bundle claims to be larger than ${MAX_BUNDLE_BYTES} bytes.`)

  // A store that requires a token for file downloads keeps the catalog itself open; the token travels here, not in
  // the catalog URL, so it never ends up in the page a user is looking at.
  const token = process.env.VULKARA_REGISTRY_TOKEN?.trim() ?? ""
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
    ...(token === "" ? {} : { headers: { authorization: `Bearer ${token}` } }),
  })

  if (!response.ok || !response.body) {
    if (response.body) await response.body.cancel().catch(() => undefined)
    throw new Error(`Could not download the bundle: ${response.status} ${response.statusText} (${url}).`)
  }

  const reader = response.body.getReader()
  let directory: string | undefined
  const remove = () =>
    directory === undefined ? Promise.resolve() : rm(directory, { recursive: true, force: true })

  try {
    directory = await mkdtemp(path.join(tmpdir(), "vulkara-bundle-"))
    const file = path.join(directory, "bundle.vkx")
    const digest = createHash("sha256")
    const writer = Bun.file(file).writer()
    let total = 0
    let writerEnded = false
    const endWriter = async () => {
      if (writerEnded) return
      writerEnded = true
      await writer.end()
    }

    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > limit) throw new Error(`The bundle is larger than the ${limit} bytes its catalog published.`)
        digest.update(value)
        await writer.write(value)
      }
      await endWriter()
    } catch (error) {
      await endWriter().catch(() => undefined)
      throw error
    }

    const actual = digest.digest("hex")

    if (bundle.sha256 !== undefined && actual !== bundle.sha256)
      throw new Error(`The downloaded bundle is not the one its catalog published: ${actual} instead of ${bundle.sha256}.`)

    if (bundle.size !== undefined && total !== bundle.size)
      throw new Error(`The downloaded bundle is ${total} bytes, not the ${bundle.size} its catalog published.`)

    return { file, remove }
  } catch (error) {
    try {
      await remove()
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        `Could not stage the plugin bundle (${error instanceof Error ? error.message : String(error)}); temporary files could not be removed (${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)})`,
      )
    }
    throw error
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}
