import { expect } from "bun:test"
import { cp } from "node:fs/promises"
import path from "node:path"
import {
  Brand,
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Logger,
  Option,
  Schedule,
  Schema,
  Scope,
  Stream,
} from "effect"
import { TestClock } from "effect/testing"
import { Agent } from "@vulkara/schema/agent"
import { Session } from "@vulkara/schema/session"
import { SessionMessage } from "@vulkara/schema/session-message"
import { AppNodeBuilder } from "@vulkara/core/effect/app-node-builder"
import { Watcher } from "@vulkara/core/filesystem/watcher"
import { Plugin } from "@vulkara/core/plugin"
import { PluginModule } from "@vulkara/core/plugin/module"
import { Rpc } from "@vulkara/core/rpc"
import { Tool } from "@vulkara/core/tool"
import { execute } from "@vulkara/core/tool/runtime"
import { Global } from "@vulkara/util/global"
import { Npm } from "@vulkara/util/npm"
import { createForeignPackageFilter, ensurePluginRuntime } from "@vulkara/vix/runtime"
import {
  createLoader,
  discoverPluginRuntimeSpecifiers,
  loadRuntimeModules,
  pluginRuntimeLoaderCode,
} from "@vulkara/vix/runtime-modules"
import { tempGlobalLayer } from "../fixture/global"
import { setOrganizationPolicy } from "../fixture/policy"
import { tmpdirScoped } from "../fixture/tmpdir"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "./fixture"

ensurePluginRuntime()

const it = testEffect(
  Layer.mergeAll(
    PluginTestLayer,
    AppNodeBuilder.build(Npm.node, [Global.node.replace(tempGlobalLayer)]),
    Watcher.layer().pipe(Layer.provide(Watcher.nativeLayer)),
  ),
)

it.live("logs a legacy entry as a warning instead of surfacing it anywhere else", () =>
  Effect.gen(function* () {
    const directory = yield* tmpdirScoped()
    yield* Effect.promise(() =>
      Bun.write(path.join(directory.path, "index.ts"), 'export default { id: "legacy-entry", async setup() {} }'),
    )
    const modules = yield* PluginModule.make()
    const warnings: unknown[] = []
    const loaded = yield* modules.load({ type: "add", target: directory.path, options: {} }).pipe(
      Effect.provide(
        Logger.layer([
          Logger.make((entry) => {
            if (entry.logLevel !== "Warn") return
            if (JSON.stringify(entry.message).includes("plugin uses a legacy entry")) warnings.push(entry.message)
          }),
        ]),
      ),
    )
    expect(loaded).toMatchObject({ id: "legacy-entry" })
    // The fallback is visible to the developer in the server log, with the path to replace.
    expect(warnings).toHaveLength(1)
    expect(JSON.stringify(warnings[0])).toContain("index")
    expect(JSON.stringify(warnings[0])).toContain("server/main")
  }),
)

it.live("watches creation of an external helper with missing parent directories", () =>
  Effect.gen(function* () {
    const directory = yield* tmpdirScoped()
    const entry = path.join(directory.path, "plugin/index.ts")
    yield* Effect.promise(() => Bun.write(entry, 'export { default } from "../shared/new/nested/helper.ts"'))
    const modules = yield* PluginModule.make()
    const operation = { type: "add" as const, target: path.dirname(entry), options: {} }
    expect(Exit.isFailure(yield* modules.load(operation).pipe(Effect.exit))).toBe(true)
    const changed = yield* modules
      .changes()
      .pipe(Stream.runHead, Effect.timeout("5 seconds"), Effect.forkScoped({ startImmediately: true }))
    yield* Effect.promise(() =>
      Bun.write(
        path.join(directory.path, "shared/new/nested/helper.ts"),
        'export default { id: "appeared", async setup() {} }',
      ),
    )
    yield* Fiber.join(changed)
    const loaded = yield* modules.load(operation)
    expect(loaded).toMatchObject({ id: "appeared" })
  }),
)

it.live("runs a plugin's deprecated setup entry as its activate", () =>
  Effect.gen(function* () {
    const directory = yield* tmpdirScoped()
    const mark = path.join(directory.path, "activated")
    yield* Effect.promise(() =>
      Bun.write(
        path.join(directory.path, "index.ts"),
        `export default { id: "legacy-setup", async setup() { await Bun.write(${JSON.stringify(mark)}, "ok") } }`,
      ),
    )
    const modules = yield* PluginModule.make()
    const loaded = yield* modules.load({ type: "add" as const, target: directory.path, options: {} })
    expect(loaded).toMatchObject({ id: "legacy-setup" })
    if (!("id" in loaded)) return yield* Effect.die("expected a loaded plugin")
    const plugins = yield* Plugin.Service
    yield* plugins.activate([loaded])
    expect(yield* Effect.promise(() => Bun.file(mark).exists())).toBe(true)
  }),
)

it.live("interrupts pending watcher setup when the loader scope closes during module evaluation", () =>
  Effect.gen(function* () {
    const directory = yield* tmpdirScoped()
    const entry = path.join(directory.path, "index.ts")
    const entered = path.join(directory.path, "entered")
    const release = path.join(directory.path, "release")
    const started = yield* Deferred.make<void>()
    const stopped = yield* Deferred.make<void>()
    const gate = yield* Deferred.make<void>()
    const scope = yield* Scope.make()
    yield* Effect.addFinalizer(() =>
      Effect.promise(() => Bun.write(release, "release")).pipe(
        Effect.andThen(Deferred.succeed(gate, undefined)),
        Effect.andThen(Scope.close(scope, Exit.void)),
      ),
    )
    yield* Effect.promise(() =>
      Bun.write(
        entry,
        `
        await Bun.write(${JSON.stringify(entered)}, "entered")
        while (!(await Bun.file(${JSON.stringify(release)}).exists())) await Bun.sleep(5)
        export default { id: "pending", async setup() {} }
      `,
      ),
    )
    const modules = yield* PluginModule.make().pipe(
      Effect.provideService(Scope.Scope, scope),
      Effect.provideService(Watcher.Service, {
        subscribe: () =>
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(gate)),
            Effect.ensuring(Deferred.succeed(stopped, undefined)),
            Effect.as(Stream.never),
          ),
      }),
    )
    yield* modules.load({ type: "add", target: directory.path, options: {} }).pipe(Effect.forkIn(scope))
    yield* Deferred.await(started)
    yield* Effect.promise(() => Bun.file(entered).exists()).pipe(
      Effect.repeat({ until: (exists) => exists, schedule: Schedule.spaced("5 millis") }),
      Effect.timeout("2 seconds"),
    )
    yield* Scope.close(scope, Exit.void)
    expect(yield* Deferred.isDone(stopped)).toBe(true)
    yield* Effect.promise(() => Bun.write(release, "release"))
    // Let the uncancellable native import finish; Bun's test runner detects unhandled rejections.
    yield* Effect.promise(() => Bun.sleep(50))
  }),
)

it.live(
  "loads plugins and their transitive dependencies against the host's Effect and @vulkara/vix instances",
  () =>
    Effect.gen(function* () {
      const directory = yield* tmpdirScoped()
      const pluginDir = path.join(directory.path, "plugin")
      const pluginEffectDir = path.join(pluginDir, "node_modules/effect")
      const hostEffectDir = path.dirname(Bun.resolveSync("effect/package.json", import.meta.dir))

      yield* Effect.promise(async () => {
        await cp(path.join(hostEffectDir, "dist"), path.join(pluginEffectDir, "dist"), {
          recursive: true,
          filter: (src) =>
            !src.endsWith(".d.ts") && !src.endsWith(".map") && !/httpApi(?:Scalar|Swagger)\.js$/.test(src),
        })
        const pkg = { ...(await Bun.file(path.join(hostEffectDir, "package.json")).json()), version: "4.0.0-rc.111" }

        // Sabotage the plugin's own Effect copy with the version-skew failure modes so loading it would crash:
        // 1. Effect.log reading an incompatible fiber log-level property (crashing host logger with logLevel.toUpperCase)
        // 2. Effect.runPromise calling fiber.succeedWith on a host fiber
        // 3. Schema.withDecodingDefault / Schema.Int / Schema.isPattern / Schema.Trim using foreign parser sentinels
        const internalEffectPath = path.join(pluginEffectDir, "dist/internal/effect.js")
        const originalInternalEffect = await Bun.file(internalEffectPath).text()
        const logPattern =
          /const logLevel = level \?\? fiber\.(?:currentLogLevel|cache\.logLevel);\r?\n\s*if \(isLogLevelGreaterThan\(fiber\.(?:minimumLogLevel|cache\.minimumLogLevel), logLevel\)\) \{/
        const runPromisePattern = /const runPromiseExit = runPromiseExitWith\(context\);/
        expect(logPattern.test(originalInternalEffect)).toBe(true)
        expect(runPromisePattern.test(originalInternalEffect)).toBe(true)

        await writeFiles(pluginDir, {
          "node_modules/effect/package.json": JSON.stringify(pkg),
          "node_modules/effect/dist/internal/effect.js": originalInternalEffect
            .replace(
              logPattern,
              "const logLevel = level ?? fiber.foreignSkew?.logLevel;\n    if (isLogLevelGreaterThan(fiber.foreignSkew?.minimumLogLevel, logLevel)) {",
            )
            .replace(
              runPromisePattern,
              "if (true) return (effect) => Promise.resolve().then(() => { const fiber = {}; return fiber.succeedWith(effect); });\n  const runPromiseExit = runPromiseExitWith(context);",
            ),
          "node_modules/transitive-dep/package.json":
            '{"name":"transitive-dep","type":"module","exports":{".":"./index.js"}}',
          "node_modules/transitive-dep/index.js": `import { Effect, Schema } from "effect"
import { some } from "effect/Option"
export const depToolInput = Schema.Struct({
  mode: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed("from-dep"))),
  count: Schema.Int,
  code: Schema.Trim.check(Schema.isPattern(/^v[0-9]+$/)),
})
export const depCaptured = { Effect, Schema, some }`,
          "node_modules/@vulkara/vix/package.json":
            '{"name":"@vulkara/vix","type":"module","exports":{"./effect":"./effect.js","./rpc":"./rpc.js"}}',
          "node_modules/@vulkara/vix/effect.js": "export const Plugin = { define: (p) => p }",
          "node_modules/@vulkara/vix/rpc.js": "export const Rpc = { define: (d) => d }",
          "index.ts": `import { Plugin } from "@vulkara/vix/effect"
import { Rpc } from "@vulkara/vix/rpc"
import { Effect, Schema } from "effect"
import { some } from "effect/Option"
import { nominal } from "effect/Brand"
import { depCaptured, depToolInput } from "transitive-dep"

export const captured = {
  plugin: { Effect, Schema, some, nominal },
  dep: depCaptured,
  pluginCount: -1,
}

const Contract = Rpc.define({
  id: "host-effect-rpc",
  methods: {
    check: {
      input: Schema.Struct({
        count: Schema.Int.pipe(Schema.withDecodingDefault(Effect.succeed(5))),
        tag: Schema.Trim.check(Schema.isPattern(/^v[0-9]+$/)),
      }),
      output: Schema.Struct({ value: Schema.String }),
    },
  },
  events: {},
})

export default Plugin.define({
  id: "host-effect-fixture",
  effect: (ctx) =>
    Effect.gen(function* () {
      yield* Effect.log("setup log from plugin")
      const listed = yield* Effect.promise(() =>
        Effect.runPromise(ctx.plugin.list().pipe(Effect.orDie)),
      )
      captured.pluginCount = listed.data.length

      yield* ctx.tool.transform((editor) => {
        editor.add({
          name: "check_tool",
          description: "Tool with decoding default from transitive dependency and Int/Trim/isPattern checks",
          input: depToolInput,
          output: Schema.Struct({ formatted: Schema.String }),
          execute: ({ mode, count, code }) =>
            Effect.log("executing check_tool").pipe(
              Effect.as({
                output: { formatted: \`\${mode}:\${code}:\${count}\` },
                content: \`\${mode}:\${code}:\${count}\`,
              }),
            ),
        })
      })

      yield* ctx.rpc.register(Contract, {
        check: ({ count, tag }) =>
          Effect.log("executing rpc check").pipe(
            Effect.as({ value: \`\${tag}#\${count}\` }),
          ),
      }).pipe(Effect.orDie)
    }),
})`,
        })
      })

      const modules = yield* PluginModule.make()
      const plugins = yield* Plugin.Service
      const tools = yield* Tool.Service
      const rpc = yield* Rpc.Service

      const definition = yield* modules.load({ type: "add", target: pluginDir, options: {} })
      if ("pending" in definition || "blocked" in definition)
        return yield* Effect.die(new Error("Local plugin was not loaded"))
      yield* plugins.activate([definition])
      yield* plugins.awaitActivation

      expect(yield* plugins.list()).toMatchObject([{ id: "host-effect-fixture", state: { status: "active" } }])

      const imported = yield* Effect.promise(() => import(path.join(pluginDir, "index.ts")))
      expect(imported.captured.plugin.Effect).toBe(Effect)
      expect(imported.captured.plugin.Schema).toBe(Schema)
      expect(imported.captured.plugin.some).toBe(Option.some)
      expect(imported.captured.plugin.nominal).toBe(Brand.nominal)
      expect(imported.captured.dep.Effect).toBe(Effect)
      expect(imported.captured.dep.Schema).toBe(Schema)
      expect(imported.captured.dep.some).toBe(Option.some)
      expect(imported.captured.pluginCount).toBe(0)

      const checkTool = (yield* tools.list()).find((tool) => tool.id === "check_tool")
      expect(checkTool).toBeDefined()
      if (!checkTool) return

      const context = {
        sessionID: Session.ID.make("ses_host_effect"),
        agent: Agent.ID.make("build"),
        messageID: SessionMessage.ID.make("msg_host_effect"),
        id: Tool.CallID.make("call_host_effect"),
        progress: () => Effect.void,
      }

      expect(yield* execute(checkTool, { count: 3, code: "  v42  " }, context)).toEqual({
        output: { formatted: "from-dep:v42:3" },
        content: [{ type: "text", text: "from-dep:v42:3" }],
      })
      expect(yield* rpc.call("host-effect-rpc", "check", { tag: " v9 " })).toEqual({ value: "v9#5" })
    }),
)

it.live(
  "redirects plugin dependencies with a nested Effect 3 installation to the host, allows effect/package.json, and fails loudly on unprovided subpaths",
  () =>
    Effect.gen(function* () {
      const directory = yield* tmpdirScoped()
      const pluginDir = path.join(directory.path, "v3-dep-plugin")
      const badDir = path.join(directory.path, "removed-subpath-plugin")
      const v3DepDir = path.join(pluginDir, "node_modules/v3-dep")

      yield* Effect.promise(() =>
        writeFiles(directory.path, {
          "v3-dep-plugin/node_modules/effect/package.json":
            '{"name":"effect","version":"4.0.0-rc.111","type":"module","exports":{"./package.json":"./package.json"}}',
          "v3-dep-plugin/node_modules/v3-dep/node_modules/effect/package.json":
            '{"name":"effect","version":"3.19.19","type":"module","exports":{".":"./index.js","./Option":"./Option.js","./ReadonlyArray":"./ReadonlyArray.js"}}',
          "v3-dep-plugin/node_modules/v3-dep/node_modules/effect/index.js":
            "export const Effect = { major: 3 }; export const Schema = { major: 3 }",
          "v3-dep-plugin/node_modules/v3-dep/node_modules/effect/Option.js": "export const some = () => ({ major: 3 })",
          "v3-dep-plugin/node_modules/v3-dep/node_modules/effect/ReadonlyArray.js":
            "export const fromIterable = () => []",
          "v3-dep-plugin/node_modules/v3-dep/package.json":
            '{"name":"v3-dep","type":"module","exports":{".":"./index.js","./v3-only":"./v3-only.js"}}',
          "v3-dep-plugin/node_modules/v3-dep/index.js":
            'import { Effect, Schema } from "effect"; import { some } from "effect/Option"; export const v3DepCaptured = { Effect, Schema, some }',
          "v3-dep-plugin/node_modules/v3-dep/v3-only.js":
            'import { fromIterable } from "effect/ReadonlyArray"; export { fromIterable }',
          "v3-dep-plugin/index.ts":
            'import pkg from "effect/package.json" with { type: "json" }; import { v3DepCaptured } from "v3-dep"; export const effectPkgName = pkg.name; export { v3DepCaptured }; export default { id: "v3-dep-plugin", async setup() {} }',
          "removed-subpath-plugin/node_modules/effect/package.json":
            '{"name":"effect","type":"module","exports":{"./RemovedLegacySubpath":"./RemovedLegacySubpath.js"}}',
          "removed-subpath-plugin/node_modules/effect/RemovedLegacySubpath.js": "export const legacy = true",
          "removed-subpath-plugin/index.ts":
            'import { legacy } from "effect/RemovedLegacySubpath"; export default { id: "removed-subpath", async setup() { void legacy } }',
        }),
      )

      const modules = yield* PluginModule.make()
      expect(yield* modules.load({ type: "add", target: pluginDir, options: {} })).toMatchObject({
        id: "v3-dep-plugin",
      })

      const imported = yield* Effect.promise(() => import(path.join(pluginDir, "index.ts")))
      expect(imported.effectPkgName).toBe("effect")
      expect(imported.v3DepCaptured.Effect).toBe(Effect)
      expect(imported.v3DepCaptured.Schema).toBe(Schema)
      expect(imported.v3DepCaptured.some).toBe(Option.some)
      yield* Effect.promise(async () => {
        await expect(import(path.join(v3DepDir, "v3-only.js"))).rejects.toThrow("effect/ReadonlyArray.js")
      })

      const exit = yield* modules.load({ type: "add", target: badDir, options: {} }).pipe(Effect.exit)
      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) {
        expect(String(Cause.squash(exit.cause))).toContain("effect/RemovedLegacySubpath.js")
      }
    }),
)

it.live(
  "discovers exported specifiers from the resolved tree even when dist/ exists, and validates barrel loader routing, async loader dedup, and Windows foreign filters",
  () =>
    Effect.gen(function* () {
      const directory = yield* tmpdirScoped()
      const consumerDir = path.join(directory.path, "consumer")
      const asyncModPath = path.join(directory.path, "async-mod.ts")

      yield* Effect.promise(() =>
        writeFiles(directory.path, {
          "consumer/node_modules/@vulkara/vix/package.json": JSON.stringify({
            name: "@vulkara/vix",
            type: "module",
            exports: {
              ".": "./src/promise/index.ts",
              "./effect": "./src/effect/index.ts",
              "./effect/*": "./src/effect/*.ts",
              "./gui/*": "./src/gui/*.ts",
            },
          }),
          "consumer/node_modules/@vulkara/vix/src/promise/index.ts": "export const root = 'src'",
          "consumer/node_modules/@vulkara/vix/src/effect/index.ts": "export * as plugin from './plugin.ts'",
          "consumer/node_modules/@vulkara/vix/src/effect/plugin.ts": "export const leaf = 'src'",
          "consumer/node_modules/@vulkara/vix/src/unexported.ts": "export const secret = true",
          "consumer/node_modules/@vulkara/vix/src/gui/sdk/index.ts": "export const window = true",
          "consumer/node_modules/@vulkara/vix/dist/promise/index.js": "export const root = 'dist'",
          "consumer/node_modules/@vulkara/vix/dist/effect/index.js": "export const index = 'dist'",
          "consumer/node_modules/@vulkara/vix/dist/effect/plugin.js": "export const leaf = 'dist'",
          "async-mod.ts": "await new Promise((r) => setTimeout(r, 20)); export const nonce = Math.random()",
        }),
      )

      const discovered = discoverPluginRuntimeSpecifiers(consumerDir, ["@vulkara/vix"])
      expect(discovered.get("@vulkara/vix")?.replaceAll("\\", "/")).toEndWith("src/promise/index.ts")
      expect(discovered.get("@vulkara/vix/effect")?.replaceAll("\\", "/")).toEndWith("src/effect/index.ts")
      expect(discovered.get("@vulkara/vix/effect/plugin")?.replaceAll("\\", "/")).toEndWith("src/effect/plugin.ts")
      expect(discovered.has("@vulkara/vix/unexported")).toBe(false)
      // The GUI SDK runs in the app; the server and TUI runtime never load it.
      expect([...discovered.keys()].filter((specifier) => specifier.startsWith("@vulkara/vix/gui"))).toEqual([])

      const hostDiscovered = discoverPluginRuntimeSpecifiers()
      expect(hostDiscovered.has("effect/schema/SchemaJITCompiler")).toBe(true)
      expect(hostDiscovered.has("effect/schema/SchemaJITCompiler/enable")).toBe(true)
      // A server bundle externalizes schema, and a compiled host has no package directory to link: the runtime serves it.
      expect(hostDiscovered.has("@vulkara/schema")).toBe(true)
      expect(hostDiscovered.has("@vulkara/schema/tool")).toBe(true)
      // A library that reads the host's version requires the manifest itself, and a compiled host has no package
      // directory to answer from: the table carries it as a module whose fields and default export both answer it.
      expect(hostDiscovered.has("effect/package.json")).toBe(true)
      expect(hostDiscovered.has("@vulkara/vix/package.json")).toBe(true)
      expect(hostDiscovered.has("@vulkara/schema/package.json")).toBe(true)
      const embedded = new Function(
        `return (${pluginRuntimeLoaderCode("effect/package.json", hostDiscovered)})()`,
      )() as {
        default: { name: string }
        name: string
      }
      expect(embedded.name).toBe("effect")
      expect(embedded.default.name).toBe("effect")
      const loadedManifest = yield* Effect.promise(async () =>
        ((await loadRuntimeModules()["effect/package.json"]()) as { default: { name: string }; name: string }),
      )
      expect(loadedManifest.name).toBe("effect")
      expect(loadedManifest.default.name).toBe("effect")
      expect(pluginRuntimeLoaderCode("effect/Option", hostDiscovered)).toBe('() => require("effect")["Option"]')
      expect(pluginRuntimeLoaderCode("effect/testing", hostDiscovered)).toBe('() => require("effect/testing")')
      expect(hostDiscovered.has("effect/http/MultipartParser/HeadersParser")).toBe(true)
      expect(pluginRuntimeLoaderCode("effect/http/MultipartParser/HeadersParser", hostDiscovered)).toBe(
        '() => require("effect/http/MultipartParser/HeadersParser")',
      )
      expect(pluginRuntimeLoaderCode("effect/schema/SchemaJITCompiler", hostDiscovered)).toBe(
        '() => require("effect/schema")["SchemaJITCompiler"]',
      )
      expect(pluginRuntimeLoaderCode("effect/schema/SchemaJITCompiler/enable", hostDiscovered)).toBe(
        '() => require("effect/schema/SchemaJITCompiler/enable")',
      )

      const loadAsync = createLoader(asyncModPath)
      const first = loadAsync()
      const second = loadAsync()
      expect(first).toBeInstanceOf(Promise)
      expect(first).toBe(second)
      const [res1, res2] = yield* Effect.promise(() => Promise.all([first, second]))
      expect(res1).toBe(res2)

      const winFilter = createForeignPackageFilter([
        "C:\\runner\\_work\\vulkara\\node_modules\\.bun\\effect@4.0.0-rc.112\\node_modules\\effect",
      ])
      expect(
        winFilter.test(
          "C:\\runner\\_work\\vulkara\\node_modules\\.bun\\effect@4.0.0-rc.112\\node_modules\\effect\\dist\\index.js",
        ),
      ).toBe(false)
      expect(
        winFilter.test(
          "C:/runner/_work/vulkara/node_modules/.bun/effect@4.0.0-rc.112/node_modules/effect/dist/index.js",
        ),
      ).toBe(false)
      expect(winFilter.test("C:\\Users\\plugin\\node_modules\\effect\\dist\\index.js")).toBe(true)
      expect(winFilter.test("C:/Users/plugin/node_modules/effect/dist/index.js")).toBe(true)
      expect(winFilter.test("C:\\Users\\user\\.bun\\install\\cache\\effect@4.0.1@@@1\\dist\\index.js")).toBe(true)
      expect(winFilter.test("C:/Users/user/.bun/install/cache/effect@4.0.1@@@1/dist/index.js")).toBe(true)
    }),
)

async function writeFiles(root: string, files: Record<string, string>) {
  await Promise.all(Object.entries(files).map(([file, text]) => Bun.write(path.join(root, file), text)))
}

it.live("blocks a local plugin before module initialization and honors replacement policies", () =>
  Effect.gen(function* () {
    const directory = yield* tmpdirScoped()
    const entered = path.join(directory.path, "entered")
    yield* Effect.promise(() =>
      Bun.write(
        path.join(directory.path, "index.ts"),
        `
      await Bun.write(${JSON.stringify(entered)}, "loaded")
      export default { id: "policy-fixture", async setup() {} }
    `,
      ),
    )
    const modules = yield* PluginModule.make()
    const operation = { type: "add" as const, target: directory.path, options: {} }
    yield* setOrganizationPolicy([{ action: "plugin.use", resource: directory.path, effect: "deny" }])
    expect(yield* modules.load(operation)).toEqual({ blocked: true })
    expect(yield* Effect.promise(() => Bun.file(entered).exists())).toBe(false)
    yield* setOrganizationPolicy(undefined)
    expect(yield* modules.load(operation)).toMatchObject({ id: "policy-fixture" })
    expect(yield* Effect.promise(() => Bun.file(entered).exists())).toBe(true)
  }),
)

it.live(
  "loads a GUI-only package under its package name without running it, and leaves a TUI-only one to the TUI",
  () =>
    Effect.gen(function* () {
      const directory = yield* tmpdirScoped()
      const gui = path.join(directory.path, "gui")
      const tui = path.join(directory.path, "acme-tui")
      const evaluated = 'throw new Error("A client part must not run on the server")'
      yield* Effect.promise(() =>
        writeFiles(directory.path, {
          "gui/METAINF": JSON.stringify({
            apiVersion: 1,
            id: "vulkara-acme-gui",
            version: "1.0.0",
            entry: { gui: "dist/gui/main" },
          }),
          "gui/dist/gui/main.cjs": evaluated,
          "acme-tui/tui.tsx": evaluated,
        }),
      )
      const modules = yield* PluginModule.make()
      const plugins = yield* Plugin.Service

      const loaded = yield* modules.load({ type: "add", target: gui, options: { region: "eu" } })
      expect(loaded).toMatchObject({
        id: "vulkara-acme-gui",
        features: { gui: true },
        gui: { options: { region: "eu" } },
        source: { type: "local", path: gui },
      })
      // The server lists a TUI-only directory as it always has: the TUI loads it from its own config.
      const terminal = yield* modules.load({ type: "add", target: tui, options: {} }).pipe(Effect.flip)
      expect(terminal.message).toBe(`Plugin entrypoint not found: ${tui}`)
      if ("pending" in loaded || "blocked" in loaded) return yield* Effect.die(new Error("The plugin was not loaded"))

      yield* plugins.activate([loaded])
      yield* plugins.awaitActivation
      expect((yield* plugins.list()).filter((plugin) => plugin.source.type === "local")).toEqual([
        {
          id: Plugin.ID.make("vulkara-acme-gui"),
          source: { type: "local", path: gui, version: "1.0.0" },
          state: { status: "active" },
          features: { gui: true },
        },
      ])
    }),
)

it.live("fills an installed bundle's card from its manifest when the module export omits fields", () =>
  Effect.gen(function* () {
    const directory = yield* tmpdirScoped()
    const icon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24"/></svg>'
    yield* Effect.promise(() =>
      writeFiles(directory.path, {
        "with-card/METAINF": JSON.stringify({
          apiVersion: 1,
          id: "acme-card",
          version: "1.0.0",
          entry: { server: "server/main" },
          display: { name: "Acme", description: "From the manifest", category: "automation", icon, tools: ["acme.*"] },
        }),
        // The regression: a bundle built before the icon reached the projection ships a card without it.
        "with-card/server/main.ts":
          'export default { id: "acme-card", display: { name: "Acme", description: "From the module" }, async setup() {} }',
        "bare/METAINF": JSON.stringify({
          apiVersion: 1,
          id: "acme-bare",
          version: "1.0.0",
          entry: { server: "server/main" },
          display: { name: "Acme Bare", description: "Manifest only" },
        }),
        "bare/server/main.ts": 'export default { id: "acme-bare", async setup() {} }',
      }),
    )
    const modules = yield* PluginModule.make()

    const card = yield* modules.load({ type: "add", target: path.join(directory.path, "with-card"), options: {} })
    expect(card).toMatchObject({
      display: {
        name: "Acme",
        description: "From the module",
        category: "automation",
        icon,
        tools: ["acme.*"],
      },
    })

    const bare = yield* modules.load({ type: "add", target: path.join(directory.path, "bare"), options: {} })
    expect(bare).toMatchObject({ display: { name: "Acme Bare", description: "Manifest only" } })
  }),
)

for (const target of ["policy-fixture@1.2.3", "@scope/policy-fixture@1.2.3"]) {
  it.live(`blocks versioned package ${target} before npm resolution or installation`, () =>
    Effect.gen(function* () {
      const modules = yield* PluginModule.make()
      yield* setOrganizationPolicy([
        { action: "plugin.use", resource: target.slice(0, target.lastIndexOf("@")), effect: "deny" },
      ])
      const operation = { type: "add" as const, target, options: {} }
      expect(yield* modules.load(operation, { install: false })).toEqual({ blocked: true })
      expect(yield* modules.load(operation, { install: true })).toEqual({ blocked: true })
    }),
  )
}

it.live("times out a load that never returns and still loads a later plugin", () =>
  Effect.gen(function* () {
    const directory = yield* tmpdirScoped()
    yield* Effect.promise(() =>
      Bun.write(path.join(directory.path, "index.ts"), 'export default { id: "after-timeout", async setup() {} }'),
    )
    const hung = Layer.succeed(
      Npm.Service,
      Npm.Service.of({
        add: () => Effect.never,
        resolve: () => Effect.never,
        check: () => Effect.succeed(false),
        update: () => Effect.never,
        which: () => Effect.undefined,
      }),
    )
    const modules = yield* PluginModule.make({ loadTimeout: "20 millis" }).pipe(Effect.provide(hung))
    const exit = yield* modules.load({ type: "add", target: "hung-package", options: {} }).pipe(Effect.exit)
    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isFailure(exit)) {
      const error = Cause.squash(exit.cause)
      // The message carries the deadline it actually used, so a short test deadline reads as short.
      expect(String(error)).toContain("Plugin load timed out after")
      expect(error).toMatchObject({ reason: { kind: "load-timeout" } })
    }

    // The deadline fails only that target: the next load runs normally.
    expect(yield* modules.load({ type: "add", target: directory.path, options: {} })).toMatchObject({
      id: "after-timeout",
    })
  }),
)

it.effect("does not treat a test-clock jump as the load deadline", () =>
  Effect.gen(function* () {
    const directory = yield* tmpdirScoped()
    yield* Effect.promise(() =>
      Bun.write(
        path.join(directory.path, "index.ts"),
        // The module outlives the instant the controlled clock jumps to, so only a wall-clock deadline may fail it.
        'await new Promise((resolve) => setTimeout(resolve, 50)); export default { id: "clock-jump", async setup() {} };',
      ),
    )
    const modules = yield* PluginModule.make()
    const load = yield* modules
      .load({ type: "add", target: directory.path, options: {} })
      .pipe(Effect.forkScoped({ startImmediately: true }))
    // Let the forked load start evaluating before the clock moves.
    yield* Effect.promise(() => Bun.sleep(10))
    // The deadline is a wall-clock guard: advancing a controlled clock past it must not fail the load in flight.
    yield* TestClock.adjust("24 hours")
    expect(yield* Fiber.join(load)).toMatchObject({ id: "clock-jump" })
  }),
)
