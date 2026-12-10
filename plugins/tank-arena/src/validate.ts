/**
 * 脚本验收：模型写出来的东西先在这里过一遍，坏的直接拒掉，不创建角色。
 *
 * 三道关卡，从便宜到贵：
 * 1. 结构检查：必须有 api.sense( 和 api.decide(。
 * 2. 语法检查：和游戏一样用 new Function 编译函数体。
 * 3. 空跑 30 帧：放进 Worker 里用桩 view / sense 跑一遍，抛错和死循环都算失败。
 *
 * 空跑放在 Worker 是因为死循环会卡死主线程：`terminate()` 能把它杀掉（Bun 的 worker_threads 已验证）。
 * 桩数据照着游戏里 buildView / sense 的返回结构抄，少一个字段就可能误伤正常脚本。
 */
import { Worker } from "node:worker_threads"
import type { Failure } from "./rpc.js"

export type Verdict =
  | { readonly ok: true; readonly source: string }
  | { readonly ok: false; readonly kind: Failure["kind"]; readonly detail: string }

const TIMEOUT_MS = 2_000
const FRAMES = 30

export async function check(text: string): Promise<Verdict> {
  const source = extract(text)
  if (!source) return { ok: false, kind: "empty", detail: "" }
  if (source.length > 40_000) return { ok: false, kind: "format", detail: "script is longer than 40000 characters" }
  if (!/api\s*\.\s*sense\s*\(/.test(source)) {
    return { ok: false, kind: "structure", detail: "missing api.sense()" }
  }
  if (!/api\s*\.\s*decide\s*\(/.test(source)) {
    return { ok: false, kind: "structure", detail: "missing api.decide()" }
  }
  const unknown = findUnknownAPI(source)
  if (unknown) return { ok: false, kind: "structure", detail: unknown }
  try {
    compile(source)
  } catch (cause) {
    return { ok: false, kind: "syntax", detail: describe(cause) }
  }
  const result = await run(source)
  return result.ok ? { ok: true, source } : result
}

/** 模型经常包一层代码块或 <script>，这里剥掉；剥完是空文本就当作没写。 */
function extract(text: string): string {
  let out = text.replace(/^\uFEFF/, "").trim()
  const fenced = out.match(/```[a-zA-Z0-9+#-]*\s*\n?([\s\S]*?)```/)
  if (fenced?.[1]) out = fenced[1].trim()
  const scripted = out.match(/<script[^>]*>([\s\S]*?)<\/script>/i)
  if (scripted?.[1]) out = scripted[1].trim()
  return out
}

/** 脚本能用的全部 api 方法；不在这张表里的调用直接拒绝，给出可执行的修正方向。 */
const API_METHODS = new Set([
  "sense",
  "decide",
  "path",
  "canReach",
  "moveTo",
  "approach",
  "retreat",
  "seekZone",
  "strafe",
  "dodge",
  "wander",
  "aimTarget",
  "shoot",
  "aim",
  "aimAt",
  "fire",
  "stop",
  "trace",
])

function findUnknownAPI(source: string): string | undefined {
  for (const match of source.matchAll(/\bapi\s*\.\s*([A-Za-z_$][\w$]*)/g)) {
    const name = match[1] ?? ""
    if (API_METHODS.has(name)) continue
    if (name === "drive" || name === "steer") {
      return `api.${name} does not exist. To drive somewhere, call api.moveTo(x, y); the engine paths around walls for you.`
    }
    return `api.${name} is not part of the arena API. See the API list in the prompt.`
  }
  return undefined
}

/** 与游戏里的 compileBot 完全一致。 */
function compile(source: string) {
  return new Function("view", "api", "memory", '"use strict";\n' + source)
}

async function run(source: string): Promise<{ ok: true } | { ok: false; kind: Failure["kind"]; detail: string }> {
  let worker: Worker
  try {
    worker = new Worker(WORKER, { eval: true })
  } catch (cause) {
    return { ok: false, kind: "unknown", detail: describe(cause) }
  }
  return new Promise((resolve) => {
    let settled = false
    const finish = (result: { ok: true } | { ok: false; kind: Failure["kind"]; detail: string }) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      void worker.terminate().catch(() => undefined)
      resolve(result)
    }
    const timer = setTimeout(
      () => finish({ ok: false, kind: "timeout", detail: `30 frames took more than ${TIMEOUT_MS / 1000} seconds` }),
      TIMEOUT_MS,
    )
    worker.on("message", (message: { ok: boolean; error?: string }) => {
      if (message.ok) return finish({ ok: true })
      finish({ ok: false, kind: "runtime", detail: message.error ?? "未知运行错误" })
    })
    worker.on("error", (cause) => finish({ ok: false, kind: "runtime", detail: describe(cause) }))
    worker.on("exit", (code) => {
      if (!settled) finish({ ok: false, kind: "runtime", detail: `the check worker exited (${code})` })
    })
    worker.postMessage(source)
  })
}

function describe(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause)
}

/** 桩环境：view / sense 的形状与引擎一致，动作全部空跑。 */
const WORKER = `
const { parentPort } = require("node:worker_threads")

const WALLS = [
  { x: 200, y: 120, w: 60, h: 20 },
  { x: 560, y: 420, w: 24, h: 120 },
  { x: 380, y: 200, w: 120, h: 24 },
]

const ME = { id: 0, name: "You", x: 440, y: 330, vx: 0, vy: 0, aim: 0, body: 0, score: 10, ammo: 5, reload: 0, alive: true }
const FOE = { id: 1, name: "Foe", x: 620, y: 300, vx: -40, vy: 0, aim: Math.PI, body: 0, score: 10, ammo: 5, reload: 0, alive: true }

const TARGET = {
  id: 1, name: "Foe", x: 620, y: 300, vx: -40, vy: 0, dist: 182, score: 10,
  los: true, lead: { x: 619, y: 300 }, angle: -0.165, kind: "direct", bounces: 0, hit: 0.8,
}

const SENSED = {
  time: 5.5,
  step: 1 / 30,
  me: ME,
  foe: TARGET,
  targets: [TARGET],
  best: TARGET,
  threat: {
    level: 0.35,
    count: 1,
    nearest: {
      id: 9, owner: 1, self: false, x: 520, y: 330, vx: -400, vy: 0,
      tti: 0.4, miss: 1.5, speed: 400, dodge: { x: 0, y: 1 },
    },
  },
  zone: { x: 440, y: 330, r: 330, dps: 2, dist: 120, margin: 210, outside: false, deathIn: 5, toward: { x: -0.7, y: -0.7 } },
  fire: { ready: true, ammo: 5, reload: 0, cooldown: 0, charging: false, wallRisk: false, homeRisk: false },
  cover: { nx: 1, ny: 0, slide: { x: 0, y: 1 }, dist: 52 },
  walls: WALLS,
  width: 1000,
  height: 720,
  tanks: [ME, FOE],
  bullets: [],
}

const VIEW = {
  time: 5.5,
  step: 1 / 30,
  width: 1000,
  height: 720,
  walls: WALLS,
  config: {
    tankRadius: 14, tankSpeed: 112, bodyTurn: 9, selfHitPenalty: 5, zoneKill: 5, zoneFinal: 0.2,
    zoneDps: 2, resultPause: 3.5, magazine: 5, reloadTime: 2, fireCooldown: 0.16, bulletSpeed: 210,
    bulletRadius: 3, bulletBounces: 5, bulletLife: 2.5,
  },
  zone: { x: 440, y: 330, r: 330 },
  seed: 20261210,
  random: function () { return 0.5 },
  me: ME,
  foe: FOE,
  tanks: [ME, FOE],
  bullets: [],
}

function clone(value) { return JSON.parse(JSON.stringify(value)) }
function noop() { return false }

function decide(rules) {
  if (!Array.isArray(rules)) return null
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i]
    if (!rule) continue
    const ok = typeof rule.when === "function" ? rule.when() : rule.when
    if (!ok) continue
    if (typeof rule.do === "function") rule.do()
    return rule.id === undefined ? i : rule.id
  }
  return null
}

const api = {
  sense: function () { return clone(SENSED) },
  decide: decide,
  aim: noop,
  aimAt: noop,
  fire: noop,
  stop: noop,
  path: function () { return [] },
  canReach: function () { return true },
  dodge: noop,
  strafe: noop,
  moveTo: noop,
  approach: noop,
  retreat: noop,
  seekZone: noop,
  wander: noop,
  aimTarget: function () { return 0 },
  shoot: noop,
  trace: function () { return { points: [], hitTank: null, bounces: 0, length: 0 } },
}

parentPort.on("message", function (source) {
  let fn
  try {
    fn = new Function("view", "api", "memory", '"use strict";\\n' + source)
  } catch (err) {
    parentPort.postMessage({ ok: false, error: String(err && err.message ? err.message : err) })
    return
  }
  const memory = {}
  try {
    for (let i = 0; i < ${FRAMES}; i++) fn(VIEW, api, memory)
  } catch (err) {
    parentPort.postMessage({ ok: false, error: String(err && err.message ? err.message : err) })
    return
  }
  parentPort.postMessage({ ok: true })
})
`
