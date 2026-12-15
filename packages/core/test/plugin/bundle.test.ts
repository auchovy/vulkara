import { expect, spyOn } from "bun:test"
import { existsSync } from "node:fs"
import { mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { Effect } from "effect"
import { PluginBundle, reconcileInstalled } from "@vulkara/vkx/bundle"
import { ensurePluginRuntime } from "@vulkara/vkx/runtime"
import { testEffect } from "../lib/effect"
import { tmpdirScoped } from "../fixture/tmpdir"
import { PluginTestLayer } from "./fixture"

const it = testEffect(PluginTestLayer)

ensurePluginRuntime()

const base = {
  apiVersion: 1,
  id: "test.bundle",
  version: "1.0.0",
  entry: { server: "server/main" },
} satisfies Record<string, unknown>

async function publish(input: {
  readonly home: string
  readonly manifest: Record<string, unknown>
  readonly files?: Record<string, string>
  /** The server file the bundle ships by default; tests about legacy layouts replace it so no `main` exists. */
  readonly entryFile?: string
}) {
  const directory = path.join(
    input.home,
    ".distribution",
    "plugins",
    String(input.manifest.id),
    String(input.manifest.version),
  )
  await mkdir(directory, { recursive: true })
  const archive = new Bun.Archive({
    METAINF: JSON.stringify(input.manifest),
    [input.entryFile ?? "server/main.js"]: "export default { id: 'test.bundle', effect: () => {} }",
    ...input.files,
  })
  await writeFile(path.join(directory, "bundle.vkx"), await archive.bytes())
}

const install = (input: {
  readonly home: string
  readonly version: string
  readonly id?: string
  readonly vulkaraVersion?: string
  readonly replace?: boolean
}) =>
  PluginBundle.install({
    id: input.id ?? "test.bundle",
    version: input.version,
    config: path.join(input.home, "config"),
    cwd: input.home,
    home: input.home,
    vulkaraVersion: input.vulkaraVersion,
    replace: input.replace,
  })

it.effect("refuses a bundle that needs a newer Vulkara", () =>
  Effect.gen(function* () {
    const temp = yield* tmpdirScoped()
    yield* Effect.promise(() => publish({ home: temp.path, manifest: { ...base, requires: { vulkara: "^9.0.0" } } }))

    const exit = yield* Effect.promise(() =>
      install({ home: temp.path, version: "1.0.0", vulkaraVersion: "2.0.0" }).then(
        () => "installed",
        (cause: unknown) => String(cause),
      ),
    )

    expect(exit).toContain("Vulkara >= 9.0.0")
  }),
)

it.effect("accepts a bundle whose requirement is met", () =>
  Effect.gen(function* () {
    const temp = yield* tmpdirScoped()
    yield* Effect.promise(() =>
      publish({
        home: temp.path,
        manifest: { ...base, requires: { vulkara: "^1.0.0" }, configuration: { properties: {} } },
      }),
    )

    const installed = yield* Effect.promise(() =>
      install({ home: temp.path, version: "1.0.0", vulkaraVersion: "2.0.0" }),
    )

    expect(installed).toMatchObject({ id: "test.bundle", version: "1.0.0" })
  }),
)

it.effect("stages the unpack outside the watched install root", () =>
  Effect.gen(function* () {
    const temp = yield* tmpdirScoped()
    yield* Effect.promise(() => publish({ home: temp.path, manifest: base }))

    yield* Effect.promise(() => install({ home: temp.path, version: "1.0.0" }))

    // Discovery watches the install root, so the unpack happens elsewhere: on Windows the handles a load opens
    // inside a half-unpacked staging directory make the install's final rename fail with EPERM.
    expect(yield* Effect.promise(() => readdir(path.join(temp.path, ".vulkara", "vkx")))).toEqual(["test.bundle"])
    expect(yield* Effect.promise(() => readdir(path.join(temp.path, ".vulkara", "vkx-staging")))).toEqual([])
  }),
)

it.effect("rejects a configuration with nested values", () =>
  Effect.gen(function* () {
    const temp = yield* tmpdirScoped()
    yield* Effect.promise(() =>
      publish({
        home: temp.path,
        manifest: {
          ...base,
          configuration: { properties: { sources: { type: "object", default: {} } } },
        },
      }),
    )

    const message = yield* Effect.promise(() =>
      install({ home: temp.path, version: "1.0.0", vulkaraVersion: "2.0.0" }).then(
        () => "installed",
        (cause: unknown) => String(cause),
      ),
    )

    expect(message).toContain("invalid configuration")
  }),
)

it.effect("rejects a skill whose path is not in the bundle", () =>
  Effect.gen(function* () {
    const temp = yield* tmpdirScoped()
    yield* Effect.promise(() =>
      publish({
        home: temp.path,
        manifest: {
          ...base,
          skills: [{ id: "demo", name: "Demo", description: "Demo", path: "skills/demo/SKILL.md" }],
        },
      }),
    )

    const message = yield* Effect.promise(() =>
      install({ home: temp.path, version: "1.0.0", vulkaraVersion: "2.0.0" }).then(
        () => "installed",
        (cause: unknown) => String(cause),
      ),
    )

    expect(message).toContain("skills/demo/SKILL.md")
  }),
)

it.effect("installs the itsm manifest as it ships", () =>
  Effect.gen(function* () {
    const temp = yield* tmpdirScoped()
    const manifest = JSON.parse(
      yield* Effect.promise(() => readFile(path.resolve(import.meta.dir, "../../../../plugins/itsm/METAINF"), "utf8")),
    ) as { id: string; version: string; entry: { server: string; gui?: string }; skills?: { path: string }[] }
    // The manifest may still point at a file with its extension, so add one only when it has none.
    const withExtension = (path: string) => (/\.[cm]?jsx?$|\.tsx?$/.test(path) ? path : `${path}.js`)
    const entry = withExtension(manifest.entry.server)
    const gui = manifest.entry.gui === undefined ? undefined : withExtension(manifest.entry.gui)

    yield* Effect.promise(() =>
      publish({
        home: temp.path,
        manifest,
        files: {
          [entry]: "export default { id: 'changhong.itsm', effect: () => {} }",
          ...(gui === undefined ? {} : { [gui]: "export default {}" }),
          ...Object.fromEntries((manifest.skills ?? []).map((skill) => [skill.path, "# ITSM"])),
        },
      }),
    )

    const installed = yield* Effect.promise(() =>
      install({
        home: temp.path,
        id: manifest.id,
        version: manifest.version,
        vulkaraVersion: "2.2.5",
      }),
    )

    expect(installed).toMatchObject({ id: manifest.id, version: manifest.version })
  }),
)

it.effect("installs a bundle that ships only a main entry, without a warning", () =>
  Effect.gen(function* () {
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    try {
      const temp = yield* tmpdirScoped()
      yield* Effect.promise(() => publish({ home: temp.path, manifest: base }))

      expect(yield* Effect.promise(() => install({ home: temp.path, version: "1.0.0" }))).toMatchObject({
        id: "test.bundle",
        version: "1.0.0",
      })
      expect(warn).toHaveBeenCalledTimes(0)
    } finally {
      warn.mockRestore()
    }
  }),
)

it.effect("installs a bundle that ships only a legacy entry, with a deprecation warning", () =>
  Effect.gen(function* () {
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    try {
      const temp = yield* tmpdirScoped()
      yield* Effect.promise(() =>
        publish({
          home: temp.path,
          manifest: { ...base, entry: { server: "server/index.js" } },
          entryFile: "server/index.js",
        }),
      )

      const installed = yield* Effect.promise(() => install({ home: temp.path, version: "1.0.0" }))
      expect(installed).toMatchObject({ id: "test.bundle", version: "1.0.0" })
      // The warning names the plugin and the path its author has to create.
      expect(warn).toHaveBeenCalledTimes(1)
      expect(String(warn.mock.calls[0]?.[0])).toContain("test.bundle")
      expect(String(warn.mock.calls[0]?.[0])).toContain("server/main")
    } finally {
      warn.mockRestore()
    }
  }),
)

it.effect("prefers a main entry over a legacy file, without a warning", () =>
  Effect.gen(function* () {
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    try {
      const temp = yield* tmpdirScoped()
      yield* Effect.promise(() =>
        publish({
          home: temp.path,
          manifest: base,
          files: { "server/index.js": "export default { id: 'legacy', effect: () => {} }" },
        }),
      )

      expect(yield* Effect.promise(() => install({ home: temp.path, version: "1.0.0" }))).toMatchObject({
        id: "test.bundle",
      })
      // A warning is the observable proof a legacy path matched, so zero warnings here means `main` won.
      expect(warn).toHaveBeenCalledTimes(0)
    } finally {
      warn.mockRestore()
    }
  }),
)

it.effect("accepts only CommonJS files for a GUI entry", () =>
  Effect.gen(function* () {
    const temp = yield* tmpdirScoped()
    yield* Effect.promise(() =>
      publish({
        home: temp.path,
        manifest: { ...base, entry: { server: "server/main", gui: "gui/main" } },
        files: { "gui/main.js": "module.exports = {}" },
      }),
    )
    expect(yield* Effect.promise(() => install({ home: temp.path, version: "1.0.0" }))).toMatchObject({
      id: "test.bundle",
    })

    // The app evaluates the GUI entry as CommonJS text, so a TypeScript source is refused like a missing file.
    const rejected = yield* tmpdirScoped()
    yield* Effect.promise(() =>
      publish({
        home: rejected.path,
        manifest: { ...base, entry: { server: "server/main", gui: "gui/main" } },
        files: { "gui/main.ts": "export default {}" },
      }),
    )
    const message = yield* Effect.promise(() =>
      install({ home: rejected.path, version: "1.0.0" }).then(
        () => "installed",
        (cause: unknown) => String(cause),
      ),
    )
    expect(message).not.toBe("installed")
    expect(message).toContain("gui/main.cjs")
    expect(message).not.toContain("gui/main.ts")
  }),
)

it.effect("refuses a bundle with no server entry, naming the path to create", () =>
  Effect.gen(function* () {
    const temp = yield* tmpdirScoped()
    yield* Effect.promise(() =>
      publish({
        home: temp.path,
        manifest: { ...base, entry: undefined },
        files: { "server/main.js": "" },
      }),
    )

    const message = yield* Effect.promise(() =>
      install({ home: temp.path, version: "1.0.0" }).then(
        () => "installed",
        (cause: unknown) => String(cause),
      ),
    )

    expect(message).toContain("server/main")
  }),
)

it.effect("refuses a declared part whose file the bundle does not ship", () =>
  Effect.gen(function* () {
    const temp = yield* tmpdirScoped()
    yield* Effect.promise(() =>
      publish({
        home: temp.path,
        manifest: { ...base, entry: { server: "server/main", tui: "tui/main" } },
      }),
    )

    const message = yield* Effect.promise(() =>
      install({ home: temp.path, version: "1.0.0" }).then(
        () => "installed",
        (cause: unknown) => String(cause),
      ),
    )

    expect(message).toContain("tui/main")
  }),
)

it.effect("refuses a runtime field it cannot read", () =>
  Effect.gen(function* () {
    const temp = yield* tmpdirScoped()
    yield* Effect.promise(() =>
      publish({
        home: temp.path,
        manifest: { ...base, runtime: { dependencies: "pymysql" } },
      }),
    )

    const message = yield* Effect.promise(() =>
      install({ home: temp.path, version: "1.0.0" }).then(
        () => "installed",
        (cause: unknown) => String(cause),
      ),
    )

    expect(message).toContain("invalid runtime")
  }),
)

it.effect("installs a bundle that declares a Python runtime", () =>
  Effect.gen(function* () {
    const temp = yield* tmpdirScoped()
    yield* Effect.promise(() =>
      publish({
        home: temp.path,
        manifest: { ...base, runtime: { python: ">=3.10", dependencies: ["pymysql>=1.0"] } },
      }),
    )

    const installed = yield* Effect.promise(() => install({ home: temp.path, version: "1.0.0" }))
    expect(installed).toMatchObject({ id: "test.bundle", version: "1.0.0" })
  }),
)

it.effect("ignores a bundle file named with the pre-rename .exc extension", () =>
  Effect.gen(function* () {
    const temp = yield* tmpdirScoped()
    // The hard switch: a `.exc` file is no longer discovered, so its author has to repack it as `.vkx`.
    yield* Effect.promise(async () => {
      const directory = path.join(temp.path, ".distribution", "plugins", "test.bundle", "1.0.0")
      await mkdir(directory, { recursive: true })
      const archive = new Bun.Archive({
        METAINF: JSON.stringify(base),
        "server/main.js": "export default { id: 'test.bundle', effect: () => {} }",
      })
      await writeFile(path.join(directory, "bundle.exc"), await archive.bytes())
    })

    const message = yield* Effect.promise(() =>
      install({ home: temp.path, version: "1.0.0" }).then(
        () => "installed",
        (cause: unknown) => String(cause),
      ),
    )

    expect(message).toContain("bundle was found")
  }),
)

it.effect("installs a bundle whose external this install cannot link", () =>
  Effect.gen(function* () {
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    try {
      const temp = yield* tmpdirScoped()
      yield* Effect.promise(() =>
        publish({ home: temp.path, manifest: { ...base, externals: ["@vulkara/not-shipped"] } }),
      )

      // A compiled host serves its modules without a package directory, so a link it cannot make is not an install
      // failure; a genuinely missing module still fails when the plugin imports it.
      const installed = yield* Effect.promise(() => install({ home: temp.path, version: "1.0.0" }))

      expect(installed).toMatchObject({ id: "test.bundle", version: "1.0.0" })
      expect(existsSync(path.join(installed.path, "node_modules", "@vulkara", "not-shipped"))).toBe(false)
      expect(String(warn.mock.calls[0]?.[0])).toContain("@vulkara/not-shipped")
    } finally {
      warn.mockRestore()
    }
  }),
)

it.effect("leaves host modules to the runtime instead of linking them into the plugin", () =>
  Effect.gen(function* () {
    const temp = yield* tmpdirScoped()
    yield* Effect.promise(() =>
      publish({ home: temp.path, manifest: { ...base, externals: ["effect", "@vulkara/vkx", "@vulkara/schema"] } }),
    )

    const installed = yield* Effect.promise(() => install({ home: temp.path, version: "1.0.0" }))

    // The runtime serves these, so a copy of one would only pin this host version or dangle after an upgrade.
    expect(existsSync(path.join(installed.path, "node_modules"))).toBe(false)
  }),
)

it.effect("drops a host module a bundle shipped", () =>
  Effect.gen(function* () {
    const temp = yield* tmpdirScoped()
    yield* Effect.promise(() =>
      publish({ home: temp.path, manifest: base, files: { "node_modules/effect/package.json": '{"name":"effect"}' } }),
    )

    const installed = yield* Effect.promise(() => install({ home: temp.path, version: "1.0.0" }))

    // The runtime refuses a plugin's own copy, so installing one must not leave it there to shadow the host.
    expect(existsSync(path.join(installed.path, "node_modules", "effect"))).toBe(false)
  }),
)

it.effect("replaces an installed copy when the same version is reinstalled with replace", () =>
  Effect.gen(function* () {
    const temp = yield* tmpdirScoped()
    yield* Effect.promise(() =>
      publish({
        home: temp.path,
        manifest: base,
        files: { "server/main.js": "export default { id: 'first', effect: () => {} }" },
      }),
    )
    const installed = yield* Effect.promise(() => install({ home: temp.path, version: "1.0.0" }))
    const entry = path.join(installed.path, "server/main.js")
    expect(yield* Effect.promise(() => readFile(entry, "utf8"))).toContain("first")

    // 默认同版本重装保留已安装副本，只有显式 replace（vkx install 的开发迭代）才替换文件。
    yield* Effect.promise(() =>
      publish({
        home: temp.path,
        manifest: base,
        files: { "server/main.js": "export default { id: 'second', effect: () => {} }" },
      }),
    )
    yield* Effect.promise(() => install({ home: temp.path, version: "1.0.0" }))
    expect(yield* Effect.promise(() => readFile(entry, "utf8"))).toContain("first")

    yield* Effect.promise(() => install({ home: temp.path, version: "1.0.0", replace: true }))
    expect(yield* Effect.promise(() => readFile(entry, "utf8"))).toContain("second")
  }),
)

it.effect("drops a host link an earlier install left and a staging directory an interrupted install left", () =>
  Effect.gen(function* () {
    const temp = yield* tmpdirScoped()
    yield* Effect.promise(() => publish({ home: temp.path, manifest: base }))
    const installed = yield* Effect.promise(() => install({ home: temp.path, version: "1.0.0" }))
    const hostEffect = path.dirname(Bun.resolveSync("effect/package.json", import.meta.dir))

    yield* Effect.promise(async () => {
      await mkdir(path.join(installed.path, "node_modules"), { recursive: true })
      await symlink(hostEffect, path.join(installed.path, "node_modules", "effect"), "junction")
      await mkdir(path.join(temp.path, ".vulkara", "vkx-staging", "leftover"), { recursive: true })
    })

    yield* Effect.promise(() => reconcileInstalled(temp.path))

    expect(existsSync(path.join(installed.path, "node_modules", "effect"))).toBe(false)
    // Removing the link must not touch the host it pointed at.
    expect(existsSync(path.join(hostEffect, "package.json"))).toBe(true)
    expect(existsSync(path.join(temp.path, ".vulkara", "vkx-staging"))).toBe(false)
  }),
)
