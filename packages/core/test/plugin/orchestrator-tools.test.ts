import { describe, expect, it as plain } from "bun:test"
import { Project } from "@vulkara/core/project"
import { AbsolutePath } from "@vulkara/core/schema"
import { Session } from "@vulkara/core/session"
import { SessionSchema } from "@vulkara/core/session/schema"
import { ForkEmptyError, MessageNotFoundError, NotFoundError } from "@vulkara/core/session/error"
import { parseDivergence, parseStatusPorcelain } from "@vulkara/core/git"
import { ForkTool } from "@vulkara/core/tool/plugin/fork"
import { SteerTool } from "@vulkara/core/tool/plugin/steer"
import { QueueTool } from "@vulkara/core/tool/plugin/queue"
import { SessionsTool } from "@vulkara/core/tool/plugin/sessions"
import { RecallTool, planRecall, run as runRecall } from "@vulkara/core/tool/plugin/recall"
import { Tool } from "@vulkara/core/tool"
import { Money } from "@vulkara/schema/money"
import { SessionInbox } from "@vulkara/schema/session-inbox"
import { SessionMessage } from "@vulkara/schema/session-message"
import { DateTime, Effect, Schema } from "effect"
import { executeTool, registerToolPlugin, toolIdentity } from "../lib/tool"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "./fixture"

const effectIt = testEffect(PluginTestLayer)

const sessionID = (suffix: string) => Session.ID.make(`ses_${suffix.repeat(26)}`)
const TARGET = sessionID("t")
const MINE = sessionID("m")
const OTHER = sessionID("o")

const info = (
  id: Session.ID,
  overrides: {
    title?: string
    busy?: number
    idle?: number
    directory?: string
    updated?: number
    parentID?: Session.ID
  } = {},
) =>
  Session.Info.make({
    id,
    projectID: Project.ID.global,
    title: overrides.title ?? id,
    cost: Money.USD.zero,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: {
      created: DateTime.makeUnsafe(overrides.updated ?? 0),
      updated: DateTime.makeUnsafe(overrides.updated ?? 0),
      ...(overrides.busy === undefined ? {} : { busy: DateTime.makeUnsafe(overrides.busy) }),
      ...(overrides.idle === undefined ? {} : { idle: DateTime.makeUnsafe(overrides.idle) }),
    },
    location: { directory: AbsolutePath.make(overrides.directory ?? "/workspace") },
    ...(overrides.parentID === undefined ? {} : { parentID: overrides.parentID }),
  })

const inboxItem = (id: string, from?: Session.ID) =>
  Schema.decodeUnknownSync(SessionInbox.Info)({
    type: "user",
    id,
    sessionID: TARGET,
    time: { created: 0 },
    delivery: "queue",
    payload: { text: "instruction", ...(from ? { metadata: { delivery: { from: { sessionID: from } } } } : {}) },
  })

const admitted = (id: SessionMessage.ID) =>
  Schema.decodeUnknownSync(SessionInbox.User)({
    type: "user",
    id,
    sessionID: TARGET,
    time: { created: 0 },
    delivery: "queue",
    payload: { text: "instruction" },
  })

const queued = (input: { id: string; sessionID?: Session.ID; from?: Session.ID; text?: string }) =>
  Schema.decodeUnknownSync(SessionInbox.Info)({
    type: "user",
    id: input.id,
    sessionID: input.sessionID ?? TARGET,
    time: { created: 0 },
    delivery: "queue",
    payload: {
      text: input.text ?? "instruction",
      ...(input.from ? { metadata: { delivery: { from: { sessionID: input.from } } } } : {}),
    },
  })

const call = (name: string, input: unknown) => ({
  sessionID: MINE,
  ...toolIdentity,
  call: { type: "tool-call" as const, id: `call-${name}`, name, input },
})

/** Fails with the tool error instead of a confusing `undefined` from a missing output. */
const completed = <T>(result: { status: string; output?: unknown; error?: unknown }) => {
  if (result.status !== "completed") throw new Error(JSON.stringify(result.error))

  return result.output as T
}

describe("worktree status parsing", () => {
  plain("reads ahead and behind from the left-right count", () => {
    expect(parseDivergence("3\t7\n")).toEqual({ ahead: 7, behind: 3 })
    expect(parseDivergence("0\t0")).toEqual({ ahead: 0, behind: 0 })
  })

  plain("treats any porcelain line, tracked or untracked, as dirty", () => {
    expect(parseStatusPorcelain(" M packages/core/src/git.ts\n?? note.md\n")).toBe(true)
    expect(parseStatusPorcelain("?? note.md\n")).toBe(true)
    expect(parseStatusPorcelain("")).toBe(false)
    expect(parseStatusPorcelain("\n")).toBe(false)
  })
})

describe("session time", () => {
  const time = (busy?: number, idle?: number) => ({
    created: DateTime.makeUnsafe(0),
    updated: DateTime.makeUnsafe(0),
    ...(busy === undefined ? {} : { busy: DateTime.makeUnsafe(busy) }),
    ...(idle === undefined ? {} : { idle: DateTime.makeUnsafe(idle) }),
  })

  plain("is running only while the last start is newer than the last end", () => {
    // Neither timestamp: the session has never run.
    expect(SessionSchema.sessionStatus(time())).toBe("idle")
    // Only idle: a completed run.
    expect(SessionSchema.sessionStatus(time(undefined, 5))).toBe("idle")
    // Only busy: a live run that has not ended yet.
    expect(SessionSchema.sessionStatus(time(9))).toBe("running")
    // A start after the last end is live; a start the end already covers is over.
    expect(SessionSchema.sessionStatus(time(9, 4))).toBe("running")
    expect(SessionSchema.sessionStatus(time(4, 9))).toBe("idle")
  })
})

describe("recall planning", () => {
  plain("withdraws only deliveries from this session and leaves the rest pending", () => {
    const pending = [inboxItem("msg_mine", MINE), inboxItem("msg_user"), inboxItem("msg_other", OTHER)]

    expect(planRecall({ pending, from: MINE })).toEqual({ cancel: ["msg_mine"], failed: [] })
  })

  plain("reports a delivered id and a foreign pending id instead of dropping them", () => {
    const plan = planRecall({
      pending: [inboxItem("msg_mine", MINE), inboxItem("msg_other", OTHER)],
      from: MINE,
      ids: ["msg_mine", "msg_delivered", "msg_other"],
    })

    expect(plan.cancel).toEqual(["msg_mine"])
    expect(plan.failed.map((failure) => failure.id)).toEqual(["msg_delivered", "msg_other"])
    expect(plan.failed[0].reason).toContain("already delivered")
    expect(plan.failed[1].reason).toContain("not delivered by this session")
  })

  effectIt.effect("keeps the real reason when cancelling a pending item fails", () =>
    Effect.gen(function* () {
      const result = yield* runRecall({
        pending: [inboxItem("msg_mine", MINE)],
        from: MINE,
        ids: ["msg_mine"],
        cancel: () => Effect.fail(new Error("inbox conflict")),
      })

      expect(result.cancelled).toEqual([])
      expect(result.failed).toEqual([{ id: "msg_mine", reason: "inbox conflict" }])
    }))
})

describe("fork", () => {
  const forkedInfo = (boundary: { type: "before" | "through"; messageID: SessionMessage.ID }) =>
    Session.Info.make({
      id: sessionID("f"),
      projectID: Project.ID.global,
      title: "copy",
      cost: Money.USD.zero,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: DateTime.makeUnsafe(1), updated: DateTime.makeUnsafe(1) },
      location: { directory: AbsolutePath.make("/workspace") },
      fork: { sessionID: MINE, boundary },
    })

  effectIt.live("forks the current session and copies through the newest message by default", () =>
    Effect.gen(function* () {
      const registry = yield* Tool.Service
      const calls: Array<{ sessionID: string; before?: string }> = []
      // Any delivery or interruption here would break the copy-only guarantee.
      const forbidden = () => Effect.die("fork must not run the session")
      yield* registerToolPlugin(ForkTool.Plugin, {
        session: {
          get: (input) => Effect.succeed(info(input.sessionID)),
          fork: (input) => {
            calls.push(input)

            return Effect.succeed(forkedInfo({ type: "through", messageID: SessionMessage.ID.make("msg_newest") }))
          },
          prompt: forbidden,
          interrupt: forbidden,
          inbox: { list: forbidden, cancel: forbidden, update: forbidden },
        },
      })

      const result = yield* executeTool(registry, call("fork", {}))
      const output = completed<{ id: string; boundary: { type: string; messageID: string } }>(result)

      expect(calls).toEqual([{ sessionID: MINE }])
      expect(output.id).toBe(sessionID("f"))
      expect(output.boundary).toEqual({ type: "through", messageID: "msg_newest" })
    }),
  )

  effectIt.live("forks another session before the given message", () =>
    Effect.gen(function* () {
      const registry = yield* Tool.Service
      const calls: Array<{ sessionID: string; before?: string }> = []
      yield* registerToolPlugin(ForkTool.Plugin, {
        session: {
          get: (input) => Effect.succeed(info(input.sessionID)),
          fork: (input) => {
            calls.push(input)

            return Effect.succeed(forkedInfo({ type: "before", messageID: SessionMessage.ID.make("msg_cut") }))
          },
        },
      })

      yield* executeTool(registry, call("fork", { to: TARGET, before: "msg_cut" }))

      expect(calls).toEqual([{ sessionID: TARGET, before: "msg_cut" }])
    }),
  )

  effectIt.live("reports an empty source session on its own", () =>
    Effect.gen(function* () {
      const registry = yield* Tool.Service
      yield* registerToolPlugin(ForkTool.Plugin, {
        session: {
          get: (input) => Effect.succeed(info(input.sessionID)),
          fork: (input) => Effect.fail(new ForkEmptyError({ sessionID: input.sessionID })),
        },
      })

      const result = yield* executeTool(registry, call("fork", { to: TARGET }))

      expect(result.status).toBe("error")
      expect(JSON.stringify(result.error)).toContain("no messages yet")
    }),
  )

  effectIt.live("reports a message that is not in the session on its own", () =>
    Effect.gen(function* () {
      const registry = yield* Tool.Service
      yield* registerToolPlugin(ForkTool.Plugin, {
        session: {
          get: (input) => Effect.succeed(info(input.sessionID)),
          fork: () =>
            Effect.fail(
              new MessageNotFoundError({
                sessionID: TARGET,
                messageID: SessionMessage.ID.make("msg_absent"),
              }),
            ),
        },
      })

      const result = yield* executeTool(registry, call("fork", { to: TARGET, before: "msg_absent" }))

      expect(result.status).toBe("error")
      expect(JSON.stringify(result.error)).toContain("is not in")
    }),
  )

  effectIt.live("reports a missing session on its own", () =>
    Effect.gen(function* () {
      const registry = yield* Tool.Service
      yield* registerToolPlugin(ForkTool.Plugin, {
        session: {
          get: (input) => Effect.succeed(info(input.sessionID)),
          fork: (input) => Effect.fail(new NotFoundError({ sessionID: input.sessionID })),
        },
      })

      const result = yield* executeTool(registry, call("fork", { to: TARGET }))

      expect(result.status).toBe("error")
      expect(JSON.stringify(result.error)).toContain("Session not found")
    }),
  )
})

describe("built-in orchestrator tools", () => {
  effectIt.live("sessions truncates to the limit and keeps the order the server returned", () =>
    Effect.gen(function* () {
      const registry = yield* Tool.Service
      const listed = [
        info(sessionID("a"), { title: "newest", updated: 3 }),
        info(sessionID("b"), { title: "middle", updated: 2 }),
        info(sessionID("c"), { title: "oldest", updated: 1 }),
      ]
      yield* registerToolPlugin(SessionsTool.Plugin, {
        session: { list: () => Effect.succeed({ data: listed, cursor: {} }) },
      })

      const result = yield* executeTool(registry, call("sessions", { limit: 2 }))
      const rows = completed<{ sessions: ReadonlyArray<{ id: string; title: string; worktree: unknown }> }>(
        result,
      ).sessions

      expect(result.status).toBe("completed")
      expect(rows.map((row) => row.title)).toEqual(["newest", "middle"])
      // /workspace is not a repository here, so the row says so instead of inventing a branch.
      expect(rows[0].worktree).toBeNull()
    }),
  )

  effectIt.live("recall withdraws this session's pending deliveries and touches nothing else", () =>
    Effect.gen(function* () {
      const registry = yield* Tool.Service
      const cancelled: string[] = []
      yield* registerToolPlugin(RecallTool.Plugin, {
        session: {
          get: (input) => Effect.succeed(info(input.sessionID)),
          inbox: {
            list: () =>
              Effect.succeed([inboxItem("msg_mine", MINE), inboxItem("msg_user"), inboxItem("msg_other", OTHER)]),
            cancel: (input) =>
              Effect.sync(() => {
                cancelled.push(input.inboxID)
              }),
            update: () => Effect.void,
          },
        },
      })

      const result = yield* executeTool(registry, call("recall", { to: TARGET }))

      expect(result.status).toBe("completed")
      expect(cancelled).toEqual(["msg_mine"])
      expect(result.output).toEqual({ cancelled: ["msg_mine"], failed: [] })
    }),
  )

  effectIt.live("recall fails loudly on a delivered message", () =>
    Effect.gen(function* () {
      const registry = yield* Tool.Service
      const cancelled: string[] = []
      yield* registerToolPlugin(RecallTool.Plugin, {
        session: {
          get: (input) => Effect.succeed(info(input.sessionID)),
          inbox: {
            list: () => Effect.succeed([inboxItem("msg_mine", MINE)]),
            cancel: (input) =>
              Effect.sync(() => {
                cancelled.push(input.inboxID)
              }),
            update: () => Effect.void,
          },
        },
      })

      const result = yield* executeTool(registry, call("recall", { to: TARGET, ids: ["msg_delivered"] }))

      expect(cancelled).toEqual([])
      expect(result.output.cancelled).toEqual([])
      expect(result.output.failed).toEqual([
        {
          id: "msg_delivered",
          reason: "Not pending: already delivered or unknown. Use steer to send a corrected message.",
        },
      ])
    }),
  )

  effectIt.live("steer leaves the target alone unless interruption is asked for", () =>
    Effect.gen(function* () {
      const registry = yield* Tool.Service
      let interrupted = false
      let delivered = 0
      let delivery: string | undefined
      yield* registerToolPlugin(SteerTool.Plugin, {
        session: {
          get: (input) => Effect.succeed(info(input.sessionID)),
          interrupt: () =>
            Effect.sync(() => {
              interrupted = true

              return { interrupted: true }
            }),
          prompt: (input) =>
            Effect.sync(() => {
              delivered++
              delivery = input.delivery

              return admitted(input.id ?? SessionMessage.ID.make("msg_steer"))
            }),
          inbox: {
            list: () => Effect.succeed([inboxItem("msg_mine", MINE), inboxItem("msg_user")]),
            cancel: () => Effect.void,
            update: () => Effect.void,
          },
        },
      })

      const result = yield* executeTool(registry, call("steer", { to: TARGET, text: "start over" }))

      expect(result.status).toBe("completed")
      expect(interrupted).toBe(false)
      expect(delivered).toBe(1)
      expect(delivery).toBe("steer")
      expect(result.output.interrupted).toBe(false)
      // The earlier delivery is left pending but reported, so the caller can decide to recall it.
      expect(result.output.pendingFromHere).toBe(1)
    }),
  )

  effectIt.live("queue reports duplicates and never cancels anything", () =>
    Effect.gen(function* () {
      const registry = yield* Tool.Service
      const cancelled: string[] = []
      const pending = [
        queued({ id: "msg_a", sessionID: MINE, from: OTHER }),
        queued({ id: "msg_b", sessionID: MINE, from: OTHER }),
        queued({ id: "msg_person", sessionID: MINE }),
      ]
      yield* registerToolPlugin(QueueTool.Plugin, {
        session: {
          get: ({ sessionID }) => Effect.succeed(info(sessionID)),
          inbox: {
            list: () => Effect.succeed(pending),
            cancel: (input) =>
              Effect.sync(() => {
                cancelled.push(input.inboxID)
              }),
            update: () => Effect.void,
          },
        },
      })

      const listed = completed<{
        items: Array<{ id: string; duplicates: number; from: string | null }>
      }>(yield* executeTool(registry, call("queue", {})))

      expect(listed.items.map((item) => item.duplicates)).toEqual([2, 2, 1])
      expect(listed.items.map((item) => item.from)).toEqual([OTHER, OTHER, null])
      expect(cancelled).toEqual([])
    }),
  )

  effectIt.live("queue manages a direct child but refuses any other session", () =>
    Effect.gen(function* () {
      const registry = yield* Tool.Service
      const child = info(OTHER, { parentID: MINE })
      yield* registerToolPlugin(QueueTool.Plugin, {
        session: {
          get: ({ sessionID }) => Effect.succeed(sessionID === OTHER ? child : info(sessionID)),
          inbox: {
            list: () => Effect.succeed([queued({ id: "msg_child", sessionID: OTHER, from: TARGET })]),
            cancel: () => Effect.void,
            update: () => Effect.void,
          },
        },
      })

      const managed = completed<{ items: Array<{ id: string }> }>(
        yield* executeTool(registry, call("queue", { sessionID: OTHER })),
      )
      expect(managed.items.map((item) => item.id)).toEqual(["msg_child"])

      const refused = yield* executeTool(registry, call("queue", { sessionID: TARGET }))
      expect(refused.status).toBe("error")
      expect(refused.error?.message).toContain("direct child")
    }),
  )
})
