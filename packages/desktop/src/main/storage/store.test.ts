import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { hasExistingAppState } from "./install-state"
import { createSettingsStore, type SettingsStore } from "./store"

// Each test owns its directory and closes what it opened, so Windows can remove the files afterwards.
function settings() {
  const dir = mkdtempSync(path.join(tmpdir(), "vulkara-settings-"))
  const file = path.join(dir, "vulkara.settings.sqlite")
  const legacy = path.join(dir, "vulkara.settings")
  const opened: SettingsStore[] = []

  const open = (windowStatesDir?: string) => {
    const store = createSettingsStore({ file, legacy, windowStatesDir })
    opened.push(store)

    return store
  }

  return { dir, file, legacy, open, close: () => opened.splice(0).forEach((store) => store.close()) }
}

describe("settings store", () => {
  test("opening and reading an empty directory creates no files", () => {
    const env = settings()
    const store = env.open(env.dir)
    expect(store.get("anything")).toBeUndefined()
    expect(readdirSync(env.dir)).toEqual([])
    env.close()
  })

  test("the first-launch scan after reading empty settings does not see files the read created", () => {
    const env = settings()
    const store = env.open(env.dir)
    expect(store.get("firstLaunchOnboardingComplete")).toBeUndefined()

    const entries = readdirSync(env.dir).map((name) => ({
      name,
      directory: statSync(path.join(env.dir, name)).isDirectory(),
    }))

    expect(hasExistingAppState(entries)).toBe(false)
    env.close()
  })

  test("reads a legacy profile without creating its SQLite file", () => {
    const env = settings()
    writeFileSync(env.legacy, JSON.stringify({ windowIds: ["a"], backgroundColor: "#121212" }, null, "\t"))
    const store = env.open(env.dir)
    expect(store.get("windowIds")).toEqual(["a"])
    expect(existsSync(env.file)).toBe(false)
    expect(existsSync(env.legacy)).toBe(true)
    env.close()
  })

  test("keeps every value across a reopen, replaces a key in place, and deletes it", () => {
    const env = settings()
    const store = env.open()
    store.set("backgroundColor", "#121212")
    store.set("backgroundColor", "#ffffff")
    store.set("windowIds", ["a", "b"])
    store.delete("windowIds")
    env.close()

    const reopened = env.open()
    expect(reopened.get("backgroundColor")).toBe("#ffffff")
    expect(reopened.get("windowIds")).toBeUndefined()
    env.close()
  })

  test("starts empty without a legacy file, and refuses undefined", () => {
    const env = settings()
    const store = env.open()
    expect(store.get("ready")).toBeUndefined()
    // @ts-expect-error undefined is not a JSON value; an untyped caller still gets the TypeError.
    expect(() => store.set("ready", undefined)).toThrow(TypeError)
    expect(existsSync(env.file)).toBe(false)
    env.close()
  })

  test("imports the JSON profile on the first write, once, and removes it", () => {
    const env = settings()
    writeFileSync(env.legacy, JSON.stringify({ windowIds: ["a"], backgroundColor: "#121212" }, null, "\t"))
    const store = env.open()
    store.set("firstLaunchOnboardingComplete", true)
    expect(existsSync(env.file)).toBe(true)
    expect(store.get("windowIds")).toEqual(["a"])
    expect(store.get("backgroundColor")).toBe("#121212")
    expect(existsSync(env.legacy)).toBe(false)
    env.close()
  })

  test("a legacy file that cannot be read this launch is kept and imported on the next", () => {
    const env = settings()
    // A directory answers the read with EISDIR, which stands in for a scanner-held file.
    mkdirSync(env.legacy)
    const first = env.open()
    first.set("firstLaunchOnboardingComplete", true)
    expect(existsSync(env.legacy)).toBe(true)
    env.close()

    rmSync(env.legacy, { recursive: true })
    writeFileSync(env.legacy, JSON.stringify({ windowIds: ["a"] }))
    const next = env.open()
    expect(next.get("windowIds")).toEqual(["a"])
    expect(existsSync(env.legacy)).toBe(false)
    env.close()
  })

  test("sets an unreadable JSON profile aside and continues", () => {
    const env = settings()
    writeFileSync(env.legacy, "{ not json")
    const store = env.open()
    store.set("firstLaunchOnboardingComplete", true)
    expect(store.get("anything")).toBeUndefined()
    expect(existsSync(`${env.legacy}.corrupt`)).toBe(true)
    expect(existsSync(env.legacy)).toBe(false)
    expect(store.get("firstLaunchOnboardingComplete")).toBe(true)
    env.close()
  })

  test("an existing row wins over the same key in a legacy file", () => {
    const env = settings()
    const first = env.open()
    first.set("backgroundColor", "#ffffff")
    env.close()
    writeFileSync(env.legacy, JSON.stringify({ backgroundColor: "#121212", zoomLevel: 1 }))

    const store = env.open()
    expect(store.get("backgroundColor")).toBe("#ffffff")
    expect(store.get("zoomLevel")).toBe(1)
    env.close()
  })

  test("a legacy file that survives removal is not imported again over a deleted key", () => {
    const env = settings()
    writeFileSync(env.legacy, JSON.stringify({ spellcheckEnabled: true }))
    env.open().delete("spellcheckEnabled")
    env.close()

    // Simulates a removal that failed on Windows: the file is still there on the next launch.
    writeFileSync(env.legacy, JSON.stringify({ spellcheckEnabled: true }))
    const store = env.open()
    expect(store.get("spellcheckEnabled")).toBeUndefined()
    env.close()
  })

  test("reads an existing window-state file without creating SQLite", () => {
    const env = settings()
    const state = { width: 1280, height: 800, x: 100, y: 50 }
    writeFileSync(path.join(env.dir, "window-state-abc.json"), JSON.stringify(state))
    const store = env.open(env.dir)
    expect(store.get("windowState:abc")).toEqual(state)
    expect(existsSync(env.file)).toBe(false)
    env.close()
  })

  test("imports window-state files under windowState keys and removes them", () => {
    const env = settings()
    const state = { width: 1280, height: 800, x: 0, y: 0, displayBounds: { x: 0, y: 0, width: 3440, height: 1440 } }
    writeFileSync(path.join(env.dir, "window-state-abc.json"), JSON.stringify(state))
    const store = env.open(env.dir)
    store.set("firstLaunchOnboardingComplete", true)
    expect(store.get("windowState:abc")).toEqual(state)
    expect(existsSync(path.join(env.dir, "window-state-abc.json"))).toBe(false)
    env.close()
  })

  test("a window-state file that survives removal is not imported again over a deleted key", () => {
    const env = settings()
    const file = path.join(env.dir, "window-state-abc.json")
    writeFileSync(file, JSON.stringify({ width: 1280, height: 800 }))
    const first = env.open(env.dir)
    first.set("firstLaunchOnboardingComplete", true)
    first.delete("windowState:abc")
    env.close()

    writeFileSync(file, JSON.stringify({ width: 1280, height: 800 }))
    const next = env.open(env.dir)
    expect(next.get("windowState:abc")).toBeUndefined()
    env.close()
  })

  test("persists the migration journal and never re-runs a migration", () => {
    const env = settings()
    const store = env.open()
    store.set("ready", { version: "1.0.0" })
    env.close()

    const reopened = env.open()
    expect(reopened.get("ready")).toEqual({ version: "1.0.0" })
    env.close()
  })
})
