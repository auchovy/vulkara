// PMT ISSUE [261227]: 为迁入上下文模块的通知差异与上下文快照规则补充回归测试。
import { describe, expect, test } from "bun:test"
import { Option } from "effect"
import { Notices, Snapshot } from "@vulkara/context"

describe("notices", () => {
  test("changedKeys reports keys whose hashes differ in either direction", () => {
    expect(Notices.changedKeys({ a: "1", b: "2" }, { a: "1", b: "3", c: "4" })).toEqual(["b", "c"])
  })

  test("notices render per source from the last notified value", () => {
    const source = (key: string) => ({
      key,
      initial: (value: unknown) => `initial:${String(value)}`,
      changed: (previous: unknown, current: unknown) => `changed:${String(previous)}->${String(current)}`,
      removed: () => "removed",
    })
    const rendered = Notices.notices({
      sources: [source("core/date"), source("core/env")],
      previous: { "core/date": "old" },
      // PMT ISSUE [261227]: 没有此前值的来源走 initial 分支，遇到 Option.none() 且无旧值时不渲染通知。
      delta: { "core/date": Option.some("new"), "core/env": Option.some("env") },
      seq: { "core/date": 2 },
    })
    expect(rendered).toEqual([
      { key: "core/date", text: "changed:old->new", seq: 3 },
      { key: "core/env", text: "initial:env", seq: 1 },
    ])
  })

  test("nextSeq advances only the keys a shipped notice consumed", () => {
    expect(Notices.nextSeq({ a: 1 }, ["a", "b"])).toEqual({ a: 2, b: 1 })
  })
})

describe("snapshot resolution", () => {
  const stored = {
    baselineEpoch: 1,
    agentID: "agent",
    modelID: "model",
    pendingAdvance: false,
    version: 2,
    reason: "initial" as const,
    storedAgentText: "prompt",
    storedTools: 1,
  }
  const live = {
    baselineEpoch: 1,
    agentID: "agent",
    modelID: "model",
    liveAgentText: "prompt",
    liveTools: 1,
  }

  test("matching invalidation keys reuse the stored snapshot", () => {
    expect(Snapshot.resolve(stored, live)).toEqual({ rebuilt: false, version: 2, reason: "initial" })
  })

  test("model or agent prompt changes advance while an epoch change compacts", () => {
    expect(Snapshot.resolve(stored, { ...live, modelID: "other" })).toEqual({
      rebuilt: true,
      version: 3,
      reason: "advance",
    })
    expect(Snapshot.resolve(stored, { ...live, liveAgentText: "new" })).toEqual({
      rebuilt: true,
      version: 3,
      reason: "advance",
    })
    expect(Snapshot.resolve(stored, { ...live, baselineEpoch: 2 })).toEqual({
      rebuilt: true,
      version: 3,
      reason: "compaction",
    })
  })

  test("pending advance and tool adoption rebuild on the next resolve", () => {
    expect(Snapshot.resolve({ ...stored, pendingAdvance: true }, live).rebuilt).toBe(true)
    expect(Snapshot.resolve({ ...stored, storedTools: 0 }, { ...live, liveTools: 2 }).rebuilt).toBe(true)
    expect(Snapshot.resolve({ ...stored, storedTools: 0 }, { ...live, liveTools: 0 }).rebuilt).toBe(false)
  })

  test("advance preview and settled keys follow the epoch baseline", () => {
    expect(Snapshot.initial).toEqual({ version: 1, reason: "initial" })
    expect(Snapshot.advancePreview(undefined)).toEqual({ version: 1, reason: "initial", rebuiltAt: "not-needed" })
    expect(Snapshot.advancePreview(4)).toEqual({ version: 5, reason: "advance", rebuiltAt: "pending" })
    expect(Snapshot.settledKeys({ a: "1", b: "2" }, { a: "1", b: "3" })).toEqual(["b"])
  })
})
