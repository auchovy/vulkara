import { describe, expect, test } from "bun:test"
import { PluginManifest } from "@vulkara/schema/plugin-manifest"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { VALUES } from "../src/dialect.js"
import { DRIVERS } from "../src/registry.js"
import * as Sources from "../src/sources.js"

const manifest = PluginManifest.decode(await Bun.file(join(import.meta.dir, "..", "METAINF")).json())

describe("manifest", () => {
  test("reserves the dbro namespace and advertises its skill", () => {
    expect(manifest.id).toBe("vulkara.dbro")
    expect(manifest.display.tools).toEqual(["dbro.*"])
    expect((manifest.skills ?? []).map((skill) => skill.id)).toEqual(["dbro"])
    for (const skill of manifest.skills ?? [])
      expect(existsSync(join(import.meta.dir, "..", skill.path))).toBe(true)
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

describe("sources", () => {
  test("parses URL shorthand and defaults the port, user and name", () => {
    const settings = Sources.settings({ sources: ["mysql://readonly@10.0.0.6/mall"] }, {})
    expect(settings.errors).toEqual([])
    expect(settings.sources).toEqual([
      {
        name: "mysql:10.0.0.6/mall",
        dialect: "mysql",
        host: "10.0.0.6",
        port: 3306,
        user: "readonly",
        database: "mall",
      },
    ])
  })

  test("lets the runtime config override a project source with the same name", () => {
    const settings = Sources.settings(
      { sources: ["mall=dm://SYSDBA@10.0.0.5/BIZ"] },
      { sources: ["mall=pg://readonly@10.0.0.7/analytics"] },
    )
    expect(settings.sources).toHaveLength(1)
    expect(settings.sources[0]?.dialect).toBe("pg")
    expect(settings.sources[0]?.database).toBe("analytics")
  })

  test("reports bad entries instead of dropping them silently", () => {
    const settings = Sources.settings({ sources: ["mssql://host/db", "name=broken"] }, {})
    expect(settings.sources).toEqual([])
    expect(settings.errors).toHaveLength(2)
  })

  test("parses every engine with its own defaults", () => {
    const settings = Sources.settings(
      {
        sources: [
          "fin=ora://scott@10.0.0.8/ORCLPDB1",
          "cache=redis://10.0.0.9/2",
          "logs=es://10.0.0.10",
          "mq=rabbitmq://monitor@10.0.0.11",
          "amq=activemq://10.0.0.12",
        ],
      },
      {},
    )
    expect(settings.errors).toEqual([])
    expect(
      settings.sources.map((source) => [source.name, source.dialect, source.port, source.user, source.database]),
    ).toEqual([
      ["fin", "oracle", 1521, "scott", "ORCLPDB1"],
      ["cache", "redis", 6379, "", "2"],
      ["logs", "elasticsearch", 9200, "", undefined],
      ["mq", "rabbitmq", 15672, "monitor", undefined],
      ["amq", "activemq", 8161, "admin", undefined],
    ])
  })

  test("reads TLS from the scheme or the secure flag", () => {
    const settings = Sources.settings(
      {
        sources: [
          "cache=rediss://cache.example:6380/0",
          "logs=es://10.0.0.10:9243?secure=true",
          { name: "mq", dialect: "rabbitmq", host: "10.0.0.11", secure: true },
          "plain=es://10.0.0.12:9200",
        ],
      },
      {},
    )
    expect(settings.errors).toEqual([])
    expect(settings.sources.map((source) => source.secure)).toEqual([true, true, true, undefined])
  })

  test("names the password environment variable", () => {
    const settings = Sources.settings({ sources: ["report prod=pg://readonly@host/db"] }, {})
    expect(Sources.passwordEnv(settings.sources[0]!)).toBe("DBRO_REPORT_PROD_PASSWORD")
  })
})
