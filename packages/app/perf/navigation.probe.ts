// oxlint-disable anti-slop/require-readable-spacing, anti-slop/require-safety-comment-for-type-assertion, anti-slop/no-object-parameters
// Diagnostic probe: raw CDP and DOM plumbing for one-off measurements, not product code.
// Measures the same interaction as navigation.bench.ts's "new session from a session", but reports CDP Performance
// counters and longtasks instead of strobe's trace-derived metrics, because strobe refuses to run page cases on
// this machine (SoftwareGpu). See `packages/app/AGENTS.md` (Performance probes).
import { chromium, type Page } from "@playwright/test"
import { pageMessagesFrom, sessionHref } from "../e2e/utils/app"
import { fixture, installTimelineSettings } from "../e2e/utils/session-fixture"
import { mockVulkaraServer } from "../e2e/utils/mock-server"
import { installProjects } from "./fixtures/home"
import { installTabs } from "./fixtures/tabs"

const args = Bun.argv.slice(2)
const flag = (name: string, fallback: string) => {
  const at = args.indexOf(`--${name}`)
  return at === -1 ? fallback : args[at + 1]
}

const port = Number(flag("port", "63999"))
const label = flag("label", "unknown")
const runs = Number(flag("runs", "3"))
const which = flag("session", "source")
const rail = Number(flag("rail", "0"))
const origin = `http://127.0.0.1:${port}`
// The production build falls back to the app's default server unless built with VITE_VULKARA_SERVER_*.
const server = `http://127.0.0.1:4096`
const sessionID = which === "target" ? fixture.targetID : fixture.sourceID
const readyID = (which === "target" ? fixture.expected.targetMessageIDs : fixture.expected.sourceMessageIDs).at(-1)
const href = () => origin + sessionHref(sessionID, server)
const ready = `[data-message-id="${readyID}"]`
const newSession = '[data-component="new-session"] [data-component="composer-editor"][contenteditable="true"]'
const railButton = '[data-slot="replica-new-session"]'

type Sample = {
  run: number
  task: number
  script: number
  layout: number
  style: number
  layoutCount: number
  styleCount: number
  longtasks: { dur: number; start: number }[]
  slow: Record<string, number>
}

export async function prepare(page: Page) {
  const extra = Array.from({ length: rail }, (_, index) => ({
    ...fixture.sessions[0],
    id: `ses_perf_rail_${index}`,
    slug: `rail-${index}`,
    title: `Rail conversation ${index}`,
    time: { created: 1700000000000 + index * 1000, updated: 1700000000000 + index * 1000 },
  }))
  await mockVulkaraServer(page, {
    server,
    sessions: [...fixture.sessions, ...extra],
    provider: fixture.provider,
    directory: fixture.directory,
    project: fixture.project,
    pageMessages: pageMessagesFrom(fixture.messages),
  })
  await installTimelineSettings(page)
  await installProjects(page, [fixture.directory])
  await installTabs(page, { server, directory: fixture.directory, sessions: [sessionID] })
  await page.addInitScript(() => {
    const record = (globalThis as any).__longtasks as { dur: number; start: number }[]
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) record.push({ dur: entry.duration, start: entry.startTime })
    }).observe({ type: "longtask", buffered: true })
  })
  await page.addInitScript(() => {
    ;(globalThis as any).__longtasks = []
    const stats = { scrollTop: 0, scrollTopMs: 0, scrollHeight: 0, scrollHeightMs: 0, clientHeight: 0, clientHeightMs: 0, rect: 0, rectMs: 0 }
    ;(globalThis as any).__layout = stats
    const wrapGetter = (proto: object, name: string, key: keyof typeof stats) => {
      const desc = Object.getOwnPropertyDescriptor(proto, name)
      if (!desc?.get) return
      const ms = `${key}Ms` as keyof typeof stats
      Object.defineProperty(proto, name, {
        configurable: true,
        get() {
          const started = performance.now()
          const value = desc.get!.call(this)
          stats[key] += 1
          const elapsed = performance.now() - started
          stats[ms] += elapsed
          if (elapsed > 1) {
            const slow = ((globalThis as any).__slow ??= {} as Record<string, number>)
            const frames = String(new Error().stack ?? "").split("\n").filter((line) => line.includes(".js"))
            const frame = frames[1] ?? frames[0] ?? "?"
            slow[`${name} ${frame.trim().slice(0, 90)}`] = (slow[`${name} ${frame.trim().slice(0, 90)}`] ?? 0) + elapsed
          }
          return value
        },
        set: desc.set,
      })
    }
    wrapGetter(Element.prototype, "scrollTop", "scrollTop")
    wrapGetter(Element.prototype, "scrollHeight", "scrollHeight")
    wrapGetter(Element.prototype, "clientHeight", "clientHeight")
    const rect = Element.prototype.getBoundingClientRect
    Element.prototype.getBoundingClientRect = function () {
      const started = performance.now()
      const value = rect.call(this)
      stats.rect += 1
      stats.rectMs += performance.now() - started
      return value
    }
  })
}

export async function measure(page: Page, run: number, target: string) {
  await page.goto(href(), { waitUntil: "domcontentloaded", timeout: 60_000 })
  await page.waitForSelector(ready, { timeout: 60_000 })
  await page.waitForTimeout(1200)
  const nodes = await page.evaluate(() => document.querySelectorAll("*").length)
  console.log(`${label} run ${run} DOM nodes before click: ${nodes}`)

  const cdp = await page.context().newCDPSession(page)
  await cdp.send("Performance.enable")
  const before = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]))
  await page.evaluate(() => {
    ;(globalThis as any).__longtasks = []
    ;(globalThis as any).__slow = {}
    const stats = (globalThis as any).__layout
    for (const key of Object.keys(stats)) stats[key] = 0
  })

  const started = Date.now()
  await page.click(target, { timeout: 30_000 })
  await page.waitForSelector(newSession, { timeout: 30_000 })
  await page.waitForTimeout(1200)
  const wall = Date.now() - started

  const after = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]))
  const longtasks = await page.evaluate(() => (globalThis as any).__longtasks)
  const layoutReads = await page.evaluate(() => (globalThis as any).__layout)
  const slow = await page.evaluate(() => (globalThis as any).__slow ?? {})
  const delta = (name: string) => +((after[name] ?? 0) - (before[name] ?? 0)).toFixed(4)

  await cdp.detach()

  return {
    run,
    wall,
    task: delta("TaskDuration") * 1000,
    script: delta("ScriptDuration") * 1000,
    layout: delta("LayoutDuration") * 1000,
    style: delta("RecalcStyleDuration") * 1000,
    layoutCount: delta("LayoutCount"),
    styleCount: delta("RecalcStyleCount"),
    longtasks: longtasks.sort((a: any, b: any) => b.dur - a.dur).slice(0, 3),
    layoutReads: Object.fromEntries(Object.entries(layoutReads).map(([k, v]) => [k, +Number(v).toFixed(2)])),
    slow: Object.fromEntries(
      Object.entries(slow as Record<string, number>)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([k, v]) => [k, Math.round(v)]),
    ),
  }
}

const browser = await chromium.launch({ channel: "chrome", headless: false })
const samples: Sample[] = []

for (let run = 1; run <= runs; run++) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  await prepare(page)
  const hasRail = await page
    .goto(href(), { waitUntil: "domcontentloaded" })
    .then(() => page.waitForSelector(railButton, { timeout: 8_000 }).then(() => true))
    .catch(() => false)
  const target = hasRail ? railButton : 'button[aria-label="New session"]'
  const sample = await measure(page, run, target)
  samples.push(sample as Sample)
  console.log(
    `${label} run ${run} (${target}) slow=${JSON.stringify(sample.slow)} reads=${JSON.stringify(sample.layoutReads)} wall=${sample.wall}ms task=${sample.task} script=${sample.script} layout=${sample.layout} style=${sample.style} layouts=${sample.layoutCount} styles=${sample.styleCount} longtasks=${JSON.stringify(sample.longtasks)}`,
  )
  await context.close()
}

const med = (pick: (s: Sample) => number) => {
  const values = samples.map(pick).sort((a, b) => a - b)
  return +values[Math.floor(values.length / 2)].toFixed(2)
}

console.log(
  `${label} MEDIAN task=${med((s) => s.task)} script=${med((s) => s.script)} layout=${med((s) => s.layout)} style=${med((s) => s.style)} longtask=${med((s) => Math.max(0, ...s.longtasks.map((t) => t.dur)))}`,
)

await browser.close()
