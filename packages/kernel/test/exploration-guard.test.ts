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

  // PMT ISSUE [261230]: repeated calls warn at 3, 8, 16 and 24 steps and only terminate at 26 steps.
  test("warns on repeated calls at 3, 8, 16 and 24 steps and terminates at 26", () => {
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
    expect(observe(state)).toEqual({ type: "warn", text: ExplorationGuard.EXPLORATION_WARNING_FINAL })
    expect(observe(state).type).toBe("none")
    expect(observe(state)).toEqual({ type: "terminate", text: ExplorationGuard.EXPLORATION_TERMINATED })
  })

  // PMT ISSUE [261230]: warnings land on steps 8, 16 and 24 and termination waits until 26 so the model gets two steps to reply.
  test("warns at 8, 16 and 24 and terminates at 26 consecutive exploration steps even with fresh output", () => {
    const state = ExplorationGuard.create()
    const warnings: string[] = []
    for (let index = 1; index <= 26; index++) {
      const action = observe(state, { tools: [{ fingerprint: `t${index}`, resultHash: `fresh-${index}` }] })
      if (action.type === "warn") warnings.push(action.text)
      if (index === 8) expect(action).toEqual({ type: "warn", text: ExplorationGuard.EXPLORATION_WARNING_FIRST })
      if (index === 16) expect(action).toEqual({ type: "warn", text: ExplorationGuard.EXPLORATION_WARNING_SECOND })
      if (index === 24) expect(action).toEqual({ type: "warn", text: ExplorationGuard.EXPLORATION_WARNING_FINAL })
      if (index === 26) expect(action).toEqual({ type: "terminate", text: ExplorationGuard.EXPLORATION_TERMINATED })
      if (![8, 16, 24, 26].includes(index)) expect(action.type).toBe("none")
    }
    expect(warnings).toEqual([
      ExplorationGuard.EXPLORATION_WARNING_FIRST,
      ExplorationGuard.EXPLORATION_WARNING_SECOND,
      ExplorationGuard.EXPLORATION_WARNING_FINAL,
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
    // PMT ISSUE [261230]: the 24-step final warning replaces the 16-step one during the two grace steps.
    for (let index = 16; index < 24; index++)
      observe(state, { tools: [{ fingerprint: `t${index}`, resultHash: `fresh-${index}` }] })
    expect(ExplorationGuard.reminder(state)).toBe(ExplorationGuard.EXPLORATION_WARNING_FINAL)
    observe(state, { tools: [{ fingerprint: "t25", resultHash: "fresh-25" }] })
    expect(ExplorationGuard.reminder(state)).toBe(ExplorationGuard.EXPLORATION_WARNING_FINAL)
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
