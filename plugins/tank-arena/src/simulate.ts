/**
 * 服务端模拟：把 GUI 里同一份引擎单独跑起来，给角色会话一个可以评测的试车场。
 *
 * 引擎是 `arena/tank-arena.html` 里的那一段脚本；它在没有 document 时跳过渲染层，
 * 物理、决策、赛程照常推进。每场模拟都新建一份引擎实例，互不影响。
 */
import arena from "../arena/tank-arena.html" with { type: "text" }

const HTML = arena as unknown as string
const ENGINE = extractEngine(HTML)

/** 单场整届的上限：满编四场规则时长加起来不到 190 秒，留足余量。 */
const FULL_LIMIT = 300

const DEMO_COLORS = ["#2f4e9b", "#bf6a1e", "#3f7a3a", "#64459a", "#a83c6e", "#1f7378", "#6b5a2a"]

/** 评测场景只决定对手数量；对手都是内置演示脚本，所有模型面对同一批对手。 */
export const SCENARIOS = {
  duel: { label: "决斗", opponents: 1 },
  squad: { label: "小组", opponents: 3 },
  full: { label: "整届", opponents: 7 },
} as const
export type Scenario = keyof typeof SCENARIOS

/** 固定的评测种子，按顺序取前 n 个。每个模型都在同一组种子上打，结果才可比。 */
const EVALUATION_SEEDS = [1001, 2002, 3003, 4004, 5005, 6006, 7007, 8008]

interface EngineStat {
  readonly id: number
  readonly hits: number
  readonly taken: number
  readonly self: number
  readonly bumps: number
  readonly shots: number
  readonly errors: number
  readonly seconds: number
}

interface EngineMatch {
  readonly label: string
  readonly seconds: number
  readonly reason: string
  readonly survivors: readonly number[]
  readonly stats: readonly EngineStat[]
}

interface EngineStanding extends EngineStat {
  readonly name: string
  readonly place: number
  readonly matches: number
}

interface Engine {
  readonly stages: readonly { readonly label: string }[]
  readonly demoBot: unknown
  applyRoster(
    list: readonly { readonly name: string; readonly color: string; readonly source: string | null }[],
  ): { readonly problems: readonly { readonly id: number; readonly name: string; readonly error: string }[] }
  registerBot(slot: number, fn: unknown): boolean
  setSeed(seed: number): void
  startTournament(): boolean
  advance(seconds: number): { readonly phase: string; readonly done: boolean; readonly time: number }
  getBracket(): readonly EngineMatch[]
  getStandings(): readonly EngineStanding[]
  getMatch(): { readonly label: string }
  getBotLog(): ReadonlyArray<ReadonlyArray<{ readonly stage: string; readonly error: string }>>
}

export type Simulation =
  | {
      readonly ok: true
      readonly complete: boolean
      readonly seconds: number
      readonly players: number
      readonly place: number | null
      readonly champion: string | null
      /** 到点或打完时停在哪一场。 */
      readonly stage: string
      readonly totals: EngineStanding
      readonly matches: readonly {
        readonly label: string
        readonly seconds: number
        readonly reason: string
        readonly survived: boolean
        readonly stats: EngineStat
      }[]
    }
  | {
      readonly ok: false
      readonly kind: "syntax" | "runtime" | "timeout" | "unknown"
      readonly detail: string
    }

type OkSimulation = Extract<Simulation, { readonly ok: true }>

export interface Evaluation {
  readonly scenario: Scenario
  readonly runs: readonly { readonly seed: number; readonly result: Simulation }[]
}

/**
 * 跑一场淘汰赛：角色在 0 号位，其余名额由内置演示脚本填满。
 * 脚本一旦抛出异常就立刻返回，别让模型等一整届；传 seconds 时到点返回当前进度。
 */
export function simulate(input: { readonly source: string; readonly opponents: number; readonly seed: number; readonly seconds?: number }): Simulation {
  const engine = createEngine()
  const roster = [
    { name: "You", color: "#b5342c", source: input.source },
    ...Array.from({ length: input.opponents }, (_, index) => ({
      name: `Demo ${index + 1}`,
      color: DEMO_COLORS[index] ?? "#6b5a2a",
      source: null,
    })),
  ]

  const applied = engine.applyRoster(roster)
  const problem = applied.problems.find((entry) => entry.id === 0)
  if (problem) return { ok: false, kind: "syntax", detail: problem.error }

  // applyRoster 会把没有 source 的槽位标成无效，这里换成内置演示脚本。
  for (let slot = 1; slot <= input.opponents; slot++) engine.registerBot(slot, engine.demoBot)
  engine.setSeed(input.seed)
  if (!engine.startTournament()) return { ok: false, kind: "unknown", detail: "tournament did not start" }

  const timed = input.seconds !== undefined
  const limit = clamp(input.seconds, FULL_LIMIT, 1, FULL_LIMIT)
  let elapsed = 0
  let done = false
  while (elapsed < limit) {
    const state = engine.advance(1)
    elapsed += 1
    const failure = engine.getBotLog()[0]?.[0]
    if (failure) return { ok: false, kind: "runtime", detail: `${failure.stage}：${failure.error}` }
    if (state.done) {
      done = true
      break
    }
  }

  const bracket = engine.getBracket()
  const complete = done || bracket.length >= engine.stages.length
  if (!complete && !timed) {
    return { ok: false, kind: "timeout", detail: `simulation stopped after ${elapsed}s` }
  }

  const standings = engine.getStandings()
  const totals = standings.find((entry) => entry.id === 0) ?? emptyStanding()
  return {
    ok: true,
    complete,
    seconds: elapsed,
    players: roster.length,
    place: complete ? totals.place : null,
    champion: complete ? (standings[0]?.name ?? "") : null,
    stage: engine.getMatch().label,
    totals,
    matches: bracket.map((match) => ({
      label: match.label,
      seconds: match.seconds,
      reason: match.reason,
      survived: match.survivors.includes(0),
      stats: match.stats.find((entry) => entry.id === 0) ?? emptyStat(),
    })),
  }
}

/**
 * 在固定种子组上按场景各跑一遍。一个种子的语法错误说明脚本根本不能跑，直接停止，别把同样的错误跑满所有种子。
 */
export function evaluate(input: {
  readonly source: string
  readonly scenarios: readonly Scenario[]
  readonly seeds?: number
  readonly seconds?: number
}): readonly Evaluation[] {
  const seeds = EVALUATION_SEEDS.slice(0, clamp(input.seeds, 4, 1, EVALUATION_SEEDS.length))
  return input.scenarios.map((scenario) => {
    const runs: { seed: number; result: Simulation }[] = []
    for (const seed of seeds) {
      const result = simulate({ source: input.source, opponents: SCENARIOS[scenario].opponents, seed, seconds: input.seconds })
      runs.push({ seed, result })
      if (!result.ok && result.kind === "syntax") break
    }
    return { scenario, runs }
  })
}

/** 给模型看的评测报告：每个场景一段汇总，再附每个种子的结果。字段和提示词里的规则一致。 */
export function describeEvaluation(evaluations: readonly Evaluation[]): string {
  return evaluations.map(describeScenario).join("\n\n")
}

function describeScenario(evaluation: Evaluation) {
  const { label, opponents } = SCENARIOS[evaluation.scenario]
  const results = evaluation.runs.map((run) => run.result)
  const done = results.filter(isOk)
  const failed = results.filter((result) => !result.ok)
  const complete = done.filter((result) => result.complete)
  const matches = done.flatMap((result) => result.matches)
  const totals = done.map((result) => result.totals)
  const sum = (pick: (stat: EngineStanding) => number) => totals.reduce((acc, stat) => acc + pick(stat), 0)
  const shots = sum((stat) => stat.shots)
  const hits = sum((stat) => stat.hits)
  const self = sum((stat) => stat.self)
  const taken = sum((stat) => stat.taken)
  const bumps = sum((stat) => stat.bumps)
  const errors = sum((stat) => stat.errors)
  const played = matches.length
  const survived = matches.filter((match) => match.survived).length
  const wins = complete.filter((result) => result.place === 1).length
  const places = complete.flatMap((result) => (result.place === null ? [] : [result.place]))

  const summary = [
    `夺冠 ${wins}/${evaluation.runs.length}`,
    `平均名次 ${mean(places)}`,
    `晋级 ${survived}/${played} 场`,
    `命中率 ${percent(hits, shots)}（${hits}/${shots} 发）`,
    `自伤率 ${percent(self, shots)}`,
    `每场被命中 ${perMatch(taken, played)}`,
    `每场撞车 ${perMatch(bumps, played)}`,
    `脚本错误 ${errors}`,
  ]
  const lines = [
    `【${label}】${opponents} 名对手，${evaluation.runs.length} 个种子：${summary.join("，")}。`,
    ...evaluation.runs.map((run) => `- 种子 ${run.seed}：${describeRun(run.result)}`),
  ]
  if (failed.length > 0) lines.push(`失败 ${failed.length} 次。`)
  return lines.join("\n")
}

function describeRun(result: Simulation) {
  if (!result.ok) return describeFailure(result)
  const survived = result.matches.filter((match) => match.survived).length
  if (!result.complete) return `限时 ${result.seconds}s 到点，停在「${result.stage}」，晋级 ${survived}/${result.matches.length} 场`
  return `第 ${result.place} 名，晋级 ${survived}/${result.matches.length} 场，${result.seconds}s`
}

function describeFailure(result: Extract<Simulation, { readonly ok: false }>) {
  const title = {
    syntax: "脚本没有通过编译",
    runtime: "脚本在比赛里报错，整场模拟已中止",
    timeout: "整届没有在时限内打完",
    unknown: "模拟没有跑起来",
  }[result.kind]
  return `${title}：${result.detail}`
}

function isOk(result: Simulation): result is OkSimulation {
  return result.ok
}

function percent(part: number, whole: number) {
  return whole === 0 ? "—" : `${Math.round((part / whole) * 100)}%`
}

function perMatch(count: number, matches: number) {
  return matches === 0 ? "—" : (count / matches).toFixed(2)
}

function mean(values: readonly number[]) {
  if (values.length === 0) return "—"
  return (values.reduce((acc, value) => acc + value, 0) / values.length).toFixed(2)
}

/** 每次新建一份引擎：HTML 里的脚本只在没有 document 时才走无头分支。 */
function createEngine(): Engine {
  const window: { parent: unknown; addEventListener(): void; removeEventListener(): void; TankArena?: unknown } = {
    parent: null,
    addEventListener() {},
    removeEventListener() {},
  }
  window.parent = window
  new Function("window", "document", "requestAnimationFrame", ENGINE)(window, undefined, () => undefined)
  return window.TankArena as Engine
}

/** 从单文件 HTML 里取出唯一那段引擎脚本。 */
function extractEngine(html: string) {
  const engine = html.match(/<script>([\s\S]*)<\/script>/)?.[1]
  if (engine === undefined) throw new Error("tank-arena.html is missing its engine script")
  return engine
}

function clamp(value: number | undefined, fallback: number, min: number, max: number) {
  if (value === undefined || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(value)))
}

function emptyStat(): EngineStat {
  return { id: 0, hits: 0, taken: 0, self: 0, bumps: 0, shots: 0, errors: 0, seconds: 0 }
}

function emptyStanding(): EngineStanding {
  return { ...emptyStat(), name: "You", place: 0, matches: 0 }
}
