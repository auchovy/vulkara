import { describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { builtin, ensureConfig } from "../src/config.js"

describe("config", () => {
  test("finds the bundled config inside the plugin package on every platform", () => {
    expect(existsSync(join(builtin, "templates", "baoleiji-manage-account.yaml"))).toBe(true)
  })

  test("copies the bundled config into a fresh data directory", async () => {
    const data = await mkdtemp(join(tmpdir(), "itsm-config-"))
    try {
      const target = await ensureConfig(data)
      expect(existsSync(join(target, "templates", "baoleiji-manage-account.yaml"))).toBe(true)
      expect(existsSync(join(target, "requests", "example.yaml"))).toBe(true)
      expect(existsSync(join(target, "profiles"))).toBe(true)
    } finally {
      await rm(data, { recursive: true, force: true })
    }
  })
})
