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
export const EXPLORATION_TERMINATE_STEPS = 24

// PMT ISSUE [261228]: strengthen warning wording so the model cannot read it as a soft suggestion.
export const WARNING_NO_PROGRESS =
  "WARNING: RECENT TOOL CALLS PRODUCED NO NEW INFORMATION OR CHANGES. STOP REPEATING EXPLORATION AND DO NOT CALL THE SAME TOOLS AGAIN. YOUR NEXT RESPONSE MUST EITHER EDIT FILES TO MAKE PROGRESS ON THE USER'S TASK OR REPLY TO THE USER WITH YOUR FINDINGS."
// PMT ISSUE [261228]: both 8 and 16 step exploration warnings use plain WARNING wording; only 24 steps terminates.
export const EXPLORATION_WARNING_FIRST =
  "WARNING: 8 CONSECUTIVE STEPS WITHOUT CHANGING ANY FILE. STOP EXPLORING NOW AND DO NOT CALL ANY MORE READ-ONLY OR SEARCH TOOLS. YOUR NEXT RESPONSE MUST EITHER EDIT FILES TO MAKE PROGRESS ON THE USER'S TASK OR REPLY TO THE USER WITH YOUR FINDINGS."
export const EXPLORATION_WARNING_SECOND =
  "WARNING: 16 CONSECUTIVE STEPS WITHOUT CHANGING ANY FILE. STOP EXPLORING NOW AND DO NOT CALL ANY MORE READ-ONLY OR SEARCH TOOLS. YOUR NEXT RESPONSE MUST EITHER EDIT FILES TO MAKE PROGRESS ON THE USER'S TASK OR REPLY TO THE USER WITH YOUR FINDINGS."
export const EXPLORATION_TERMINATED = "This turn was terminated after 24 consecutive steps without changing any file."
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
})

// PMT ISSUE [261228]: keep the active warning on every request tail so the model cannot ignore a one-shot notice.
export const reminder = (state: State): string | undefined => {
  if (state.exploration >= EXPLORATION_SECOND_WARNING_STEPS) return EXPLORATION_WARNING_SECOND
  if (state.exploration >= EXPLORATION_WARNING_STEPS) return EXPLORATION_WARNING_FIRST
  if (state.noProgress >= WARNING_STEPS || state.repeatStreak >= REPEAT_LIMIT) return WARNING_NO_PROGRESS
  return undefined
}

export const observe = (state: State, observation: Observation): Action => {
  const hashes = observation.tools.flatMap((tool) => (tool.resultHash === undefined ? [] : [tool.resultHash]))
  const newFacts = hashes.some((hash) => !state.seen.has(hash))
  hashes.forEach((hash) => state.seen.add(hash))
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
  } else {
    state.exploration++
  }
  // PMT ISSUE [261228]: 24 consecutive steps without file changes is the only hard stop; 16 steps only warns.
  if (state.exploration >= EXPLORATION_TERMINATE_STEPS)
    return { type: "terminate", text: EXPLORATION_TERMINATED }
  // PMT ISSUE [261228]: only compacting while the step itself made no progress signals an unproductive loop.
  if (observation.compacted && state.noProgress > 0) return { type: "terminate", text: TERMINATED_COMPACTION }
  // PMT ISSUE [261228]: the 8-step exploration warning takes priority and marks no-progress as warned too so one step never emits two warnings.
  if (state.exploration >= EXPLORATION_WARNING_STEPS && !state.explorationWarned) {
    state.explorationWarned = true
    state.warned = true
    return { type: "warn", text: EXPLORATION_WARNING_FIRST }
  }
  if ((state.noProgress >= WARNING_STEPS || state.repeatStreak >= REPEAT_LIMIT) && !state.warned) {
    state.warned = true
    if (state.exploration >= EXPLORATION_WARNING_STEPS) state.explorationWarned = true
    return { type: "warn", text: WARNING_NO_PROGRESS }
  }
  // PMT ISSUE [261228]: the 16-step threshold is a plain warning, not terminate or FINAL WARNING.
  if (state.exploration >= EXPLORATION_SECOND_WARNING_STEPS && !state.explorationSecondWarned) {
    state.explorationSecondWarned = true
    state.warned = true
    return { type: "warn", text: EXPLORATION_WARNING_SECOND }
  }
  return { type: "none" }
}
