import fs from "node:fs/promises"
import path from "node:path"
import { describe, expect, spyOn } from "bun:test"
import { Deferred, Effect, Exit, Fiber, Layer, Stream } from "effect"
import { AppNodeBuilder } from "@vulkara/core/effect/app-node-builder"
import { Artifact } from "@vulkara/core/artifact"
import { Config } from "@vulkara/core/config"
import { Image } from "@vulkara/core/image"
import { KV } from "@vulkara/core/kv"
import { Location } from "@vulkara/core/location"
import { Permission } from "@vulkara/core/permission"
import { Session } from "@vulkara/core/session"
import { Tool } from "@vulkara/core/tool"
import { ArtifactTools } from "@vulkara/core/tool/plugin/artifact"
import { LayerNode } from "@vulkara/util/effect/layer-node"
import { Global } from "@vulkara/util/global"
import { Document, Info } from "@vulkara/schema/config"
import { ConfigExperimental } from "@vulkara/schema/config/experimental"
import { AbsolutePath } from "@vulkara/schema/schema"
import { tmpdirScoped } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"
import { imagePassthrough } from "./lib/image"
import { permissionLayer } from "./lib/permission"
import { codeModeListings, executeTool, registerToolPlugin, toolIdentity } from "./lib/tool"

const toolPaths = [
  "vulkara.artifact_create",
  "vulkara.artifact_read",
  "vulkara.artifact_update",
  "vulkara.artifact_delete",
]

const buildLayer = (artifactsEnabled: boolean, dir: string, replacements: LayerNode.Replacements = []) => {
  const entries = artifactsEnabled
    ? [
        new Document({
          type: "document",
          info: new Info({
            experimental: new ConfigExperimental.Info({ artifacts: true }),
          }),
        }),
      ]
    : []
  const ref = Location.Ref.make({ directory: AbsolutePath.make(dir) })
  return AppNodeBuilder.build(
    LayerNode.group([Artifact.node, Config.node, Global.node, Location.node, Permission.node, Session.node, Tool.node]),
    [
      Config.node.replace(Config.testLayer(entries)),
      Global.node.replace(Global.layerWith({ data: path.join(dir, ".data") })),
      Image.node.replace(imagePassthrough),
      Location.node.replace(Location.boundNode(ref)),
      Permission.node.replace(permissionLayer({ assert: () => Effect.void })),
      ...replacements,
    ],
  )
}

const callCodeMode = (registry: Tool.Interface, sessionID: Session.ID, name: string, input: unknown) =>
  executeTool(registry, {
    sessionID,
    ...toolIdentity,
    call: {
      type: "tool-call",
      id: `call-${name}`,
      name: "execute",
      input: { code: `return await tools.vulkara.${name}(${JSON.stringify(input)})` },
    },
  }).pipe(
    Effect.map((result) => {
      if (result.status !== "completed") {
        throw new Error(`Tool ${name} failed: ${JSON.stringify(result.error)}`)
      }
      return JSON.parse(result.content?.[0]?.type === "text" ? result.content[0].text : "")
    }),
  )

const it = testEffect(Layer.empty)

describe("experimental.artifacts service and tools", () => {
  it.live("stays disabled and hides artifact tools when experimental.artifacts is unset", () =>
    Effect.gen(function* () {
      const dir = (yield* tmpdirScoped("vulkara-artifact-off-")).path
      yield* Effect.gen(function* () {
        const artifacts = yield* Artifact.Service
        const registry = yield* Tool.Service
        expect(yield* artifacts.enabled()).toBe(false)
        expect(
          yield* artifacts
            .create({ title: "Draft", files: { "index.html": "<h1>hi</h1>" } })
            .pipe(Effect.flip),
        ).toBeInstanceOf(Artifact.DisabledError)

        yield* registerToolPlugin(ArtifactTools.Plugin, {
          event: { subscribe: () => Stream.never },
        })
        const snap = yield* registry.snapshot()
        const listed = snap.codeModeCatalog ? codeModeListings(snap.codeModeCatalog).map((item) => item.path) : []
        for (const name of toolPaths) {
          expect(listed).not.toContain(name)
        }
      }).pipe(Effect.provide(buildLayer(false, dir)))
    }),
  )

  it.live("registers custom providers, routes overrides, and runs the 4 CRUD tools", () =>
    Effect.gen(function* () {
      const dir = (yield* tmpdirScoped("vulkara-artifact-on-")).path

      yield* Effect.gen(function* () {
        const artifacts = yield* Artifact.Service
        const registry = yield* Tool.Service
        const sessions = yield* Session.Service
        const session = yield* sessions.create({
          location: Location.Ref.make({ directory: AbsolutePath.make(dir) }),
        })

        const remoteStore = new Map<Artifact.ID, Record<string, Uint8Array>>()
        yield* artifacts.transform((editor) => {
          editor.add({
            id: Artifact.ProviderID.make("cloudflare"),
            name: "Cloudflare",
            capabilities: ["static", "server-code", "sqlite", "durable-objects"],
            prompt: "Artifacts deploy to Cloudflare with SQLite and Durable Objects.",
            create: (input) =>
              Effect.sync(() => {
                remoteStore.set(input.id, { ...input.files })
                return { url: `https://cf.example.test/${input.id}/` }
              }),
            read: (id) => Effect.sync(() => remoteStore.get(id) ?? {}),
            update: (id, input) =>
              Effect.sync(() => {
                remoteStore.set(id, { ...input.files })
                return { url: `https://cf.example.test/${id}/` }
              }),
            delete: (id) =>
              Effect.sync(() => {
                remoteStore.delete(id)
              }),
          })
          editor.default.set(Artifact.ProviderID.make("cloudflare"))
        })

        yield* registerToolPlugin(ArtifactTools.Plugin, {
          event: { subscribe: () => Stream.never },
        })
        const snap = yield* registry.snapshot()
        const listings = snap.codeModeCatalog ? codeModeListings(snap.codeModeCatalog) : []
        expect(listings.map((item) => item.path)).toEqual(expect.arrayContaining(toolPaths))
        const rawTools = yield* registry.list()
        const createTool = rawTools.find((item) => item.id === "vulkara_artifact_create")
        expect(createTool?.description).toContain(
          "Default provider (cloudflare [static, server-code, sqlite, durable-objects]): Artifacts deploy to Cloudflare with SQLite and Durable Objects.",
        )
        expect(createTool?.description).toContain(
          "Other active providers (pass provider to override): local [static].",
        )

        const createdInfo = (yield* callCodeMode(registry, session.id, "artifact_create", {
          title: "Flamegraph report",
          files: {
            "index.html": "<!doctype html><script src='./assets/app.js'></script>",
            "assets/app.js": "console.log('v1')",
          },
        })) as Artifact.Info

        expect(createdInfo).toMatchObject({
          provider: "cloudflare",
          sessionID: session.id,
          title: "Flamegraph report",
          entry: "index.html",
          url: `https://cf.example.test/${createdInfo.id}/`,
        })

        const content = (yield* callCodeMode(registry, session.id, "artifact_read", {
          id: createdInfo.id,
        })) as Artifact.Content
        expect(Object.keys(content.files).toSorted()).toEqual(["assets/app.js", "index.html"])
        expect(content.files["assets/app.js"]).toBe("console.log('v1')")

        // Per-request provider override ("local") stores independently of default ("cloudflare")
        const localInfo = (yield* callCodeMode(registry, session.id, "artifact_create", {
          title: "Local scratch",
          files: { "index.html": "<h1>Notes</h1>" },
          provider: "local",
        })) as Artifact.Info
        expect(localInfo.provider).toBe(Artifact.LocalProviderID)

        // Update replaces files at the same ID and URL
        const updatedInfo = (yield* callCodeMode(registry, session.id, "artifact_update", {
          id: createdInfo.id,
          files: { "index.html": "<h1>v2</h1>" },
        })) as Artifact.Info
        expect(updatedInfo.url).toBe(createdInfo.url)

        yield* callCodeMode(registry, session.id, "artifact_delete", { id: createdInfo.id })
        expect(yield* artifacts.get(createdInfo.id).pipe(Effect.flip)).toBeInstanceOf(Artifact.NotFoundError)

        // Reject path traversal
        const traversal = yield* artifacts
          .create({
            title: "Bad path",
            files: { "../escape.html": "nope" },
          })
          .pipe(Effect.flip)
        expect(traversal).toBeInstanceOf(Artifact.InvalidError)
      }).pipe(Effect.provide(buildLayer(true, dir)))
    }),
  )

  it.live("removes local files when the artifact record cannot be stored", () =>
    Effect.gen(function* () {
      const dir = (yield* tmpdirScoped("vulkara-artifact-rollback-")).path
      const failingKV = Layer.mock(KV.Service, {
        get: () => Effect.succeed(undefined),
        set: () => Effect.die(new Error("KV unavailable")),
        remove: () => Effect.void,
      })
      yield* Effect.gen(function* () {
        const artifacts = yield* Artifact.Service
        const result = yield* artifacts
          .create({ title: "Draft", files: { "index.html": "<h1>x</h1>" } })
          .pipe(Effect.exit)
        expect(Exit.isFailure(result)).toBe(true)
        expect(
          yield* Effect.promise(() => fs.readdir(path.join(dir, ".data", "artifacts")).catch(() => [])),
        ).toEqual([])
      }).pipe(Effect.provide(buildLayer(true, dir, [KV.node.replace(failingKV)])))
    }),
  )

  it.live("retries local artifact removal when the filesystem briefly locks the directory", () =>
    Effect.gen(function* () {
      const dir = (yield* tmpdirScoped("vulkara-artifact-retry-")).path
      yield* Effect.gen(function* () {
        const artifacts = yield* Artifact.Service
        const info = yield* artifacts.create({ title: "Draft", files: { "index.html": "<h1>x</h1>" } })
        const original = fs.rm
        let attempts = 0
        const spy = spyOn(fs, "rm").mockImplementation((target, options) => {
          attempts++
          if (attempts === 1)
            return Promise.reject(Object.assign(new Error("EPERM: file is in use"), { code: "EPERM" }))
          return original(target, options)
        })
        yield* artifacts
          .remove(info.id)
          .pipe(Effect.ensuring(Effect.sync(() => spy.mockRestore())))
        expect(attempts).toBeGreaterThanOrEqual(2)
        expect(yield* artifacts.info(info.id).pipe(Effect.flip)).toBeInstanceOf(Artifact.NotFoundError)
        expect(
          yield* Effect.promise(() =>
            fs
              .stat(path.join(dir, ".data", "artifacts", info.id))
              .then(() => true)
              .catch(() => false),
          ),
        ).toBe(false)
      }).pipe(Effect.provide(buildLayer(true, dir)))
    }),
  )

  it.live("serializes concurrent operations on the same artifact", () =>
    Effect.gen(function* () {
      const dir = (yield* tmpdirScoped("vulkara-artifact-lock-")).path
      yield* Effect.gen(function* () {
        const artifacts = yield* Artifact.Service
        const providerID = Artifact.ProviderID.make("memory")
        const store = new Map<Artifact.ID, Record<string, Uint8Array>>()
        const started = yield* Deferred.make<void>()
        const gate = yield* Deferred.make<void>()
        let updates = 0
        let reads = 0
        yield* artifacts.transform((editor) => {
          editor.add({
            id: providerID,
            name: "Memory",
            capabilities: ["static"],
            prompt: "Memory artifacts.",
            create: (input) =>
              Effect.sync(() => {
                store.set(input.id, { ...input.files })
                return { url: `https://memory.example.test/${input.id}/` }
              }),
            read: (id) =>
              Effect.sync(() => {
                reads++
                return store.get(id) ?? {}
              }),
            update: (id, input) =>
              Effect.gen(function* () {
                updates++
                if (updates === 1) {
                  yield* Deferred.succeed(started, undefined)
                  yield* Deferred.await(gate)
                }
                store.set(id, { ...input.files })
                return { url: `https://memory.example.test/${id}/` }
              }),
            delete: (id) =>
              Effect.sync(() => {
                store.delete(id)
              }),
          })
          editor.default.set(providerID)
        })
        const info = yield* artifacts.create({ title: "Draft", files: { "index.html": "one" } })
        const first = yield* Effect.forkChild(
          artifacts.update(info.id, { files: { "index.html": "two" } }),
          { startImmediately: true },
        )
        yield* Deferred.await(started)
        const second = yield* Effect.forkChild(
          artifacts.update(info.id, { files: { "index.html": "three" } }),
          { startImmediately: true },
        )
        const read = yield* Effect.forkChild(artifacts.get(info.id), { startImmediately: true })
        yield* Effect.yieldNow
        expect(updates).toBe(1)
        expect(reads).toBe(0)

        yield* Deferred.succeed(gate, undefined)
        yield* Fiber.join(first)
        yield* Fiber.join(second)
        expect(updates).toBe(2)
        const content = yield* Fiber.join(read)
        expect(reads).toBe(1)
        expect(content.files["index.html"]).toBe("three")
      }).pipe(Effect.provide(buildLayer(true, dir)))
    }),
  )

  it.live("does not swallow a backup cleanup failure and still completes the update", () =>
    Effect.gen(function* () {
      const dir = (yield* tmpdirScoped("vulkara-artifact-backup-")).path
      yield* Effect.gen(function* () {
        const artifacts = yield* Artifact.Service
        const info = yield* artifacts.create({ title: "Draft", files: { "index.html": "one" } })
        const original = fs.rm
        const spy = spyOn(fs, "rm").mockImplementation((target, options) => {
          if (String(target).includes(".backup-"))
            return Promise.reject(Object.assign(new Error("EBUSY: backup in use"), { code: "EBUSY" }))
          return original(target, options)
        })
        const updated = yield* artifacts
          .update(info.id, { files: { "index.html": "two" } })
          .pipe(Effect.ensuring(Effect.sync(() => spy.mockRestore())))
        expect(updated.entry).toBe("index.html")
        expect((yield* artifacts.get(info.id)).files["index.html"]).toBe("two")
        const entries = yield* Effect.promise(() => fs.readdir(path.join(dir, ".data", "artifacts")))
        expect(entries.filter((entry) => entry.includes(".backup-"))).toHaveLength(1)
      }).pipe(Effect.provide(buildLayer(true, dir)))
    }),
  )

  it.live("interrupting creation rolls back only after its filesystem work settles", () =>
    Effect.gen(function* () {
      const dir = (yield* tmpdirScoped("vulkara-artifact-interrupt-")).path
      yield* Effect.gen(function* () {
        const artifacts = yield* Artifact.Service
        const started = Promise.withResolvers<void>()
        const release = Promise.withResolvers<void>()
        const original = fs.mkdir
        const spy = spyOn(fs, "mkdir").mockImplementation(async (target, options) => {
          started.resolve()
          await release.promise
          await original(target, options)
        })
        yield* Effect.addFinalizer(() => Effect.sync(() => spy.mockRestore()))
        const creating = yield* artifacts
          .create({ title: "Interrupted", files: { "index.html": "<h1>x</h1>" } })
          .pipe(Effect.forkScoped({ startImmediately: true }))
        yield* Effect.promise(() => started.promise)
        const cancelling = yield* Fiber.interrupt(creating).pipe(Effect.forkScoped({ startImmediately: true }))
        yield* Effect.yieldNow
        // 本地文件系统临界区不可中断：取消必须等底层写入 Promise 落定后才能完成。
        expect(creating.pollUnsafe()).toBeUndefined()
        expect(cancelling.pollUnsafe()).toBeUndefined()
        release.resolve()
        yield* Fiber.join(cancelling)
        expect(Exit.isFailure(yield* Fiber.await(creating))).toBe(true)
        spy.mockRestore()
        expect(yield* Effect.promise(() => fs.readdir(path.join(dir, ".data", "artifacts")).catch(() => []))).toEqual([])
        expect(yield* artifacts.list()).toEqual([])
      }).pipe(Effect.provide(buildLayer(true, dir)))
    }),
  )
})
