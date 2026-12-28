import { describe, expect, test } from "bun:test"
import { ExplorationGuard } from "@vulkara/kernel/session/runner/exploration-guard"

const observe = (state: ExplorationGuard.State, observation: Partial<ExplorationGuard.Observation> = {}) =>
  ExplorationGuard.observe(state, {
    tools: [{ fingerprint: "probe", resultHash: "same" }],
    changed: false,
    compacted: false,
    ...observation,
  })

describe("exploration guard", () => {
  test("resets no-progress when a step produces new output", () => {
    const state = ExplorationGuard.create()
    expect(observe(state).type).toBe("none")
    expect(observe(state).type).toBe("none")
    expect(state.noProgress).toBe(1)
    expect(observe(state, { tools: [{ fingerprint: "probe", resultHash: "fresh" }] }).type).toBe("none")
    expect(state.noProgress).toBe(0)
    expect(state.repeatStreak).toBe(0)
  })

  // PMT ISSUE [261228]: repeated calls warn at 3, 8 and 16 steps and only terminate at 24 steps.
  test("warns on repeated calls at 3, 8 and 16 steps and terminates at 24", () => {
    const state = ExplorationGuard.create()
    expect(observe(state).type).toBe("none")
    expect(observe(state).type).toBe("none")
    expect(observe(state).type).toBe("none")
    expect(observe(state)).toEqual({ type: "warn", text: ExplorationGuard.WARNING_NO_PROGRESS })
    expect(observe(state).type).toBe("none")
    expect(observe(state).type).toBe("none")
    expect(observe(state).type).toBe("none")
    expect(observe(state)).toEqual({ type: "warn", text: ExplorationGuard.EXPLORATION_WARNING_FIRST })
    for (let index = 0; index < 7; index++) expect(observe(state).type).toBe("none")
    expect(observe(state)).toEqual({ type: "warn", text: ExplorationGuard.EXPLORATION_WARNING_SECOND })
    for (let index = 0; index < 7; index++) expect(observe(state).type).toBe("none")
    expect(observe(state)).toEqual({ type: "terminate", text: ExplorationGuard.EXPLORATION_TERMINATED })
  })

  // PMT ISSUE [261228]: restore the 8/16/24 exploration thresholds for steps that keep exploring without changing files.
  test("warns at 8 and 16 and terminates at 24 consecutive exploration steps even with fresh output", () => {
    const state = ExplorationGuard.create()
    const warnings: string[] = []
    for (let index = 1; index <= 24; index++) {
      const action = observe(state, { tools: [{ fingerprint: `t${index}`, resultHash: `fresh-${index}` }] })
      if (action.type === "warn") warnings.push(action.text)
      if (index === 8) expect(action).toEqual({ type: "warn", text: ExplorationGuard.EXPLORATION_WARNING_FIRST })
      if (index === 16) expect(action).toEqual({ type: "warn", text: ExplorationGuard.EXPLORATION_WARNING_SECOND })
      if (index === 24) expect(action).toEqual({ type: "terminate", text: ExplorationGuard.EXPLORATION_TERMINATED })
      if (index < 8 || (index > 8 && index < 16) || (index > 16 && index < 24)) expect(action.type).toBe("none")
    }
    expect(warnings).toEqual([
      ExplorationGuard.EXPLORATION_WARNING_FIRST,
      ExplorationGuard.EXPLORATION_WARNING_SECOND,
    ])
  })

  // PMT ISSUE [261228]: a turn that keeps changing files can run indefinitely without hitting the exploration limit.
  test("resets the exploration count whenever a step changes files", () => {
    const state = ExplorationGuard.create()
    for (let index = 1; index <= 1600; index++) {
      const action = observe(state, {
        changed: index % 20 === 0,
        tools: [{ fingerprint: `t${index}`, resultHash: `fresh-${index}` }],
      })
      expect(action.type).not.toBe("terminate")
      expect(state.exploration).toBeLessThan(20)
    }
  })

  // PMT ISSUE [261228]: compaction only terminates a turn that is already stuck with no new information.
  test("does not terminate a productive turn that is compacted", () => {
    const state = ExplorationGuard.create()
    expect(observe(state, { changed: true, compacted: true })).toEqual({ type: "none" })
    expect(observe(state, { compacted: true, tools: [{ fingerprint: "other", resultHash: "new" }] })).toEqual({
      type: "none",
    })
  })

  // PMT ISSUE [261228]: the live reminder follows the active threshold and clears once progress resets it.
  test("keeps the active reminder available while thresholds are exceeded", () => {
    const state = ExplorationGuard.create()
    expect(ExplorationGuard.reminder(state)).toBeUndefined()
    for (let index = 0; index < 8; index++) observe(state, { tools: [{ fingerprint: `t${index}`, resultHash: `fresh-${index}` }] })
    expect(ExplorationGuard.reminder(state)).toBe(ExplorationGuard.EXPLORATION_WARNING_FIRST)
    for (let index = 8; index < 16; index++)
      observe(state, { tools: [{ fingerprint: `t${index}`, resultHash: `fresh-${index}` }] })
    expect(ExplorationGuard.reminder(state)).toBe(ExplorationGuard.EXPLORATION_WARNING_SECOND)
    observe(state, { changed: true, tools: [{ fingerprint: "edit", resultHash: "edit" }] })
    expect(ExplorationGuard.reminder(state)).toBeUndefined()
  })

  // PMT ISSUE [261228]: no context-window percentage warning; compaction during a no-progress streak still terminates.
  test("terminates a turn compacted while tool steps produce no new information", () => {
    const state = ExplorationGuard.create()
    expect(observe(state)).toEqual({ type: "none" })
    expect(observe(state, { compacted: true })).toEqual({
      type: "terminate",
      text: ExplorationGuard.TERMINATED_COMPACTION,
    })
  })
})
