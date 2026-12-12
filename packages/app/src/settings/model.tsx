import { produce, reconcile } from "solid-js/store"
import { createEffect, createMemo } from "solid-js"
import { createMediaQuery } from "@solid-primitives/media"
import { Effect, Option, Predicate, Schema, SchemaGetter } from "effect"
import { createSimpleContext } from "@vulkara/ui/context"
import { persisted } from "@/runtime/persistence/storage"
import { Persistence } from "@/runtime/persistence/schema"
import { ScopedKey, type ServerScope } from "@/runtime/server/scope"

export type Settings = typeof settingsSchema.Type

export type WorkspaceDefaultDestination = Settings["workspaces"]["defaultDestination"]

export type FollowUpBehavior = Settings["general"]["followUpBehavior"]

export type TranscriptViewMode = Settings["general"]["transcriptView"]

export type CollapseTiming = Settings["general"]["collapseTiming"]

export type TimelineWidth = Settings["general"]["timelineWidth"]

export type ReduceMotion = Settings["appearance"]["reduceMotion"]

export type NotificationSettings = Settings["notifications"]

export type SoundSettings = Settings["sounds"]

// Names a project for per-project settings: project IDs are only unique within one server.
export function projectSettingsKey(scope: ServerScope, projectID: string | undefined) {
  return projectID ? ScopedKey.from(scope, projectID) : undefined
}

// Fonts resolve through `@vulkara/ui/font`; each role's stack is declared once in `packages/ui/src/styles/theme.css`.
export { normalizeFontFamily } from "@vulkara/ui/font"

const generalSchema = Persistence.struct({
  // Owned by the updater plugin, which copies it out once; kept so settings rewrites cannot drop it first.
  releaseNotes: Persistence.optional(Schema.Boolean),
  showCustomAgents: Schema.Boolean,
  timelineWidth: Schema.Literals(["focused", "comfortable", "wide"]),
  // The redesigned keyboard-first question dock, off until it ships.
  newQuestionUI: Schema.Boolean,
  mobileTitlebarPosition: Schema.Literals(["top", "bottom"]),
  // Owned by the review plugin, which copies it out once; kept so settings rewrites cannot drop it first.
  mobileDiffWrap: Persistence.optional(Schema.Boolean),
  followUpBehavior: Schema.Literals(["kinbox", "steer"]),
  transcriptView: Schema.Literals(["compact", "standard", "detailed", "verbose"]),
  collapseTiming: Schema.Literals(["completion", "next-input"]),
})

const appearanceSchema = Persistence.struct({
  fontSize: Schema.Number,
  mono: Schema.String,
  sans: Schema.String,
  terminal: Schema.String,
  sidebarOpen: Persistence.optional(Schema.Boolean),
  // The width the user pinned by dragging the navigation edge. Absent means the default column width.
  sidebarWidth: Persistence.optional(Schema.Number),
  // "always" and "never" replaced the old "on" and "off", which `settingsPersistence` still reads.
  reduceMotion: Schema.Literals(["system", "always", "never"]),
})

const permissionsSchema = Persistence.struct({
  // The default for every project.
  autoApprove: Schema.Boolean,
  // Projects that override the default, keyed by server scope and project ID. Absent projects use the default.
  autoApproveProjects: Persistence.record(
    Schema.Boolean.pipe(Schema.catchDecoding(() => Effect.succeed(Option.none()))),
  ),
})

const workspacesSchema = Persistence.struct({
  defaultDestination: Schema.Literals(["local", "new"]),
})

const experimentalSchema = Persistence.struct({
  // Cross-device sharing: off until the user turns it on, and never applied by a server on its own.
  crossDeviceShare: Schema.Boolean,
})

const notificationsSchema = Persistence.struct({
  agent: Schema.Boolean,
  permissions: Schema.Boolean,
  questions: Schema.Boolean,
  errors: Schema.Boolean,
})

const soundsSchema = Persistence.struct({
  agentEnabled: Schema.Boolean,
  agent: Schema.String,
  permissionsEnabled: Schema.Boolean,
  permissions: Schema.String,
  questionsEnabled: Schema.Boolean,
  questions: Schema.String,
  errorsEnabled: Schema.Boolean,
  errors: Schema.String,
})

export const settingsSchema = Persistence.struct({
  general: generalSchema,
  appearance: appearanceSchema,
  keybinds: Persistence.record(Schema.String.pipe(Schema.catchDecoding(() => Effect.succeed(Option.none())))),
  permissions: permissionsSchema,
  workspaces: workspacesSchema,
  experimental: experimentalSchema,
  notifications: notificationsSchema,
  sounds: soundsSchema,
})

// Reduce motion used to store "on" and "off", which read as the opposite of what they did.
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- a migration reads any persisted value; unrecognized ones pass through untouched
function legacyReduceMotion(value: unknown) {
  if (value === "on") return "always"

  if (value === "off") return "never"

  return value
}

// Follow-up behavior stored "queue" until the delivery mode was renamed to "kinbox"; the behavior is unchanged.
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- a migration reads any persisted value; unrecognized ones pass through untouched
function legacyFollowUpBehavior(value: unknown) {
  if (value === "queue") return "kinbox"

  return value
}

export const settingsPersistence = Persistence.migrate(
  settingsSchema,
  Persistence.legacy({
    appearance: Persistence.optional(Schema.Unknown),
    general: Persistence.optional(Schema.Unknown),
  }).pipe(
    Schema.decode({
      decode: SchemaGetter.transform((value) => {
        const appearance = value.appearance
        const general = value.general

        return {
          ...value,
          general: Predicate.isObject(general)
            ? { ...general, followUpBehavior: legacyFollowUpBehavior(general.followUpBehavior) }
            : general,
          appearance: Predicate.isObject(appearance)
            ? {
                ...appearance,
                // Inter shipped as the UI face until it was removed from the bundle; an empty value selects the default.
                sans: appearance.sans === "Inter" ? "" : appearance.sans,
                reduceMotion: legacyReduceMotion(appearance.reduceMotion),
              }
            : appearance,
        }
      }),
      encode: SchemaGetter.transform((value) => value),
    }),
  ),
)

export const defaultSettings: Settings = {
  general: {
    showCustomAgents: false,
    timelineWidth: "comfortable",
    newQuestionUI: false,
    mobileTitlebarPosition: "top",
    followUpBehavior: "kinbox",
    transcriptView: "standard",
    collapseTiming: "completion",
  },
  appearance: { fontSize: 14, mono: "", sans: "", terminal: "", reduceMotion: "system" },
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
}

function withFallback<T>(read: () => T | undefined, fallback: T) {
  return createMemo(() => read() ?? fallback)
}

export const { use: useSettings, provider: SettingsProvider } = createSimpleContext({
  name: "Settings",
  gate: false,
  init: () => {
    const [store, setStore, , ready] = persisted({ key: "settings.v3" }, settingsPersistence, defaultSettings)

    const showCustomAgents = withFallback(
      () => store.general?.showCustomAgents,
      defaultSettings.general.showCustomAgents,
    )

    const fontSize = withFallback(() => store.appearance?.fontSize, defaultSettings.appearance.fontSize)

    createEffect(() => {
      if (typeof document === "undefined") return
      const root = document.documentElement
      // UI chrome keeps the design scale (14px) so menus, lists and controls stay stable;
      // only the conversation body follows the reader's size setting.
      const px = (value: number) => `${Math.round(((value * fontSize()) / 14) * 100) / 100}px`
      root.style.setProperty("--font-size-small", "14px")
      root.style.setProperty("--font-size-base", "14px")
      root.style.setProperty("--font-size-large", "18px")
      root.style.setProperty("--font-size-x-large", "20px")
      root.style.setProperty("--content-font-size", px(14))
    })

    const reduceMotion = withFallback(() => store.appearance?.reduceMotion, defaultSettings.appearance.reduceMotion)
    const systemReducedMotion = createMediaQuery("(prefers-reduced-motion: reduce)")

    // Motion styles key off this attribute instead of the media query so the setting can override the system.
    createEffect(() => {
      if (typeof document === "undefined") return
      const reduce = reduceMotion() === "system" ? systemReducedMotion() : reduceMotion() === "always"
      document.documentElement.dataset.motion = reduce ? "reduce" : "full"
    })

    const timelineWidth = withFallback(() => store.general?.timelineWidth, defaultSettings.general.timelineWidth)

    // The session column's width token keys off this attribute, so every surface sharing it follows the setting.
    createEffect(() => {
      if (typeof document === "undefined") return
      document.documentElement.dataset.timelineWidth = timelineWidth()
    })

    const autoApproveDefault = withFallback(
      () => store.permissions?.autoApprove,
      defaultSettings.permissions.autoApprove,
    )

    // A project's explicit choice, or undefined when it uses the default.
    const autoApproveOverride = (project: ScopedKey | undefined) =>
      project ? store.permissions?.autoApproveProjects?.[project] : undefined

    return {
      ready,
      get current() {
        return store
      },
      general: {
        showCustomAgents,
        setShowCustomAgents(value: boolean) {
          setStore("general", "showCustomAgents", value)
        },
        timelineWidth,
        setTimelineWidth(value: TimelineWidth) {
          setStore("general", "timelineWidth", value)
        },
        newQuestionUI: withFallback(() => store.general?.newQuestionUI, defaultSettings.general.newQuestionUI),
        setNewQuestionUI(value: boolean) {
          setStore("general", "newQuestionUI", value)
        },
        mobileTitlebarPosition: withFallback(
          () => store.general?.mobileTitlebarPosition,
          defaultSettings.general.mobileTitlebarPosition,
        ),
        setMobileTitlebarPosition(value: "top" | "bottom") {
          setStore("general", "mobileTitlebarPosition", value)
        },
        followUpBehavior: withFallback(() => store.general?.followUpBehavior, defaultSettings.general.followUpBehavior),
        setFollowUpBehavior(value: FollowUpBehavior) {
          setStore("general", "followUpBehavior", value)
        },
        transcriptView: withFallback(() => store.general?.transcriptView, defaultSettings.general.transcriptView),
        setTranscriptView(value: "compact" | "standard" | "detailed" | "verbose") {
          setStore("general", "transcriptView", value)
        },
        collapseTiming: withFallback(() => store.general?.collapseTiming, defaultSettings.general.collapseTiming),
        setCollapseTiming(value: "completion" | "next-input") {
          setStore("general", "collapseTiming", value)
        },
      },
      experimental: {
        crossDeviceShare: withFallback(
          () => store.experimental?.crossDeviceShare,
          defaultSettings.experimental.crossDeviceShare,
        ),
        setCrossDeviceShare(value: boolean) {
          setStore("experimental", "crossDeviceShare", value)
        },
      },
      visibility: {
        customAgents: showCustomAgents,
      },
      appearance: {
        fontSize,
        setFontSize(value: number) {
          setStore("appearance", "fontSize", value)
        },
        font: withFallback(() => store.appearance?.mono, defaultSettings.appearance.mono),
        setFont(value: string) {
          setStore("appearance", "mono", value.trim())
        },
        uiFont: withFallback(() => store.appearance?.sans, defaultSettings.appearance.sans),
        setUIFont(value: string) {
          setStore("appearance", "sans", value.trim())
        },
        terminalFont: withFallback(() => store.appearance?.terminal, defaultSettings.appearance.terminal),
        setTerminalFont(value: string) {
          setStore("appearance", "terminal", value.trim())
        },
        sidebarOpen: withFallback(() => store.appearance?.sidebarOpen, true),
        setSidebarOpen(value: boolean) {
          setStore("appearance", "sidebarOpen", value)
        },
        sidebarWidth: withFallback(() => store.appearance?.sidebarWidth, 300),
        setSidebarWidth(value: number) {
          setStore("appearance", "sidebarWidth", value)
        },
        reduceMotion,
        setReduceMotion(value: ReduceMotion) {
          setStore("appearance", "reduceMotion", value)
        },
      },
      keybinds: {
        get: (action: string) => store.keybinds?.[action],
        set(action: string, keybind: string) {
          setStore("keybinds", action, keybind)
        },
        reset(action: string) {
          // A returned object would merge into the stored one, keeping the key; delete it on the store itself.
          setStore(
            "keybinds",
            produce((draft) => {
              delete draft[action]
            }),
          )
        },
        resetAll() {
          setStore("keybinds", reconcile({}))
        },
      },
      permissions: {
        autoApproveDefault,
        setAutoApproveDefault(value: boolean) {
          setStore("permissions", "autoApprove", value)
        },
        autoApproveOverride,
        // Undefined makes the project use the default again.
        setAutoApproveOverride(project: ScopedKey, value: boolean | undefined) {
          const projects = { ...store.permissions?.autoApproveProjects }

          if (value === undefined) delete projects[project]
          else projects[project] = value
          setStore("permissions", "autoApproveProjects", reconcile(projects))
        },
        // Whether a project's requests are approved without asking.
        autoApproves: (project: ScopedKey | undefined) => autoApproveOverride(project) ?? autoApproveDefault(),
        // Whether any request on the server may be approved without asking.
        autoApprovesOnServer(scope: ServerScope) {
          if (autoApproveDefault()) return true
          const prefix = ScopedKey.prefix(scope)

          return Object.entries(store.permissions?.autoApproveProjects ?? {}).some(
            ([key, value]) => value && key.startsWith(prefix),
          )
        },
      },
      workspaces: {
        defaultDestination: withFallback(
          () => store.workspaces?.defaultDestination,
          defaultSettings.workspaces.defaultDestination,
        ),
        setDefaultDestination(value: WorkspaceDefaultDestination) {
          setStore("workspaces", (current) => ({
            ...defaultSettings.workspaces,
            ...current,
            defaultDestination: value,
          }))
        },
      },
      notifications: {
        agent: withFallback(() => store.notifications?.agent, defaultSettings.notifications.agent),
        setAgent(value: boolean) {
          setStore("notifications", "agent", value)
        },
        permissions: withFallback(() => store.notifications?.permissions, defaultSettings.notifications.permissions),
        setPermissions(value: boolean) {
          setStore("notifications", "permissions", value)
        },
        questions: withFallback(() => store.notifications?.questions, defaultSettings.notifications.questions),
        setQuestions(value: boolean) {
          setStore("notifications", "questions", value)
        },
        errors: withFallback(() => store.notifications?.errors, defaultSettings.notifications.errors),
        setErrors(value: boolean) {
          setStore("notifications", "errors", value)
        },
      },
      sounds: {
        agentEnabled: withFallback(() => store.sounds?.agentEnabled, defaultSettings.sounds.agentEnabled),
        setAgentEnabled(value: boolean) {
          setStore("sounds", "agentEnabled", value)
        },
        agent: withFallback(() => store.sounds?.agent, defaultSettings.sounds.agent),
        setAgent(value: string) {
          setStore("sounds", "agent", value)
        },
        permissionsEnabled: withFallback(
          () => store.sounds?.permissionsEnabled,
          defaultSettings.sounds.permissionsEnabled,
        ),
        setPermissionsEnabled(value: boolean) {
          setStore("sounds", "permissionsEnabled", value)
        },
        permissions: withFallback(() => store.sounds?.permissions, defaultSettings.sounds.permissions),
        setPermissions(value: string) {
          setStore("sounds", "permissions", value)
        },
        questionsEnabled: withFallback(() => store.sounds?.questionsEnabled, defaultSettings.sounds.questionsEnabled),
        setQuestionsEnabled(value: boolean) {
          setStore("sounds", "questionsEnabled", value)
        },
        questions: withFallback(() => store.sounds?.questions, defaultSettings.sounds.questions),
        setQuestions(value: string) {
          setStore("sounds", "questions", value)
        },
        errorsEnabled: withFallback(() => store.sounds?.errorsEnabled, defaultSettings.sounds.errorsEnabled),
        setErrorsEnabled(value: boolean) {
          setStore("sounds", "errorsEnabled", value)
        },
        errors: withFallback(() => store.sounds?.errors, defaultSettings.sounds.errors),
        setErrors(value: string) {
          setStore("sounds", "errors", value)
        },
      },
    }
  },
})
