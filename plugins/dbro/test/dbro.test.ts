import { describe, expect, test } from "bun:test"
import { PluginManifest } from "@vulkara/schema/plugin-manifest"
import type { ToolEditor } from "@vulkara/vkx/promise/tool"
import { Schema } from "effect"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { VALUES } from "../src/dialect.js"
import { redact } from "../src/query.js"
import { DRIVERS } from "../src/registry.js"
import * as Sources from "../src/sources.js"
import { register } from "../src/tools.js"

const root = join(import.meta.dir, "..")
const manifest = PluginManifest.decode(await Bun.file(join(root, "METAINF")).json())

function createRuntime() {
  const storage = new Map<string, Schema.Json>()
  const secrets = new Map<string, string>()
  const runtime: Sources.Runtime = {
    storage: {
      get: async (key) => storage.get(key),
      set: async (key, value) => {
        storage.set(key, value)
      },
      remove: async (key) => {
        storage.delete(key)
      },
    },
    secrets: {
      get: async (key) => secrets.get(key),
      set: async (key, value) => {
        secrets.set(key, value)
      },
      delete: async (key) => {
        secrets.delete(key)
      },
    },
  }
  return { runtime, storage, secrets }
}

function snapshotOf(outcome: Sources.Outcome) {
  if ("error" in outcome) throw new Error(outcome.error)
  return outcome.snapshot
}

const mysql: Parameters<typeof Sources.saveSource>[1] = {
  name: "mall",
  dialect: "mysql",
  host: "10.0.0.6",
  port: 3306,
  user: "readonly",
  database: "mall",
}

describe("manifest", () => {
  test("reserves the dbro namespace and advertises its skill", () => {
    expect(manifest.id).toBe("dbro")
    expect(manifest.display.tools).toEqual(["dbro.*"])
    expect((manifest.skills ?? []).map((skill) => skill.id)).toEqual(["dbro"])
    for (const skill of manifest.skills ?? [])
      expect(existsSync(join(root, skill.path))).toBe(true)
  })

  test("ships a settings page and no JSON configuration", async () => {
    const raw = await Bun.file(join(root, "METAINF")).json()
    expect(raw.configuration).toBeUndefined()
    expect(raw.entry.gui).toBe("gui/main")
  })
})

describe("skill", () => {
  test("never points the model at where data sources are configured", async () => {
    const content = await Bun.file(join(root, "skills", "dbro", "SKILL.md")).text()
    for (const word of ["vulkara.json", "设置", "环境变量", "passwordEnv", "DBRO_", "凭据存储", "加密保存"])
      expect(content).not.toContain(word)
    for (const tool of ["dbro.sources", "dbro.query", "dbro.doctor", "dbro.direct"])
      expect(content).toContain(tool)
  })
})

describe("drivers", () => {
  test("covers every dialect with a matching driver and a probe", () => {
    expect(Object.keys(DRIVERS).sort()).toEqual([...VALUES].sort())
    for (const dialect of VALUES) {
      expect(DRIVERS[dialect].dialect).toBe(dialect)
      expect(DRIVERS[dialect].probe.length).toBeGreaterThan(0)
    }
  })
})

describe("settings", () => {
  test("starts empty with the default query limits", async () => {
    const { runtime } = createRuntime()
    expect(await Sources.snapshot(runtime)).toEqual({
      sources: [],
      timeout: Sources.DEFAULT_TIMEOUT,
      maxRows: Sources.DEFAULT_MAX_ROWS,
    })
  })

  test("adds a source with engine defaults and reports it in snapshot order", async () => {
    const { runtime } = createRuntime()
    const first = snapshotOf(
      await Sources.saveSource(runtime, { name: "日志库", dialect: "elasticsearch", host: "10.0.0.10" }),
    )
    expect(first.sources).toEqual([
      {
        name: "日志库",
        dialect: "elasticsearch",
        host: "10.0.0.10",
        port: 9200,
        user: "",
        hasPassword: false,
        default: false,
      },
    ])
    const second = snapshotOf(await Sources.saveSource(runtime, mysql))
    expect(second.sources.map((source) => source.name)).toEqual(["日志库", "mall"])
    expect(second.sources[1]).toMatchObject({
      dialect: "mysql",
      port: 3306,
      user: "readonly",
      database: "mall",
    })
  })

  test("rejects bad sources instead of saving them", async () => {
    const { runtime, storage } = createRuntime()
    const bad = [
      { ...mysql, name: "  " },
      { ...mysql, name: "a".repeat(65) },
      { ...mysql, host: "" },
      { ...mysql, dialect: "mysql", database: "" },
      { ...mysql, dialect: "oracle", database: undefined },
      { ...mysql, dialect: "redis", database: "main" },
      { ...mysql, port: 70_000 },
      { ...mysql, name: "x", password: "secret", clearPassword: true },
    ]
    for (const input of bad) {
      const outcome = await Sources.saveSource(runtime, input as Parameters<typeof Sources.saveSource>[1])
      expect("error" in outcome).toBe(true)
    }
    expect(storage.size).toBe(0)
  })

  test("saves, keeps and clears the encrypted password", async () => {
    const { runtime, secrets } = createRuntime()
    const added = snapshotOf(await Sources.saveSource(runtime, { ...mysql, password: "s3cret" }))
    expect(added.sources[0]?.hasPassword).toBe(true)
    expect(secrets.get(Sources.passwordKey("mall"))).toBe("s3cret")

    const kept = snapshotOf(await Sources.saveSource(runtime, { ...mysql, host: "10.0.0.7" }))
    expect(kept.sources[0]).toMatchObject({ host: "10.0.0.7", hasPassword: true })
    expect(secrets.get(Sources.passwordKey("mall"))).toBe("s3cret")

    const replaced = snapshotOf(await Sources.saveSource(runtime, { ...mysql, password: "next" }))
    expect(replaced.sources[0]?.hasPassword).toBe(true)
    expect(secrets.get(Sources.passwordKey("mall"))).toBe("next")

    const cleared = snapshotOf(await Sources.saveSource(runtime, { ...mysql, clearPassword: true }))
    expect(cleared.sources[0]?.hasPassword).toBe(false)
    expect(secrets.has(Sources.passwordKey("mall"))).toBe(false)
  })

  test("deleting a source clears its secret and the default mark", async () => {
    const { runtime, secrets } = createRuntime()
    await Sources.saveSource(runtime, { ...mysql, password: "s3cret", makeDefault: true })
    const next = snapshotOf(await Sources.deleteSource(runtime, "mall"))
    expect(next.sources).toEqual([])
    expect(next.defaultSource).toBeUndefined()
    expect(secrets.size).toBe(0)
    expect("error" in (await Sources.deleteSource(runtime, "mall"))).toBe(true)
  })

  test("sets and clears the default source", async () => {
    const { runtime } = createRuntime()
    await Sources.saveSource(runtime, mysql)
    const set = snapshotOf(await Sources.setDefault(runtime, "mall"))
    expect(set.defaultSource).toBe("mall")
    expect(set.sources[0]?.default).toBe(true)
    expect("error" in (await Sources.setDefault(runtime, "missing"))).toBe(true)

    const cleared = snapshotOf(await Sources.setDefault(runtime, undefined))
    expect(cleared.defaultSource).toBeUndefined()
    expect(cleared.sources[0]?.default).toBe(false)
  })

  test("validates and saves query limits", async () => {
    const { runtime } = createRuntime()
    expect("error" in (await Sources.saveOptions(runtime, { timeout: 0, maxRows: 200 }))).toBe(true)
    expect("error" in (await Sources.saveOptions(runtime, { timeout: 30, maxRows: 0 }))).toBe(true)
    expect("error" in (await Sources.saveOptions(runtime, { timeout: 30, maxRows: 10_001 }))).toBe(true)

    const next = snapshotOf(await Sources.saveOptions(runtime, { timeout: 15, maxRows: 50 }))
    expect(next).toMatchObject({ timeout: 15, maxRows: 50 })
    expect(await Sources.load(runtime)).toMatchObject({ timeout: 15, maxRows: 50 })
  })

  test("testSource reports validation errors without touching the network", async () => {
    const { runtime } = createRuntime()
    const result = await Sources.testSource(runtime, { ...mysql, host: "" })
    expect(result.ok).toBe(false)
    expect(result.message).toContain("主机")
  })

  test("reads the saved secret before environment fallbacks", async () => {
    const { runtime, secrets } = createRuntime()
    const name = "catalog_test"
    const source = { name, dialect: "pg" as const }
    const previous = process.env.DBRO_CATALOG_TEST_PASSWORD
    process.env.DBRO_CATALOG_TEST_PASSWORD = "from-env"
    try {
      expect(await Sources.passwordFor(runtime, source)).toBe("from-env")
      secrets.set(Sources.passwordKey(name), "from-secret")
      expect(await Sources.passwordFor(runtime, source)).toBe("from-secret")
      secrets.delete(Sources.passwordKey(name))
    } finally {
      if (previous === undefined) delete process.env.DBRO_CATALOG_TEST_PASSWORD
      else process.env.DBRO_CATALOG_TEST_PASSWORD = previous
    }
  })
})

describe("redaction", () => {
  test("removes connection details from a driver error while keeping ordinary words", () => {
    const target = {
      host: "db.internal",
      port: 3306,
      user: "time",
      password: "s3cret",
      database: "mall",
    }
    const message = redact(
      "connect ECONNREFUSED db.internal:3306 for time on mall with s3cret; timeout 30s",
      target,
    )
    expect(message).not.toContain("db.internal")
    expect(message).not.toContain("3306")
    expect(message).not.toContain("s3cret")
    expect(message).not.toContain("mall")
    expect(message).not.toMatch(/\btime\b/)
    expect(message).toContain("timeout")
  })
})

describe("tools", () => {
  test("keeps configuration locations out of what the model sees and lists only source names", async () => {
    const { runtime } = createRuntime()
    await Sources.saveSource(runtime, { ...mysql, password: "s3cret", makeDefault: true })
    const tools = new Map<string, unknown>()
    let namespace = ""
    register(
      {
        namespace(input: { readonly description: string }) {
          namespace = input.description
        },
        add(info: { readonly name: string }) {
          tools.set(info.name, info)
        },
      } as unknown as ToolEditor,
      runtime,
    )

    expect([...tools.keys()].sort()).toEqual(["direct", "doctor", "query", "sources"])
    const descriptions = [
      namespace,
      ...[...tools.values()].map((tool) => (tool as { description: string }).description),
    ].join("\n")
    for (const word of ["vulkara.json", "设置", "环境变量", "passwordEnv", "DBRO_", "凭据存储", "secret"])
      expect(descriptions).not.toContain(word)

    const sources = tools.get("sources") as {
      execute: (input: unknown, context: unknown) => Promise<{ output: unknown; content: string }>
    }
    const result = await sources.execute({}, { signal: new AbortController().signal, progress: async () => {} })
    expect(result.output).toEqual({ sources: ["mall"], defaultSource: "mall" })
    expect(result.content).not.toContain("10.0.0.6")
    expect(result.content).not.toContain("readonly")
    expect(result.content).not.toContain("s3cret")
  })
})
