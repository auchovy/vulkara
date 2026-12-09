import { describe, expect, test } from "bun:test"
import { DEFAULT_SETTINGS, MemoryReference, MemorySubsystem } from "../src/index.js"
import type { Embedder, Store } from "../src/index.js"
import { SCOPES, TURN_GOLD, fixedClock, seeded } from "./fixtures.js"

const BROKEN: Embedder = {
  dimensions: 256,
  version: "missing-binary",
  embed: () => Promise.reject(new Error("llama-embedding binary not shipped")),
  embedAll: () => Promise.reject(new Error("llama-embedding binary not shipped")),
}

function harness(overrides: Partial<Store>): Store {
  const store = MemoryReference.createStore()
  return { ...store, ...overrides }
}

describe("degradation — the memory system must never fail the request", () => {
  test("no embedder at all: the trigger channel keeps carrying turns", async () => {
    const memory = await seeded()
    const trigger = await memory.onTurn({ query: "pp", scopes: SCOPES })
    expect(trigger.entries.map((record) => record.id)).toContain("mem_pp")
    expect(trigger.decision.channels.vector).toBe("skipped")
    expect(trigger.decision.channels.trigger).toBe("ran")
    // A CJK sentence is not a trigger: without an embedder it injects nothing rather than
    // manufacturing bigrams out of it.
    const semantic = await memory.onTurn({ query: "分支命名规范", scopes: SCOPES })
    expect(semantic.entries).toHaveLength(0)
  })

  test("an embedder that rejects falls back to the trigger channel instead of losing the turn", async () => {
    const memory = MemorySubsystem.createSubsystem({
      store: MemoryReference.createStore(),
      embedder: BROKEN,
      clock: fixedClock(),
    })
    const saved = await memory.save({ scope: "global", type: "preference", text: "临时命令缩写 xx = 实验性重启", triggers: ["xx"] })
    expect(saved.record.embedding).toBeUndefined()
    expect(saved.record.embedVersion).toBeUndefined()
    const trigger = await memory.onTurn({ query: "xx", scopes: SCOPES })
    expect(trigger.entries.map((record) => record.id)).toContain(saved.record.id)
    expect(trigger.decision.channels.vector).toBe("failed")
    expect(trigger.decision.channels.trigger).toBe("ran")
    // The fallback is surface-exact; a paraphrase of the entry is not a trigger.
    const fuzzy = await memory.onTurn({ query: "实验性重启", scopes: SCOPES })
    expect(fuzzy.entries).toHaveLength(0)
  })

  test("a trigger read that rejects is reported, not thrown", async () => {
    const memory = MemorySubsystem.createSubsystem({
      store: harness({ findTriggers: async () => Promise.reject(new Error("database is locked")) }),
      clock: fixedClock(),
    })
    const saved = await memory.save({ scope: "global", type: "preference", text: "缩写 qq = 快速回复", triggers: ["qq"] })
    const turn = await memory.onTurn({ query: "qq", scopes: SCOPES })
    expect(turn.entries.map((record) => record.id)).not.toContain(saved.record.id)
    expect(turn.decision.channels.trigger).toBe("failed")
  })

  test("inject off renders nothing at all", async () => {
    const memory = await seeded({ settings: { ...DEFAULT_SETTINGS, inject: "off" } })
    for (const gold of TURN_GOLD) {
      const turn = await memory.onTurn({ query: gold.query, scopes: SCOPES })
      expect(turn.injectBlock).toBe("")
      expect(turn.decision.injected).toHaveLength(0)
      expect(turn.decision.injectedChars).toBe(0)
    }
  })

  test("trigger mode auto-injects only exact surface forms, no fuzzy channels", async () => {
    const memory = await seeded({ settings: { ...DEFAULT_SETTINGS, inject: "trigger" } })
    const hit = await memory.onTurn({ query: "pp", scopes: SCOPES })
    expect(hit.entries.map((record) => record.id)).toContain("mem_pp")
    const miss = await memory.onTurn({ query: "分支命名规范", scopes: SCOPES })
    expect(miss.entries.map((record) => record.id)).not.toContain("mem_branch")
    expect(miss.decision.channels.vector).toBe("skipped")
    expect(miss.decision.channels.lexical).toBe("skipped")
  })

  test("a CJK sentence is never a trigger, however many bigrams it shares", async () => {
    // Regression: "继续" tokenized to one bigram and scored every entry containing it at 1.0,
    // injecting an unrelated timeline note (live memory_log, 2026-11-27). The turn no longer
    // tokenizes at all, so both the terse and the rich form stay out.
    const memory = MemorySubsystem.createSubsystem({
      store: MemoryReference.createStore(),
      clock: fixedClock(),
    })
    await memory.save({ scope: "global", type: "convention", text: "引导气泡夹在两段工作之间，工作在气泡下方继续折叠" })
    for (const query of ["继续", "气泡下方继续折叠"]) {
      const turn = await memory.onTurn({ query, scopes: SCOPES })
      expect(turn.entries).toHaveLength(0)
      expect(turn.injectBlock).toBe("")
    }
    // An ASCII word is a surface form, but it reaches the block only when the entry declared
    // it as a trigger at save time.
    const consul = await memory.save({
      scope: "global",
      type: "preference",
      text: "wpskb 生产的 consul 配置在 etcd 迁移后要保持双写",
      triggers: ["consul"],
    })
    const word = await memory.onTurn({ query: "consul", scopes: SCOPES })
    expect(word.entries.map((record) => record.id)).toContain(consul.record.id)
    // search is the explicit path and keeps the lenient lexical hits.
    const found = await memory.search({ query: "继续", scopes: SCOPES })
    expect(found.records).toHaveLength(1)
  })

  test("empty query injects nothing", async () => {
    const memory = await seeded()
    const turn = await memory.onTurn({ query: "   ", scopes: SCOPES })
    expect(turn.injectBlock).toBe("")
  })
})
