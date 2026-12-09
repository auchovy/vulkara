import { describe, expect } from "bun:test"
import { SystemMessage, UserMessage } from "@vulkara/ai/effect"
import { Agent } from "@vulkara/core/agent"
import { Plugin } from "@vulkara/core/plugin"
import { PluginHooks } from "@vulkara/core/plugin/hooks"
import { PluginHost } from "@vulkara/core/plugin/host"
import { MemoryPlugin } from "@vulkara/core/plugin/memory"
import { Location } from "@vulkara/core/location"
import { MemoryService } from "@vulkara/core/memory/service"
import { MemoryLogTable } from "@vulkara/core/memory/sql"
import { Database } from "@vulkara/core/database/database"
import { Provider } from "@vulkara/core/provider"
import { Rpc } from "@vulkara/core/rpc"
import { Session } from "@vulkara/core/session"
import { SessionMessage } from "@vulkara/core/session/message"
import { Tool } from "@vulkara/core/tool"
import { Model } from "@vulkara/schema/model"
import type { SessionHooks } from "@vulkara/vix/effect/session"
import { Effect } from "effect"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "./fixture"

const it = testEffect(PluginTestLayer)

const activate = Effect.gen(function* () {
  const plugins = yield* Plugin.Service
  yield* MemoryPlugin.Plugin.effect(yield* PluginHost.make(plugins, "test"))
})

describe("memory plugin", () => {
  it.live("registers the memory tools", () =>
    Effect.gen(function* () {
      yield* activate
      const tools = yield* Tool.Service
      const names = (yield* tools.list()).map((tool) => tool.id)
      for (const name of ["memory_save", "memory_list", "memory_search", "memory_update", "memory_forget"])
        expect(names).toContain(name)
    }),
  )

  it.live("keeps a plugin's memories in its own scope and out of the user's", () =>
    Effect.gen(function* () {
      const plugins = yield* Plugin.Service
      const owner = yield* PluginHost.make(plugins, "acme.notes")
      const saved = yield* owner.memory.save({ text: "笔记一律用 markdown" })
      expect(saved).toBeDefined()

      // Another plugin sees neither the entry nor a way to delete it by id.
      const stranger = yield* PluginHost.make(plugins, "acme.other")
      expect(yield* stranger.memory.list()).toEqual([])
      expect(yield* stranger.memory.forget(String(saved?.id))).toBe(false)

      // And the plugin cannot reach into a user entry either: ownership is checked before any write.
      const service = yield* MemoryService.Service
      const user = yield* Effect.promise(() =>
        service.subsystem.save({ scope: "global", type: "convention", text: "回复尽量简短" }),
      )
      expect(yield* owner.memory.forget(user.record.id)).toBe(false)
      expect(yield* Effect.promise(() => service.subsystem.get(user.record.id))).toBeDefined()

      expect(yield* owner.memory.forget(String(saved?.id))).toBe(true)
      expect(yield* owner.memory.list()).toEqual([])
    }),
  )

  it.live("serves the settings RPC over the same storage", () =>
    Effect.gen(function* () {
      yield* activate
      const rpc = yield* Rpc.Service

      const saved = (yield* rpc.call("vulkara.memory", "save", {
        scope: "global",
        projectID: null,
        text: "回复用中文",
        tags: ["偏好"],
      })) as { entry: { id: string }; duplicate: boolean }
      expect(saved.duplicate).toBe(false)

      const listed = (yield* rpc.call("vulkara.memory", "list", { projectID: null })) as {
        global: ReadonlyArray<{ text: string }>
      }
      expect(listed.global.map((entry) => entry.text)).toEqual(["回复用中文"])

      const updated = (yield* rpc.call("vulkara.memory", "update", {
        scope: "global",
        projectID: null,
        id: saved.entry.id,
        text: "回复尽量用中文",
        tags: [],
      })) as { entry: { text: string } | null }
      expect(updated.entry?.text).toBe("回复尽量用中文")

      yield* rpc.call("vulkara.memory", "remove", {
        scope: "global",
        projectID: null,
        id: saved.entry.id,
      })
      const after = (yield* rpc.call("vulkara.memory", "list", { projectID: null })) as {
        global: ReadonlyArray<unknown>
      }
      expect(after.global).toHaveLength(0)
    }),
  )
})

describe("memory plugin injection", () => {
  const injectedTail = (event: SessionHooks["context"], messageID: string) => {
    const target = event.messages.find((message) => message.role === "user" && message.id === messageID)
    if (target?.role !== "user") return ""
    return target.content.filter((part) => part.type === "text").map((part) => part.text).slice(1).join("\n")
  }

  const context = (sessionID: Session.ID, messageID: string, text: string): SessionHooks["context"] => ({
    sessionID,
    agent: Agent.ID.make("build"),
    model: Model.Ref.make({ providerID: Provider.ID.make("test"), id: Model.ID.make("m1") }),
    system: [],
    messages: [
      new SystemMessage({ role: "system", content: [] }),
      new UserMessage({ id: messageID, role: "user", content: [{ type: "text", text }] }),
    ],
    tools: {},
    options: {},
  })

  it.effect("lands the turn block at the tail of the prompt message, stable across steps", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const location = yield* Location.Service
      const session = yield* sessions.create({ location: { directory: location.directory } })
      const hooks = yield* PluginHooks.Service
      yield* activate

      const rpc = yield* Rpc.Service
      const saved = (yield* rpc.call("vulkara.memory", "save", {
        scope: "global",
        projectID: null,
        text: "分支命名规范：用短横线分隔，禁止斜杠和类型前缀",
        tags: ["git"],
      })) as { entry: { id: string } }
      const service = yield* MemoryService.Service
      // The injected block must not depend on an embedder: this suite runs with whatever vector
      // service the machine happens to have, so the entry carries a trigger that always matches.
      yield* Effect.promise(() => service.subsystem.addTrigger(saved.entry.id, "分支命名规范"))
      // Gate: the turn pipeline is retrieval-index-driven, not a recency window, and the block
      // stays far below the legacy 4000-char per-step cost. Measured on this exact pair.
      const turn = yield* Effect.promise(() => service.subsystem.onTurn({ query: "分支命名规范", scopes: ["global"] }))
      expect(turn.injectBlock).toContain("用短横线分隔")
      expect(turn.injectBlock.length).toBeLessThanOrEqual(400)
      // The fuzzy half is trigger-then-vector. With the embedder reachable the vector channel
      // wins and trigger reports skipped, so assert that exactly one of the two ran; the
      // lexical channel is search-only and always reports skipped on a turn lookup.
      expect([turn.decision.channels.trigger, turn.decision.channels.vector]).toContain("ran")
      expect(turn.decision.channels.lexical).toBe("skipped")
      const miss = yield* Effect.promise(() => service.subsystem.onTurn({ query: "今天天气怎么样", scopes: ["global"] }))
      expect(miss.entries).toHaveLength(0)

      const admit = (messageID: string, text: string) =>
        hooks.trigger("session", "prompt", {
          sessionID: session.id,
          messageID: SessionMessage.ID.make(messageID),
          prompt: { text },
          delivery: "steer",
        })
      yield* admit("msg_branch", "分支命名规范")

      // Step one of the turn: the block reaches the request tail, never the system section; the
      // system carries only the byte-stable save-rules protocol (channel ①).
      const first = context(session.id, "msg_branch", "分支命名规范")
      yield* hooks.trigger("session", "context", first)
      const block = injectedTail(first, "msg_branch")
      expect(block).toContain("用短横线分隔")
      expect(block).toContain("Relevant memory")
      // The hook owns retrieval only: the save rules ride the kernel's frozen baseline instruction
      // (`memory/protocol`), so nothing is pushed into the system array here.
      expect(first.system).toEqual([])
      // The block is reported as a Step-injected source, so the timeline shows one injection row.
      expect(first.injected?.find((entry) => entry.key === "memory")?.text).toBe(block)

      // An instructions synthetic joins history with role "user" after the prompt. It must not
      // hijack the retrieval query (its prose carries trigger words — a live `memory_log` case),
      // re-run the lookup, or steal the block's tail.
      const withSynthetic = context(session.id, "msg_branch", "分支命名规范")
      withSynthetic.messages.push(
        new UserMessage({
          id: "msg_instructions",
          role: "user",
          content: [{ type: "text", text: "Instructions from: AGENTS.md\npp 的含义是提交并推送" }],
        }),
      )
      yield* hooks.trigger("session", "context", withSynthetic)
      expect(withSynthetic.injected?.find((entry) => entry.key === "memory")?.text).toBe(block)
      expect(injectedTail(withSynthetic, "msg_branch")).toBe(block)
      expect(injectedTail(withSynthetic, "msg_instructions")).toBe("")

      // Step two reuses the turn result: identical bytes, so the provider cache prefix holds.
      const second = context(session.id, "msg_branch", "分支命名规范")
      yield* hooks.trigger("session", "context", second)
      expect(injectedTail(second, "msg_branch")).toBe(block)
      // The hook never touches the system array: the policy is a frozen baseline instruction.
      expect(second.system).toHaveLength(0)
      expect(second.injected?.find((entry) => entry.key === "memory")?.text).toBe(block)

      // memory_log records the one real retrieval — the cached steps and the synthetic add no
      // rows — and its query is the raw prompt, never the injected instruction text.
      const { db } = yield* Database.Service
      const rows = yield* db
        .select({ injected: MemoryLogTable.injected, mode: MemoryLogTable.mode, query: MemoryLogTable.query })
        .from(MemoryLogTable)
        .all()
      expect(rows.length).toBe(1)
      expect(rows[0]!.injected.length).toBeGreaterThan(0)
      expect(rows[0]!.mode).toBe("trigger+vector")
      expect(rows[0]!.query).toBe("分支命名规范")

      // An unrelated turn with no index hit injects nothing rather than a recency window.
      yield* admit("msg_weather", "今天天气怎么样")
      const quiet = context(session.id, "msg_weather", "今天天气怎么样")
      yield* hooks.trigger("session", "context", quiet)
      expect(injectedTail(quiet, "msg_weather")).toBe("")
      expect(quiet.injected?.some((entry) => entry.key === "memory") ?? false).toBe(false)
    }),
  )

  it.effect("a turn that never came from a user prompt retrieves nothing", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const location = yield* Location.Service
      const session = yield* sessions.create({ location: { directory: location.directory } })
      const hooks = yield* PluginHooks.Service
      yield* activate

      const rpc = yield* Rpc.Service
      yield* rpc.call("vulkara.memory", "save", {
        scope: "global",
        projectID: null,
        text: "分支命名规范：用短横线分隔，禁止斜杠和类型前缀",
        tags: ["git"],
      })
      // A bare synthetic — a restart note, a shell result, an instruction load — must not
      // become the query source even when its text would retrieve perfectly.
      const synthetic = context(session.id, "msg_synthetic", "分支命名规范")
      yield* hooks.trigger("session", "context", synthetic)
      expect(synthetic.injected?.some((entry) => entry.key === "memory") ?? false).toBe(false)
      expect(injectedTail(synthetic, "msg_synthetic")).toBe("")
    }),
  )
})
