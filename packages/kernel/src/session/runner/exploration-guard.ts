// PMT ISSUE [261227]: replace read-only step counting with a progress-based guard so turns cannot keep burning context without results.
// PMT ISSUE [261228]: restore the 8/16/24 exploration thresholds for consecutive steps without file changes, while keeping the repeat/no-progress and compaction signals.
// PMT ISSUE [261228]: drop context-window percentage warnings because prior turns' occupancy would trigger them unfairly.
// PMT ISSUE [261228]: warn at 8 and 16 steps, terminate at 24 steps; no FINAL WARNING wording and no 16-step termination.
export * as ExplorationGuard from "./exploration-guard.js"

export const WARNING_STEPS = 8
export const REPEAT_LIMIT = 3
// PMT ISSUE [261228]: restore the 8/16/24 exploration warning and termination thresholds requested by the user.
export const EXPLORATION_WARNING_STEPS = 8
export const EXPLORATION_SECOND_WARNING_STEPS = 16
// PMT ISSUE [261230]: 24 steps is the final warning, not the stop; two grace steps let the model reply before the forced end.
export const EXPLORATION_FINAL_WARNING_STEPS = 24
export const EXPLORATION_TERMINATE_STEPS = 26
// PMT [261231]: 限制已见结果哈希集合的保留数量，避免长会话内存无限增长。
const SEEN_LIMIT = 1000

// PMT ISSUE [261228]: strengthen warning wording so the model cannot read it as a soft suggestion.
export const WARNING_NO_PROGRESS =
  "WARNING: RECENT TOOL CALLS PRODUCED NO NEW INFORMATION OR CHANGES. STOP REPEATING EXPLORATION AND DO NOT CALL THE SAME TOOLS AGAIN. YOUR NEXT RESPONSE MUST EITHER EDIT FILES TO MAKE PROGRESS ON THE USER'S TASK OR REPLY TO THE USER WITH YOUR FINDINGS."
// PMT ISSUE [261230]: keep the 8 and 16 step warnings as plain count notices; 24 steps requires a reply; only 26 steps terminates.
export const EXPLORATION_WARNING_FIRST = "WARNING: 8 CONSECUTIVE STEPS WITHOUT CHANGING ANY FILE."
export const EXPLORATION_WARNING_SECOND = "WARNING: 16 CONSECUTIVE STEPS WITHOUT CHANGING ANY FILE."
// PMT ISSUE [261230]: the 24-step warning only states the count and requires a reply, leaving the two grace steps to do so.
export const EXPLORATION_WARNING_FINAL =
  "WARNING: 24 CONSECUTIVE STEPS WITHOUT CHANGING ANY FILE. YOU MUST EDIT FILES OR REPLY TO THE USER IN THIS RESPONSE."
export const EXPLORATION_TERMINATED = "This turn was terminated after 26 consecutive steps without changing any file."
export const TERMINATED_COMPACTION =
  "This turn was terminated because the context was compacted while tool steps were producing no new information or changes."

export type ToolObservation = {
  readonly fingerprint: string
  readonly resultHash?: string
}

export type Observation = {
  readonly tools: ReadonlyArray<ToolObservation>
  readonly changed: boolean
  readonly compacted: boolean
}

export type Action =
  | { readonly type: "none" }
  | { readonly type: "warn"; readonly text: string }
  | { readonly type: "terminate"; readonly text: string }

export interface State {
  readonly seen: Set<string>
  noProgress: number
  repeatStreak: number
  lastSignature: string | undefined
  warned: boolean
  // PMT ISSUE [261228]: track consecutive tool steps without file changes separately from no-progress.
  exploration: number
  explorationWarned: boolean
  explorationSecondWarned: boolean
  // PMT ISSUE [261230]: track the 24-step final warning separately from termination at 26.
  explorationFinalWarned: boolean
}

export const create = (): State => ({
  seen: new Set(),
  noProgress: 0,
  repeatStreak: 0,
  lastSignature: undefined,
  warned: false,
  exploration: 0,
  explorationWarned: false,
  explorationSecondWarned: false,
  // PMT ISSUE [261230]: start the 24-step final warning as unwarned.
  explorationFinalWarned: false,
})

// PMT ISSUE [261228]: keep the active warning on every request tail so the model cannot ignore a one-shot notice.
export const reminder = (state: State): string | undefined => {
  // PMT ISSUE [261230]: the 24-step final warning replaces the earlier warnings and stays on the tail through the two grace steps.
  if (state.exploration >= EXPLORATION_FINAL_WARNING_STEPS) return EXPLORATION_WARNING_FINAL
  if (state.exploration >= EXPLORATION_SECOND_WARNING_STEPS) return EXPLORATION_WARNING_SECOND
  if (state.exploration >= EXPLORATION_WARNING_STEPS) return EXPLORATION_WARNING_FIRST
  if (state.noProgress >= WARNING_STEPS || state.repeatStreak >= REPEAT_LIMIT) return WARNING_NO_PROGRESS
  return undefined
}

export const observe = (state: State, observation: Observation): Action => {
  const hashes = observation.tools.flatMap((tool) => (tool.resultHash === undefined ? [] : [tool.resultHash]))
  const newFacts = hashes.some((hash) => !state.seen.has(hash))
  hashes.forEach((hash) => state.seen.add(hash))
  // PMT [261231]: seen 只增不减会随长会话无限增长，按插入顺序淘汰最旧的哈希。
  if (state.seen.size > SEEN_LIMIT) {
    const oldest = state.seen.values().next().value
    if (oldest !== undefined) state.seen.delete(oldest)
  }
  const signature = observation.tools
    .map((tool) => `${tool.fingerprint}:${tool.resultHash ?? ""}`)
    .sort()
    .join("|")
  const repeated = signature.length > 0 && signature === state.lastSignature
  state.lastSignature = signature
  if (observation.changed || newFacts) {
    state.noProgress = 0
    state.repeatStreak = 0
    state.warned = false
  } else {
    state.noProgress++
    state.repeatStreak = repeated ? state.repeatStreak + 1 : 0
  }
  // PMT ISSUE [261228]: only a real file change resets the consecutive exploration count, so ongoing work can run indefinitely.
  if (observation.changed) {
    state.exploration = 0
    state.explorationWarned = false
    state.explorationSecondWarned = false
    // PMT ISSUE [261230]: a file change also clears the 24-step final warning.
    state.explorationFinalWarned = false
  } else {
    state.exploration++
  }
  // PMT ISSUE [261230]: 26 consecutive steps without file changes is the only hard stop; 24 steps only warns the model to reply.
  if (state.exploration >= EXPLORATION_TERMINATE_STEPS)
    return { type: "terminate", text: EXPLORATION_TERMINATED }
  // PMT ISSUE [261228]: only compacting while the step itself made no progress signals an unproductive loop.
  if (observation.compacted && state.noProgress > 0) return { type: "terminate", text: TERMINATED_COMPACTION }
  // PMT [261231]: 从最高阈值向低判断并补齐更低的已告警标记，避免低阈值未触发时吞掉更高阈值的告警。
  // PMT ISSUE [261230]: the 24-step threshold warns that the next tool call ends the turn, leaving two steps of grace.
  if (state.exploration >= EXPLORATION_FINAL_WARNING_STEPS && !state.explorationFinalWarned) {
    state.explorationFinalWarned = true
    state.explorationSecondWarned = true
    state.explorationWarned = true
    state.warned = true
    return { type: "warn", text: EXPLORATION_WARNING_FINAL }
  }
  // PMT ISSUE [261228]: the 16-step threshold is a plain warning, not terminate or FINAL WARNING.
  if (state.exploration >= EXPLORATION_SECOND_WARNING_STEPS && !state.explorationSecondWarned) {
    state.explorationSecondWarned = true
    state.explorationWarned = true
    state.warned = true
    return { type: "warn", text: EXPLORATION_WARNING_SECOND }
  }
  // PMT ISSUE [261228]: the 8-step exploration warning takes priority and marks no-progress as warned too so one step never emits two warnings.
  if (state.exploration >= EXPLORATION_WARNING_STEPS && !state.explorationWarned) {
    state.explorationWarned = true
    state.warned = true
    return { type: "warn", text: EXPLORATION_WARNING_FIRST }
  }
  if ((state.noProgress >= WARNING_STEPS || state.repeatStreak >= REPEAT_LIMIT) && !state.warned) {
    state.warned = true
    return { type: "warn", text: WARNING_NO_PROGRESS }
  }
  return { type: "none" }
}
