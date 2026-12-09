// oxlint-disable anti-slop/no-chained-type-assertions, anti-slop/no-object-parameters, anti-slop/require-readable-spacing, anti-slop/require-safety-comment-for-type-assertion
// Diagnostic probe: raw CDP and DOM plumbing for one-off measurements, not product code.
// Drags one sidebar row down the list and reports frame gaps, long tasks, layout/style counters and rect reads, so a
// change in the drag hot path can be judged on numbers instead of feel. See `packages/app/AGENTS.md` (Performance
// probes) and `packages/app/perf/PROBES.md`.
import { chromium, type Page } from "@playwright/test"
import { sessionHref } from "../e2e/utils/app"
import { mockVulkaraServer } from "../e2e/utils/mock-server"
import { fixture } from "../e2e/utils/session-fixture"
import { installProjects } from "./fixtures/home"
import { installTabs } from "./fixtures/tabs"

const args = Bun.argv.slice(2)
const flag = (name: string, fallback: string) => {
  const at = args.indexOf(`--${name}`)

  return at === -1 ? fallback : args[at + 1]
}

const port = Number(flag("port", "63520"))
const label = flag("label", "unknown")
const runs = Number(flag("runs", "3"))
const projects = Number(flag("projects", "1"))
const perProject = Number(flag("per-project", "60"))
const moves = Number(flag("moves", "40"))
const distance = Number(flag("distance", "240"))
const stepDelay = Number(flag("step-delay", "8"))
// `hover` moves the pointer over the same rows without pressing, to tell a drag cost from a pointer cost.
const mode = flag("mode", "drag")
// `--no-anim` makes `Element.animate` a no-op, so a cost that disappears was the sortable transition running, not the
// measurement around it.
const noAnim = flag("no-anim", "0") === "1"
// `--trace 1` records a devtools.timeline trace of the drag and prints what the style and layout work consisted of.
const trace = flag("trace", "0") === "1"
// `session` keeps the transcript pane empty; Home renders its own session list, which would answer for the sidebar.
const route = flag("route", "session")
const origin = `http://127.0.0.1:${port}`
const server = origin

type ProjectSeed = { id: string; directory: string; worktree: string; name: string }

function seedProjects(count: number): ProjectSeed[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `prj_drag_${index}`,
    directory: `/Users/dev/repos/drag-${index}`,
    worktree: `/Users/dev/repos/drag-${index}`,
    name: `drag-${index}`,
  }))
}

// The mock lists sessions in array order and reverses for `desc`, so the fixture stays ascending by created time.
function seedSessions(seeds: ProjectSeed[], perProject: number) {
  const base = 1_700_000_000_000

  return seeds.flatMap((project, projectIndex) =>
    Array.from({ length: perProject }, (_, index) => {
      const created = base + (index * seeds.length + projectIndex) * 60_000

      return {
        id: `ses_drag_${projectIndex}_${String(index).padStart(3, "0")}`,
        slug: `drag-${projectIndex}-${index}`,
        title: `Drag ${projectIndex}-${String(index).padStart(3, "0")}`,
        agent: "build",
        model: { id: "claude-sonnet-4-6", providerID: "anthropic", variant: "default" },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        outcome: "succeeded" as const,
        time: { created, updated: created + 1_000, idle: created + 1_000, viewed: created + 1_000 },
        location: { directory: project.directory },
      }
    }),
  )
}

type DragStats = {
  frames: number[]
  rects: Record<"row" | "list" | "other", number>
  longtasks: { at: number; dur: number }[]
  mutations: Record<string, number>
  mutationTargets: Record<string, number>
  styleSamples: string[]
  computed: number
  computedMs: number
  animations: number
  rows: number
}

async function prepare(page: Page, seeds: ProjectSeed[], perProject: number) {
  const sessions = seedSessions(seeds, perProject)
  const primary = seeds[0]

  await mockVulkaraServer(page, {
    server,
    directory: primary.directory,
    project: {
      id: primary.id,
      worktree: primary.worktree,
      vcs: "git",
      name: primary.name,
      time: { created: 1_700_000_000_000 - 86_400_000, updated: 1_700_000_000_000 },
      sandboxes: [],
    },
    projects: seeds.map((seed) => ({
      id: seed.id,
      worktree: seed.worktree,
      vcs: "git",
      name: seed.name,
      time: { created: 1_700_000_000_000 - 86_400_000, updated: 1_700_000_000_000 },
      sandboxes: [],
    })),
    sessions,
    pageMessages: () => ({ items: [] }),
    provider: fixture.provider,
  })
  await installProjects(
    page,
    seeds.map((seed) => seed.directory),
  )
  await installTabs(page, { server, directory: primary.directory, sessions: [sessions[0].id] })

  await page.addInitScript((noAnim: boolean) => {
    // SAFETY: only this script reads `__drag`, in the shape written here.
    const host = window as unknown as {
      __drag: {
        frames: number[]
        rects: Record<"row" | "list" | "other", number>
        longtasks: { at: number; dur: number }[]
        mutations: Record<string, number>
        mutationTargets: Record<string, number>
        styleSamples: string[]
        computed: number
        computedMs: number
        animations: number
        startedAt: number
        running: boolean
        active: boolean
      }
      __dragStart: () => void
      __dragStop: () => DragStats
    }

    host.__drag = {
      frames: [],
      rects: { row: 0, list: 0, other: 0 },
      longtasks: [],
      mutations: {},
      mutationTargets: {},
      styleSamples: [],
      computed: 0,
      computedMs: 0,
      animations: 0,
      startedAt: 0,
      running: false,
      active: false,
    }

    new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        host.__drag.longtasks.push({
          at: +(entry.startTime - host.__drag.startedAt).toFixed(1),
          dur: +entry.duration.toFixed(1),
        })
    }).observe({ type: "longtask", buffered: true })

    // dnd-kit moves rows by writing inline styles or attributes; counting them says whether every pointer move
    // touches the whole list or only the carried row. The observer starts with the drag because an init script runs
    // before the document element exists.
    let mutations: MutationObserver | undefined

    // dnd-kit's sortable transition measures every item with `getBoundingClientRect` and `getComputedStyle` before it
    // starts a Web Animation, so counting both says whether a pointer move costs O(rows) or O(1).
    const computedStyle = window.getComputedStyle

    window.getComputedStyle = function (...call: Parameters<typeof window.getComputedStyle>) {
      const state = host.__drag

      if (!state.active) return computedStyle.apply(window, call)

      const started = performance.now()
      const value = computedStyle.apply(window, call)

      state.computed += 1
      state.computedMs += performance.now() - started

      return value
    }

    const animate = Element.prototype.animate

    Element.prototype.animate = function (...call: Parameters<Element["animate"]>) {
      if (host.__drag.active) host.__drag.animations += 1

      if (noAnim) {
        // SAFETY: dnd-kit only reads `finished` and calls `cancel`; a settled promise keeps both paths honest.
        return { finished: Promise.resolve(), cancel() {}, playState: "finished" } as unknown as Animation
      }

      return animate.apply(this, call)
    }

    const cloneNode = Node.prototype.cloneNode

    Node.prototype.cloneNode = function (...call: Parameters<Node["cloneNode"]>) {
      if (host.__drag.active) host.__drag.mutations.clone = (host.__drag.mutations.clone ?? 0) + 1

      return cloneNode.apply(this, call)
    }

    const rect = Element.prototype.getBoundingClientRect

    Element.prototype.getBoundingClientRect = function () {
      const state = host.__drag

      if (state.active) {
        const bucket = this.closest("[data-sortable-group]")
          ? "row"
          : this.closest('[data-slot="replica-sidebar"]')
            ? "list"
            : "other"
        state.rects[bucket] += 1
      }

      return rect.call(this)
    }

    host.__dragStart = () => {
      const state = host.__drag

      state.frames = []
      state.rects = { row: 0, list: 0, other: 0 }
      state.longtasks = []
      state.mutations = {}
      state.mutationTargets = {}
      state.styleSamples = []
      state.computed = 0
      state.computedMs = 0
      state.animations = 0
      state.startedAt = performance.now()
      state.active = true
      state.running = true

      mutations = new MutationObserver((records) => {
        const current = host.__drag

        if (!current.active) return

        for (const record of records) {
          // A childList record (no attribute) is a node inserted or removed, which restyles the list around it.
          const name = record.attributeName ?? `+${record.addedNodes.length}-${record.removedNodes.length}`
          const target =
            record.target instanceof Element
              ? `${record.target.tagName.toLowerCase()}.${record.target.getAttribute("data-slot") ?? record.target.getAttribute("data-component") ?? ""}`
              : "?"

          current.mutations[name] = (current.mutations[name] ?? 0) + 1
          current.mutationTargets[`${name} ${target}`] = (current.mutationTargets[`${name} ${target}`] ?? 0) + 1

          if (name === "style" && current.styleSamples.length < 4)
            current.styleSamples.push((record.target.getAttribute("style") ?? "").slice(0, 160))

          if (!record.attributeName && current.styleSamples.length < 8) {
            const added = [...record.addedNodes].map((node) => `${node.nodeName}:${(node.textContent ?? "").slice(0, 60)}`)
            const removed = [...record.removedNodes].map((node) => node.nodeName)

            current.styleSamples.push(
              `childList ${target} +[${added.join("|")}] -[${removed.join("|")}]`,
            )
          }
        }
      })
      mutations.observe(document.documentElement, {
        attributes: true,
        childList: true,
        subtree: true,
        characterData: false,
        attributeFilter: ["style", "class", "data-dragging"],
      })

      let last = performance.now()
      const tick = (now: number) => {
        if (!state.running) return

        state.frames.push(+(now - last).toFixed(1))
        last = now
        requestAnimationFrame(tick)
      }

      requestAnimationFrame(tick)
    }

    host.__dragStop = () => {
      const state = host.__drag

      state.running = false
      state.active = false

      // Records written between the last frame and the pointer release still belong to the drag.
      mutations?.takeRecords().forEach((record) => {
        const name = record.attributeName ?? "?"
        state.mutations[name] = (state.mutations[name] ?? 0) + 1
      })
      mutations?.disconnect()
      mutations = undefined

      return {
        frames: state.frames,
        rects: state.rects,
        longtasks: state.longtasks,
        mutations: state.mutations,
        mutationTargets: state.mutationTargets,
        styleSamples: state.styleSamples,
        computed: state.computed,
        computedMs: state.computedMs,
        animations: state.animations,
        rows: document.querySelectorAll('[data-slot="replica-row"][data-sortable-key]').length,
      }
    }
  }, noAnim)
}

type Sample = {
  run: number
  rows: number
  frameP50: number
  frameP95: number
  frameMax: number
  over33: number
  longtaskMax: number
  longtasks: number
  task: number
  script: number
  layout: number
  style: number
  layoutCount: number
  styleCount: number
  rowRects: number
  listRects: number
  mutations: Record<string, number>
  mutationTargets: Record<string, number>
  styleSamples: string[]
  computed: number
  computedMs: number
  animations: number
  longtasksDetail: { at: number; dur: number }[]
}

type TraceEvent = {
  name: string
  ts?: number
  dur?: number
  args?: {
    elementCount?: number
    beginData?: { dirtyObjects?: number; totalObjects?: number }
    data?: { functionName?: string; url?: string; lineNumber?: number }
  }
}

async function stopTrace(cdp: Awaited<ReturnType<Page["context"]>["newCDPSession"]>) {
  const complete = new Promise<{ stream: string }>((resolve) =>
    cdp.on("Tracing.tracingComplete", (event) => resolve(event as { stream: string })),
  )

  await cdp.send("Tracing.end")

  const { stream } = await complete
  let raw = ""

  for (;;) {
    const chunk = await cdp.send("IO.read", { handle: stream })
    raw += chunk.data

    if (chunk.eof) break
  }

  const events = (JSON.parse(raw) as { traceEvents?: TraceEvent[] }).traceEvents ?? []
  const named = (name: string) => events.filter((event) => event.name === name)
  const sum = (list: TraceEvent[]) => +list.reduce((total, event) => total + (event.dur ?? 0), 0).toFixed(0)

  return {
    styleRecalcs: named("UpdateLayoutTree").length,
    styleMs: sum(named("UpdateLayoutTree")),
    styleElements: Object.entries(
      named("UpdateLayoutTree").reduce<Record<string, { count: number; ms: number }>>((buckets, event) => {
        const count = event.args?.elementCount ?? 0
        const key = count >= 3000 ? ">=3000" : count >= 1000 ? "1000..2999" : count >= 300 ? "300..999" : "<300"
        const bucket = (buckets[key] ??= { count: 0, ms: 0 })

        bucket.count += 1
        bucket.ms += (event.dur ?? 0) / 1000

        return buckets
      }, {}),
    ).map(([key, value]) => [key, value.count, +value.ms.toFixed(0)]),
    slow: events
      .filter((event) => (event.dur ?? 0) >= 20_000)
      .toSorted((a, b) => (b.dur ?? 0) - (a.dur ?? 0))
      .slice(0, 14)
      .map((event) => [
        event.name,
        +((event.dur ?? 0) / 1000).toFixed(1),
        ...(event.args?.elementCount === undefined ? [] : [event.args.elementCount]),
        ...(event.args?.data?.functionName ? [event.args.data.functionName.slice(0, 40)] : []),
      ]),
    layouts: named("Layout").length,
    layoutMs: sum(named("Layout")),
    pointerMoves: named("EventDispatch").filter((event) => event.args?.elementCount === undefined).length,
    top: Object.entries(
      events.reduce<Record<string, number>>((all, event) => {
        if (!event.dur || event.dur < 3000) return all
        all[event.name] = (all[event.name] ?? 0) + event.dur

        return all
      }, {}),
    )
      .toSorted((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([name, dur]) => [name, Math.round(dur)]),
  }
}

const percentile = (values: number[], ratio: number) =>
  values.length === 0 ? 0 : values[Math.min(values.length - 1, Math.floor(values.length * ratio))]

async function measure(page: Page, run: number, href: string): Promise<Sample> {
  await page.goto(origin + href, { waitUntil: "domcontentloaded", timeout: 60_000 })
  await page.waitForSelector('[data-slot="replica-sidebar-scroll"]', { timeout: 60_000 })
  await page.waitForSelector('[data-slot="replica-row"][data-sortable-key]', { timeout: 60_000 })
  await page.waitForTimeout(1_000)

  // The list pages in 50 rows at a time, so the tail has to be scrolled into reach before a large list exists on
  // screen at all.
  const rowCount = () =>
    page.evaluate(
      () => document.querySelectorAll('[data-slot="replica-row"][data-sortable-key]').length,
    )

  for (let attempt = 0; attempt < 20; attempt++) {
    const before = await rowCount()

    await page.evaluate(() => {
      const element = document.querySelector('[data-slot="replica-sidebar-scroll"]')

      if (element) element.scrollTop = element.scrollHeight
    })
    await page.waitForTimeout(800)

    if ((await rowCount()) <= before) break
  }

  await page.evaluate(() => {
    const element = document.querySelector('[data-slot="replica-sidebar-scroll"]')

    if (element) element.scrollTop = 0
  })
  await page.waitForTimeout(250)

  const row = page.locator('[data-slot="replica-row"][data-sortable-key]').first()
  const box = await row.boundingBox()

  if (!box) throw new Error("the first sidebar row has no box")

  const cdp = await page.context().newCDPSession(page)
  await cdp.send("Performance.enable")
  const before = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]))

  await page.evaluate(() => (window as unknown as { __dragStart: () => void }).__dragStart())

  if (trace) {
    await cdp.send("Tracing.start", { categories: "devtools.timeline", transferMode: "ReturnAsStream" })
  }

  const x = box.x + box.width / 2
  const y = box.y + box.height / 2

  await page.mouse.move(x, y)

  if (mode === "drag") {
    await page.mouse.down()
    await page.mouse.move(x, y + 6, { steps: 2 })
  }

  for (let move = 1; move <= moves; move++) {
    await page.mouse.move(x, y + 6 + (distance * move) / moves)
    await page.waitForTimeout(stepDelay)
  }

  if (mode === "drag") {
    await page.mouse.up()
    await page.waitForTimeout(200)
  }

  if (trace) console.log(`${label} trace ${JSON.stringify(await stopTrace(cdp))}`)

  const stats = (await page.evaluate(() =>
    (window as unknown as { __dragStop: () => DragStats }).__dragStop(),
  )) as DragStats
  const after = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]))
  await cdp.detach()

  const delta = (name: string) => +((after[name] ?? 0) - (before[name] ?? 0)).toFixed(4)
  // The first gap covers the idle frame before the drag began.
  const frames = stats.frames.slice(1).toSorted((a, b) => a - b)

  return {
    run,
    rows: stats.rows,
    frameP50: percentile(frames, 0.5),
    frameP95: percentile(frames, 0.95),
    frameMax: frames.at(-1) ?? 0,
    over33: frames.filter((frame) => frame > 33).length,
    longtaskMax: Math.max(0, ...stats.longtasks.map((task) => task.dur)),
    longtasks: stats.longtasks.length,
    task: delta("TaskDuration") * 1000,
    script: delta("ScriptDuration") * 1000,
    layout: delta("LayoutDuration") * 1000,
    style: delta("RecalcStyleDuration") * 1000,
    layoutCount: delta("LayoutCount"),
    styleCount: delta("RecalcStyleCount"),
    rowRects: stats.rects.row,
    listRects: stats.rects.list,
    mutations: stats.mutations,
    mutationTargets: stats.mutationTargets,
    styleSamples: stats.styleSamples,
    computed: stats.computed,
    computedMs: stats.computedMs,
    animations: stats.animations,
    longtasksDetail: stats.longtasks.toSorted((a, b) => b.dur - a.dur).slice(0, 4),
  }
}

const seeds = seedProjects(projects)
const browser = await chromium.launch({ channel: "chrome", headless: false })
const samples: Sample[] = []

for (let run = 1; run <= runs; run++) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()

  await prepare(page, seeds, perProject)

  const href = route === "home" ? "/" : sessionHref(`ses_drag_0_000`, server)
  const sample = await measure(page, run, href)

  samples.push(sample)
  console.log(
    `${label}/${mode}/${route} run ${run} rows=${sample.rows} frame p50=${sample.frameP50} p95=${sample.frameP95} max=${sample.frameMax} over33=${sample.over33} | task/move=${(sample.task / moves).toFixed(1)} script/move=${(sample.script / moves).toFixed(1)} layout/move=${(sample.layout / moves).toFixed(1)} style/move=${(sample.style / moves).toFixed(1)} layouts=${sample.layoutCount} styles=${sample.styleCount} | rects row=${sample.rowRects} list=${sample.listRects} | samples=${JSON.stringify(sample.styleSamples)} | mutations=${JSON.stringify(sample.mutations)} targets=${JSON.stringify(sample.mutationTargets)} gcs=${sample.computed} gcsMs=${sample.computedMs.toFixed(1)} anim=${sample.animations} | longtasks=${JSON.stringify(sample.longtasksDetail)}`,
  )

  await context.close()
}

const median = (pick: (sample: Sample) => number) => {
  const values = samples.map(pick).toSorted((a, b) => a - b)

  return +values[Math.floor(values.length / 2)].toFixed(2)
}

console.log(
  JSON.stringify({
    label,
    sessions: projects * perProject,
    projects,
    moves,
    rows: median((sample) => sample.rows),
    frameP50: median((sample) => sample.frameP50),
    frameP95: median((sample) => sample.frameP95),
    frameMax: median((sample) => sample.frameMax),
    taskPerMove: median((sample) => sample.task / moves),
    scriptPerMove: median((sample) => sample.script / moves),
    layoutPerMove: median((sample) => sample.layout / moves),
    stylePerMove: median((sample) => sample.style / moves),
    layouts: median((sample) => sample.layoutCount),
    styles: median((sample) => sample.styleCount),
    rowRects: median((sample) => sample.rowRects),
    listRects: median((sample) => sample.listRects),
  }),
)

await browser.close()
