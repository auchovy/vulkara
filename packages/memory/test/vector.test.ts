import { describe, expect, test } from "bun:test"
import { DEFAULT_SETTINGS, MemoryQuery, MemoryReference, MemorySubsystem } from "../src/index.js"
import { SCOPES, seeded } from "./fixtures.js"

/**
 * Mechanics of the vector channel, driven by the deterministic fake. The fake is not a
 * semantic model: its cosine values land far below a real embedding model's (measured
 * 2026-11: relevant 0.12-0.27, unrelated floor up to ~0.20 on a bulk corpus), so these tests
 * override the threshold for the fake instead of asserting DEFAULT_SETTINGS values. Which
 * absolute threshold bge-small needs is a golden-set spike question, not a unit-test question.
 */
const FAKE = { ...DEFAULT_SETTINGS, vectorThreshold: 0.1, vectorTopK: 3 }

describe("vector channel — trigger+vector mode", () => {
  test("an entry the model never asked for reaches the block through cosine similarity", async () => {
    const memory = await seeded({ embedder: true, settings: FAKE })
    const turn = await memory.onTurn({ query: "重启应用", scopes: SCOPES })
    expect(turn.entries.map((record) => record.id)).toContain("mem_restart")
    expect(turn.decision.vectorHits).toContain("mem_restart")
    expect(turn.decision.mode).toBe("trigger+vector")
  })

  test("a non-injectable type found by vectors is skipped, not injected", async () => {
    const memory = await seeded({ embedder: true, settings: FAKE })
    const turn = await memory.onTurn({ query: "playwright 附着", scopes: SCOPES })
    expect(turn.entries.map((record) => record.id)).not.toContain("mem_cdp")
    expect(turn.decision.skipped).toContainEqual({ id: "mem_cdp", reason: "auto_inject_type" })
  })

  test("candidates under the threshold are reported as below_threshold — the calibration ledger", async () => {
    const store = MemoryReference.createStore()
    const memory = MemorySubsystem.createSubsystem({
      store,
      embedder: {
        dimensions: 2,
        version: "fake-angled-1",
        embed: async () => [1, 0],
        embedAll: async (texts) => texts.map((text) => (text.includes("其他") ? [0.1, 0.995] : [1, 0])),
      },
      settings: { ...DEFAULT_SETTINGS, vectorThreshold: 0.4, nearDuplicateThreshold: 1 },
      clock: () => "2026-12-16T00:00:00.000Z",
    })
    await memory.save({ scope: "global", type: "convention", text: "禁止硬编码颜色", tags: [] })
    const low = await memory.save({ scope: "global", type: "convention", text: "禁止硬编码，其他条目", tags: [] })
    const turn = await memory.onTurn({ query: "禁止硬编码颜色", scopes: ["global"] })
    expect(turn.entries).toHaveLength(1)
    expect(turn.decision.skipped).toContainEqual({ id: low.record.id, reason: "below_threshold" })
  })

  test("a query with no similarity anywhere injects nothing", async () => {
    const memory = await seeded({ embedder: true, settings: FAKE })
    const turn = await memory.onTurn({ query: "今天天气怎么样", scopes: SCOPES })
    expect(turn.injectBlock).toBe("")
    expect(turn.decision.vectorHits).toHaveLength(0)
  })

  test("a trigger hit is reported alongside the vector channel instead of being replaced", async () => {
    const memory = await seeded({ embedder: true, settings: { ...FAKE, vectorThreshold: 0.05 } })
    const turn = await memory.onTurn({ query: "pp", scopes: SCOPES })
    expect(turn.entries.map((record) => record.id)).toContain("mem_pp")
    // Trigger lookup always runs in trigger+vector mode now; a non-empty vector list no longer
    // hides it.
    expect(turn.decision.triggerHits).toContain("mem_pp")
  })

  test("a high cosine without lexical evidence is skipped as no_evidence", async () => {
    const constant = async () => [1, 0]
    const store = MemoryReference.createStore()
    const memory = MemorySubsystem.createSubsystem({
      store,
      embedder: { dimensions: 2, version: "fake-constant-1", embed: constant, embedAll: async (texts) => texts.map(() => [1, 0]) },
      settings: { ...DEFAULT_SETTINGS, vectorThreshold: 0.4 },
      clock: () => "2026-12-16T00:00:00.000Z",
    })
    const saved = await memory.save({ scope: "global", type: "convention", text: "组件里禁止硬编码颜色", tags: [] })
    const turn = await memory.onTurn({ query: "今天天气怎么样", scopes: ["global"] })
    expect(turn.entries).toHaveLength(0)
    expect(turn.decision.skipped).toContainEqual({ id: saved.record.id, reason: "no_evidence" })
    expect(turn.decision.channels.vector).toBe("ran")
    // 显式 search 不走自动注入的词汇门禁：用户主动搜语义相似就该能搜到。
    const result = await memory.search({ query: "今天天气怎么样", scopes: ["global"] })
    expect(result.records.map((record) => record.id)).toContain(saved.record.id)
  })

  test("a long query that merely shares a few common bigrams is skipped as no_evidence", async () => {
    const constant = async () => [1, 0]
    const store = MemoryReference.createStore()
    const memory = MemorySubsystem.createSubsystem({
      store,
      embedder: { dimensions: 2, version: "fake-constant-1", embed: constant, embedAll: async (texts) => texts.map(() => [1, 0]) },
      settings: { ...DEFAULT_SETTINGS, vectorThreshold: 0.4 },
      clock: () => "2026-12-16T00:00:00.000Z",
    })
    const saved = await memory.save({
      scope: "global",
      type: "convention",
      text: "组件里禁止硬编码颜色，不要写魔法数字",
      tags: [],
    })
    const turn = await memory.onTurn({
      query: "今天要不要出门散步，顺便买点水果，不要下雨就好了，颜色好看一点",
      scopes: ["global"],
    })
    expect(turn.entries).toHaveLength(0)
    expect(turn.decision.skipped).toContainEqual({ id: saved.record.id, reason: "no_evidence" })
  })

  test("identical queries stay byte-identical across turns with the vector channel on", async () => {
    const memory = await seeded({ embedder: true, settings: FAKE })
    const first = await memory.onTurn({ query: "分支命名规范", scopes: SCOPES })
    const second = await memory.onTurn({ query: "分支命名规范", scopes: SCOPES })
    expect(first.injectBlock).toBe(second.injectBlock)
    expect(first.injectBlock.length).toBeLessThanOrEqual(FAKE.maxInjectedChars)
  })

  test("search keeps retrieval-only types reachable while the turn block stays empty for them", async () => {
    const memory = await seeded({ embedder: true, settings: FAKE })
    const result = await memory.search({ query: "液态玻璃", scopes: SCOPES })
    expect(result.records.map((record) => record.id)).toContain("mem_plastic")
    const turn = await memory.onTurn({ query: "液态玻璃", scopes: SCOPES })
    expect(turn.entries.map((record) => record.id)).not.toContain("mem_plastic")
  })
})

describe("cosine", () => {
  test("identical vectors score 1 and orthogonal vectors score 0", () => {
    expect(MemoryQuery.cosine([1, 2, 2], [1, 2, 2])).toBeCloseTo(1)
    expect(MemoryQuery.cosine([1, 0], [0, 1])).toBe(0)
  })

  test("a zero vector never divides by zero", () => {
    expect(MemoryQuery.cosine([0, 0], [1, 1])).toBe(0)
  })

  test("the fake embedder is deterministic and normalized", async () => {
    const embedder = MemoryReference.createFakeEmbedder()
    const first = await embedder.embed("分支命名规范")
    const second = await embedder.embed("分支命名规范")
    expect(first).toEqual(second)
    expect(first).toHaveLength(embedder.dimensions)
    expect(Math.sqrt(first.reduce((sum, value) => sum + value * value, 0))).toBeCloseTo(1)
  })
})
