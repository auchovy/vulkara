import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { Persistence } from "@/runtime/persistence/schema"
import { settingsSchema, settingsPersistence, defaultSettings, normalizeFontFamily } from "./model"

const schema = Persistence.withInitial(settingsPersistence, defaultSettings)

const decode = Schema.decodeUnknownSync(schema)

const encode = Schema.encodeSync(schema)

describe("settings schema", () => {
  test("keeps the values plugins copy out once and discards retired preferences", () => {
    const settings = decode({
      general: {
        showStatus: true,
        showSearch: true,
        experimentalBrowser: false,
        showProjectIcon: true,
        releaseNotes: false,
        mobileDiffWrap: false,
      },
      appearance: { showProjectName: true },
      sessionSummary: { projectExpanded: false, serverExpanded: true },
      workspaces: { defaultDestination: "last-used", lastUsed: { retired: "workspace" } },
    })

    expect(settings.general).not.toHaveProperty("showStatus")
    expect(settings.general).not.toHaveProperty("showSearch")
    expect(settings.general).not.toHaveProperty("experimentalBrowser")
    expect(settings.general).not.toHaveProperty("showProjectIcon")
    expect(settings.appearance).not.toHaveProperty("showProjectName")
    expect(settings).not.toHaveProperty("sessionSummary")
    // The retired remembered destination falls back to local, and its history is dropped.
    expect(settings.workspaces).toEqual({ defaultDestination: "local" })

    const copied = (value: typeof settings) => ({
      releaseNotes: value.general.releaseNotes,
      mobileDiffWrap: value.general.mobileDiffWrap,
    })

    expect(copied(decode(encode(settings)))).toEqual({
      releaseNotes: false,
      mobileDiffWrap: false,
    })
  })

  test("uses the supplied initial values independently of the current schema", () => {
    const initial = {
      ...defaultSettings,
      general: { ...defaultSettings.general },
      appearance: { ...defaultSettings.appearance, fontSize: 20 },
    }

    const restore = Schema.decodeUnknownSync(Persistence.withInitial(settingsPersistence, initial))
    expect(restore({})).toEqual(initial)
    expect(restore({ general: { reasoningMode: "invalid", showReasoningSummaries: true } })).toEqual(initial)
  })

  test("supplies the existing defaults for an empty document", () => {
    expect(decode({})).toEqual({
      general: {
        showCustomAgents: false,
        timelineWidth: "comfortable",
        newQuestionUI: false,
        mobileTitlebarPosition: "top",
        followUpBehavior: "kinbox",
        transcriptView: "standard",
        collapseTiming: "completion",
      },
      appearance: {
        fontSize: 14,
        mono: "",
        sans: "",
        terminal: "",
        reduceMotion: "system",
      },
      keybinds: {},
      permissions: { autoApprove: false, autoApproveProjects: {} },
      workspaces: { defaultDestination: "local" },
      experimental: { crossDeviceShare: false },
      notifications: { agent: false, permissions: true, questions: true, errors: false },
      sounds: {
        agentEnabled: true,
        agent: "staplebops-01",
        permissionsEnabled: true,
        permissions: "staplebops-02",
        questionsEnabled: true,
        questions: "staplebops-05",
        errorsEnabled: true,
        errors: "nope-03",
      },
    })
  })

  test("defaults invalid preferences locally while retaining valid siblings", () => {
    const settings = decode({
      general: {
        reasoningMode: 3,
        followUpBehavior: "invalid",
        timelineWidth: "invalid",
        newQuestionUI: "invalid",
      },
      appearance: { fontSize: "large", mono: "Custom Mono", showProjectName: true },
      permissions: { autoApprove: true, autoApproveProjects: { on: true, off: false, bad: "yes" } },
      workspaces: { defaultDestination: "new", lastUsed: { good: "workspace", bad: true } },
      keybinds: { good: "ctrl+k", bad: 3 },
      notifications: { agent: false, permissions: "yes", errors: true },
      sounds: { agent: "custom", agentEnabled: false, permissions: 3 },
    })

    expect(settings.general).toMatchObject({
      followUpBehavior: "kinbox",
      timelineWidth: "comfortable",
      newQuestionUI: false,
    })
    expect(settings.appearance).toEqual({
      fontSize: 14,
      mono: "Custom Mono",
      sans: "",
      terminal: "",
      reduceMotion: "system",
    })
    expect(settings.permissions).toEqual({ autoApprove: true, autoApproveProjects: { on: true, off: false } })
    expect(settings.workspaces).toEqual({ defaultDestination: "new" })
    expect(settings.keybinds).toEqual({ good: "ctrl+k" })
    expect(settings.notifications).toEqual({ agent: false, permissions: true, questions: true, errors: true })
    expect(settings.sounds).toMatchObject({ agent: "custom", agentEnabled: false, permissions: "staplebops-02" })
    expect(decode(encode(settings))).toEqual(settings)
  })

  test.each([undefined, null, false, 7, "invalid", []].map((invalid) => [invalid]))(
    "defaults malformed sections without losing other sections: %j",
    (invalid) => {
      const defaults = decode({})
      expect(
        decode({
          general: invalid,
          appearance: { fontSize: 18 },
          keybinds: invalid,
          permissions: invalid,
          workspaces: invalid,
          notifications: invalid,
          sounds: invalid,
        }),
      ).toEqual({
        ...defaults,
        appearance: { ...defaults.appearance, fontSize: 18 },
      })
    },
  )

  test("does not silently repair invalid values during encoding", () => {
    expect(() =>
      Schema.encodeUnknownSync(settingsSchema)({ ...decode({}), appearance: { fontSize: "large" } }),
    ).toThrow()
  })
})

test.each([
  { typed: "JetBrains Mono", stored: '"JetBrains Mono"' },
  // Normalizing a stored list returns it unchanged, so reading and writing normalize twice is safe.
  { typed: '"JetBrains Mono"', stored: '"JetBrains Mono"' },
  { typed: "JetBrains Mono, Fira Code", stored: '"JetBrains Mono", "Fira Code"' },
  // Generic keywords and system extensions stay unquoted.
  { typed: "monospace, -apple-system, ui-monospace", stored: "monospace, -apple-system, ui-monospace" },
  // Quotes, angle brackets and backslashes cannot survive into inline CSS or repeat per name.
  { typed: 'Arial <button onload="x">, Fira\\Code\u0001', stored: '"Arial button onload=x", "FiraCode"' },
  // Blank pieces drop, so trailing commas and stray spaces store a clean list.
  { typed: " Mono , ,  ,", stored: '"Mono"' },
  { typed: "   ", stored: "" },
  { typed: "", stored: "" },
])("normalizeFontFamily(%s)", ({ typed, stored }) => {
  expect(normalizeFontFamily(typed)).toBe(stored)
})
