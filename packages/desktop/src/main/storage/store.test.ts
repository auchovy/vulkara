import { describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { createSettingsStore, type SettingsStore } from "./store"

// Each test owns its directory and closes what it opened, so Windows can remove the files afterwards.
function settings() {
  const dir = mkdtempSync(path.join(tmpdir(), "vulkara-settings-"))
  const file = path.join(dir, "vulkara.settings.sqlite")
  const legacy = path.join(dir, "vulkara.settings")
  const opened: SettingsStore[] = []

  const open = () => {
    const store = createSettingsStore({ file, legacy })
    opened.push(store)

    return store
  }

  return { dir, file, legacy, open, close: () => opened.splice(0).forEach((store) => store.close()) }
}

describe("settings store", () => {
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
    env.close()
  })

  test("imports the JSON profile electron-store wrote, once, and removes it", () => {
    const env = settings()
    writeFileSync(env.legacy, JSON.stringify({ windowIds: ["a"], backgroundColor: "#121212" }, null, "\t"))
    const store = env.open()
    expect(store.get("windowIds")).toEqual(["a"])
    expect(store.get("backgroundColor")).toBe("#121212")
    expect(existsSync(env.legacy)).toBe(false)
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

  test("an unreadable legacy file is left in place and nothing is imported from it", () => {
    const env = settings()
    writeFileSync(env.legacy, "{ not json")
    const store = env.open()
    expect(store.get("anything")).toBeUndefined()
    expect(readFileSync(env.legacy, "utf8")).toBe("{ not json")
    env.close()
  })
})
