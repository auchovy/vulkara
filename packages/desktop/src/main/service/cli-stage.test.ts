import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createSettingsStore } from "../storage/store"
import { activeStage, installStage } from "./cli-stage"
import { stageDirectoryName } from "./cli-version"

function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), "vulkara-cli-stage-"))
  const root = path.join(dir, "cli")
  const source = path.join(dir, "vulkara-cli")
  const store = createSettingsStore({ file: path.join(dir, "settings.sqlite"), legacy: path.join(dir, "settings") })
  const input = { root, source, version: "2.0.20", identity: "100:1", executable: "vulkara-cli", store }

  return { dir, root, source, store, input }
}

describe("installStage", () => {
  test("stages the canonical copy once and reuses it on the next resolve", async () => {
    const env = fixture()
    writeFileSync(env.source, "first")
    const first = await installStage(env.input)
    expect(first).toBe(path.join(env.root, stageDirectoryName("2.0.20", "100:1"), "vulkara-cli"))
    expect(readFileSync(first, "utf8")).toBe("first")
    expect(activeStage(env.input)).toBeUndefined()

    writeFileSync(env.source, "second")
    expect(await installStage(env.input)).toBe(first)
    expect(readFileSync(first, "utf8")).toBe("first")
    env.store.close()
  })

  test("a repair writes a new generation, records it, and the next resolve uses it", async () => {
    const env = fixture()
    writeFileSync(env.source, "broken")
    const broken = await installStage(env.input)
    writeFileSync(env.source, "repaired")

    const repaired = await installStage({ ...env.input, repair: true })
    expect(repaired).not.toBe(broken)
    expect(readFileSync(repaired, "utf8")).toBe("repaired")
    expect(activeStage(env.input)).toBe(repaired)
    expect(existsSync(broken)).toBe(true)

    expect(await installStage(env.input)).toBe(repaired)
    env.store.close()
  })

  test("a canonical directory without its executable gets a generation instead of overwriting it", async () => {
    const env = fixture()
    writeFileSync(env.source, "fresh")
    mkdirSync(path.join(env.root, stageDirectoryName("2.0.20", "100:1")), { recursive: true })

    const binary = await installStage(env.input)
    expect(readFileSync(binary, "utf8")).toBe("fresh")
    expect(activeStage(env.input)).toBe(binary)
    expect(existsSync(path.join(env.root, stageDirectoryName("2.0.20", "100:1")))).toBe(true)
    env.store.close()
  })

  test("a failed copy leaves no staging directory behind", async () => {
    const env = fixture()
    mkdirSync(env.root, { recursive: true })

    await expect(installStage(env.input)).rejects.toThrow()
    expect(readdirSync(env.root)).toEqual([])
    env.store.close()
  })
})
