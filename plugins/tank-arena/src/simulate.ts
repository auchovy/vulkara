/**
 * 服务端模拟：把 GUI 里同一份引擎单独跑起来，给角色会话一个真实的试车场。
 *
 * 引擎是 `arena/tank-arena.html` 里的那一段脚本；它在没有 document 时跳过渲染层，
 * 物理、决策、赛程照常推进。每次模拟都新建一份引擎实例，互不影响。
 */
import arena from "../arena/tank-arena.html" with { type: "text" }

const HTML = arena as unknown as string
const ENGINE = extractEngine(HTML)

/** 整届打满的上限：8 人四场的规则时长加起来不到 190 秒，留足余量。 */
const FULL_LIMIT = 300

const DEMO_COLORS = ["#2f4e9b", "#bf6a1e", "#3f7a3a", "#64459a", "#a83c6e", "#1f7378", "#6b5a2a"]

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
  startTournament(): boolean
  advance(seconds: number): { readonly phase: string; readonly done: boolean; readonly time: number }
  setSeed(seed: number): void
  getBracket(): readonly EngineMatch[]
  getStandings(): readonly EngineStanding[]
  getMatch(): { readonly label: string }
  getBotLog(): ReadonlyArray<ReadonlyArray<{ readonly stage: string; readonly error: string }>>
}

export interface SimulateOptions {
  readonly source: string
  /** 对手数量，1..7；角色占 0 号位。默认 7，也就是满编 8 人。 */
  readonly opponents?: number
  /** 只跑这么多秒（引擎时间）。不传就跑完整届。 */
  readonly seconds?: number
  readonly seed?: number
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

/**
 * 跑一场淘汰赛：角色在 0 号位，其余名额由内置演示脚本填满。
 * 脚本一旦抛出异常就立刻返回，别让模型等一整届；传 seconds 时到点返回当前进度。
 */
export function simulate(input: SimulateOptions): Simulation {
  const opponents = clamp(input.opponents, 7, 1, 7)
  const engine = createEngine()
  const roster = [
    { name: "You", color: "#b5342c", source: input.source },
    ...Array.from({ length: opponents }, (_, index) => ({
      name: `Demo ${index + 1}`,
      color: DEMO_COLORS[index] ?? "#6b5a2a",
      source: null,
    })),
  ]

  const applied = engine.applyRoster(roster)
  const problem = applied.problems.find((entry) => entry.id === 0)
  if (problem) return { ok: false, kind: "syntax", detail: problem.error }

  // applyRoster 会把没有 source 的槽位标成无效，这里换成内置演示脚本。
  for (let slot = 1; slot <= opponents; slot++) engine.registerBot(slot, engine.demoBot)
  if (input.seed !== undefined) engine.setSeed(input.seed)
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

/** 给模型看的紧凑结果，字段和提示词里的规则一致。 */
export function describeSimulation(result: Simulation): string {
  if (!result.ok) {
    const title = {
      syntax: "脚本没有通过编译",
      runtime: "脚本在比赛里报错，整场模拟已中止",
      timeout: "整届没有在时限内打完",
      unknown: "模拟没有跑起来",
    }[result.kind]
    return `${title}：${result.detail}`
  }

  const head = result.complete
    ? `模拟完成：第 ${result.place} 名 / ${result.players} 人，冠军 ${result.champion}，赛程时间 ${result.seconds}s。`
    : `限时 ${result.seconds}s 到点，比赛还没打完，当前是「${result.stage}」。`

  const matches = result.matches.map((match) => {
    const stat = match.stats
    return `- ${match.label}：${match.seconds}s，${match.survived ? "存活" : "出局"}，命中 ${stat.hits}，被命中 ${stat.taken}，自伤 ${stat.self}，撞车 ${stat.bumps}`
  })

  const totals = result.totals
  return [
    head,
    ...matches,
    `总计：命中 ${totals.hits}，被命中 ${totals.taken}，自伤 ${totals.self}，撞车 ${totals.bumps}，开火 ${totals.shots}，脚本错误 ${totals.errors}。`,
  ].join("\n")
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
