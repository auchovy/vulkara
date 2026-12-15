import { describe, expect, mock, test } from "bun:test"
import { createRequire } from "node:module"
import { createComputed, createSignal, type Accessor } from "solid-js"
import { createComponent, render } from "solid-js/web"
import type { Tab } from "@/shell/tabs/tabs"

const require = createRequire(import.meta.url)

const solid = createRequire(require.resolve("vite-plugin-solid"))

const { transformSync } = solid("@babel/core")

Bun.plugin({
  name: "composer-persistence-solid",
  setup(build) {
    build.onLoad({ filter: /\.tsx$/ }, async (args) => ({
      contents: transformSync(await Bun.file(args.path).text(), {
        filename: args.path,
        presets: [solid.resolve("babel-preset-solid"), solid.resolve("@babel/preset-typescript")],
      }).code,
      loader: "js",
    }))
  },
})

type PendingRead = {
  deferred: PromiseWithResolvers<string | null>
}

const reads: PendingRead[] = []

const stored = new Map<string, string>()

const draftStore = {
  getItem() {
    const pending = { deferred: Promise.withResolvers<string | null>() }
    reads.push(pending)

    return pending.deferred.promise
  },
  async setItem(key: string, value: string) {
    stored.set(key, value)
  },
  async removeItem(key: string) {
    stored.delete(key)
  },
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- 草稿文档在落盘前是未解析的不透明 JSON
  async setDocument(key: string, document: unknown) {
    stored.set(key, JSON.stringify(document))
  },
  async putBlob() {
    return { id: "blob", url: "blob:test" }
  },
  async getBlob() {
    return null
  },
}

let routeId: Accessor<string | undefined> = () => undefined

mock.module("@solidjs/router", () => ({
  useParams: () => ({
    get serverKey() {
      return undefined
    },
    get id() {
      return routeId()
    },
  }),
}))

mock.module("@/shell/routes/session", () => ({
  requireServerKey: (segment: string) => segment,
}))

mock.module("@/runtime/server/registry", () => ({
  ServerConnection: { key: () => "local" },
}))

mock.module("@/runtime/server/client", () => ({
  useServerSDK: () => ({ server: { type: "sidecar" }, scope: "local" }),
}))

mock.module("@/workspaces/location", () => ({
  useWorkspaceLocation: () => () => ({ directory: "/repo" }),
}))

mock.module("@/shell/tabs/tabs", () => ({
  useTabs: () => ({
    store: [],
    state: <T,>(_tab: Tab, _name: string, create: () => T) => create(),
  }),
}))

mock.module("@/runtime/platform/platform", () => ({
  usePlatform: () => ({ platform: "web", draftStore }),
}))

const { ComposerPersistenceProvider, useComposerState } = await import("@/composer/persistence")

const storedPrompt = (text: string, modelID: string, path: string) =>
  JSON.stringify({
    prompt: [{ type: "text", content: text, start: 0, end: text.length }],
    cursor: text.length,
    model: { providerID: "acme", modelID },
    context: { items: [{ type: "file", path }] },
  })

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

describe("composer persistence provider", () => {
  test("follows store updates and keeps the previous snapshot until the next scope is ready", async () => {
    const [route, setRoute] = createSignal<string | undefined>("ses-a")
    routeId = route
    let composer!: ReturnType<typeof useComposerState>

    const Probe = () => {
      composer = useComposerState()
      createComputed(() => {
        composer.current()
        composer.cursor()
        composer.model.current()
        composer.context.items()
      })

      return null
    }

    const dispose = render(
      () =>
        createComponent(ComposerPersistenceProvider, {
          get children() {
            return createComponent(Probe, {})
          },
        }),
      document.createElement("div"),
    )

    expect(reads).toHaveLength(1)
    reads[0]!.deferred.resolve(storedPrompt("alpha", "model-a", "src/a.ts"))
    await tick()

    expect(composer.current()).toEqual([{ type: "text", content: "alpha", start: 0, end: 5 }])
    expect(composer.cursor()).toBe(5)
    expect(composer.model.current()).toEqual({ providerID: "acme", modelID: "model-a" })
    expect(composer.context.items().map((item) => (item.type === "file" ? item.path : item.type))).toEqual([
      "src/a.ts",
    ])

    composer.set([{ type: "text", content: "edited", start: 0, end: 6 }], 6)
    composer.model.set({ providerID: "acme", modelID: "model-b" })
    composer.context.add({ type: "file", path: "src/b.ts" })

    expect(composer.current()).toEqual([{ type: "text", content: "edited", start: 0, end: 6 }])
    expect(composer.cursor()).toBe(6)
    expect(composer.model.current()).toEqual({ providerID: "acme", modelID: "model-b" })
    expect(composer.context.items().map((item) => (item.type === "file" ? item.path : item.type))).toEqual([
      "src/a.ts",
      "src/b.ts",
    ])

    setRoute("ses-b")

    expect(reads).toHaveLength(2)
    expect(composer.current()).toEqual([{ type: "text", content: "edited", start: 0, end: 6 }])
    expect(composer.model.current()).toEqual({ providerID: "acme", modelID: "model-b" })
    expect(composer.context.items().map((item) => (item.type === "file" ? item.path : item.type))).toEqual([
      "src/a.ts",
      "src/b.ts",
    ])

    reads[1]!.deferred.resolve(storedPrompt("beta", "model-c", "src/c.ts"))
    await tick()

    expect(composer.current()).toEqual([{ type: "text", content: "beta", start: 0, end: 4 }])
    expect(composer.cursor()).toBe(4)
    expect(composer.model.current()).toEqual({ providerID: "acme", modelID: "model-c" })
    expect(composer.context.items().map((item) => (item.type === "file" ? item.path : item.type))).toEqual([
      "src/c.ts",
    ])

    dispose()
  })
})
