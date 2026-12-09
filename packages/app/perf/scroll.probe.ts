// oxlint-disable anti-slop/no-chained-type-assertions, anti-slop/no-object-parameters, anti-slop/require-readable-spacing, anti-slop/require-safety-comment-for-type-assertion
// Diagnostic probe: raw CDP and DOM plumbing for one-off measurements, not product code.
// Scrolls the sidebar's session list with real wheel events and reports whether the list moves backwards, jerks or
// rebuilds while it is scrolled. See `packages/app/AGENTS.md` (Performance probes) and `packages/app/perf/PROBES.md`.
import { chromium, type Page } from "@playwright/test"
import { currentSession } from "../e2e/utils/mock-server"
import { mockHome } from "./fixtures/home"

const args = Bun.argv.slice(2)
const flag = (name: string, fallback: string) => {
  const at = args.indexOf(`--${name}`)

  return at === -1 ? fallback : args[at + 1]
}

const port = Number(flag("port", "63520"))
const label = flag("label", "scroll")
const count = Number(flag("count", "500"))
const passes = Number(flag("passes", "3"))
const steps = Number(flag("steps", "90"))
const delta = Number(flag("delta", "60"))
const delay = Number(flag("delay", "6"))
// Rows the first page carries regardless of the request's limit; 0 keeps the server's page size.
const firstPage = Number(flag("first-page", "0"))
// `1` drops the scroll column's edge mask, which forces a repaint of the whole list on every scroll frame.
const noMask = flag("nomask", "0") === "1"
// `1` records a CPU profile of the wheel pass and prints the functions that own the samples.
const profile = flag("profile", "0") === "1"
// `1` records only frame gaps and the offset: no hit tests or rects, so the sampler itself cannot dirty layout.
const bare = flag("bare", "0") === "1"
// `1` records a Chrome trace of the wheel pass and prints the longest main-thread events.
const trace = flag("trace", "0") === "1"
// `1` counts IntersectionObserver construction, which dnd-kit arms per sortable element.
const countIO = flag("countio", "0") === "1"
// `1` registers the edge-fade custom properties as non-inheriting, so toggling them cannot dirty the row subtree.
const fadeProps = flag("fadeprops", "0") === "1"
// `list` keeps the pointer over the rows (the real gesture); `outside` parks it on the main pane instead.
const pointer = flag("pointer", "list")
const origin = `http://127.0.0.1:${port}`
// The web build talks to the server it was configured to reach, not to the page origin.
const server = "http://127.0.0.1:4096"
const viewportSelector = '[data-slot="replica-sidebar-scroll"]'
const rowSelector = '[data-slot="replica-row"][data-session-id]'

type Sample = {
  t: number
  top: number
  sh: number
  anchors: number[]
  groups: number[]
  under: string | undefined
  titleWidth: number | undefined
}

type MutationTally = { childList: number; class: number; style: number; fade: number; targets: Record<string, number> }

type LongFrame = {
  dur: number
  start: number
  scripts: { name: string; url: string; line: number; dur: number; forced: number }[]
}

type ScrollEvent = { t: number; top: number; ch: number; sh: number }

type RunStats = {
  samples: Sample[]
  scrollEvents: ScrollEvent[]
  frames: number[]
  mutations: MutationTally
  styleSamples: string[]
  longFrames: LongFrame[]
  rows: number
  groups: number
}

// The mock answers a numeric offset cursor, while the app decodes `Session.ListCursor` (base64url JSON with an
// anchor). Without a valid cursor the first page is also the last one, and the list stops at 50 rows — which is not
// the list a person scrolls. Register after `mockHome` so this route answers first.
function installSessionPaging(page: Page, home: Awaited<ReturnType<typeof mockHome>>) {
  const ordered = home.sessions.toReversed()
  const encode = (index: number) => {
    const session = ordered[index]

    return Buffer.from(
      JSON.stringify({ anchor: { id: session.id, time: session.time.updated, direction: "next" } }),
    ).toString("base64url")
  }
  const offsetOf = (cursor: string | null) => {
    if (!cursor) return 0
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString()) as { anchor?: { id?: string } }
    const at = ordered.findIndex((session) => session.id === parsed.anchor?.id)

    return at === -1 ? 0 : at + 1
  }

  return page.route("**/api/session*", async (route) => {
    const url = new URL(route.request().url())

    if (url.pathname !== "/api/session") return route.fallback()
    if (url.searchParams.get("archived") !== "false" || url.searchParams.get("subagent") !== "false")
      return route.fallback()

    const limit = Number(url.searchParams.get("limit") ?? 50)
    const offset = offsetOf(url.searchParams.get("cursor"))
    // A long first page makes the list long enough to scroll, because only the inbox instance that starts the fetch
    // keeps `paging.cursor`; a cached query gives every other instance none, and the list would stop at one page.
    const size = offset === 0 && firstPage > 0 ? Math.max(firstPage, limit) : limit
    const data = ordered
      .slice(offset, offset + size)
      .map((session) => currentSession(session as Parameters<typeof currentSession>[0]))
    const next = offset + size < ordered.length ? encode(offset + size - 1) : undefined
    if (flag("debug", "0") === "1") console.log(`${label} page offset=${offset} limit=${limit} rows=${data.length} next=${!!next}`)

    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ data, cursor: next ? { next } : {} }),
    })
  })
}

// One frame of facts, kept deliberately small: `scrollTop` alone cannot show a list that rewrites itself in place.
// The three anchors are fixed rows at the head, middle and tail of the rendered list, so their viewport tops must
// fall monotonically while the wheel only ever turns downward.
async function preparePage(page: Page, count: number) {
  const home = await mockHome(page, { server, count })
  await installSessionPaging(page, home)

  if (countIO)
    await page.addInitScript(() => {
      const Native = window.IntersectionObserver
      const stats = { created: 0, observed: 0 }
      ;(window as unknown as { __io: typeof stats }).__io = stats
      window.IntersectionObserver = class extends Native {
        constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
          super(callback, options)
          stats.created += 1
        }

        observe(element: Element) {
          stats.observed += 1
          super.observe(element)
        }
      }
    })

  await page.goto(origin + "/", { waitUntil: "domcontentloaded", timeout: 60_000 })
  await page.waitForSelector(rowSelector, { timeout: 60_000 })

  // The first layout of a long list lands after the rows exist; measuring before it settles would report the page
  // opening, not the scroll.
  await page.waitForTimeout(2_000)

  if (fadeProps)
    await page.addStyleTag({
      content: `
        @property --sidebar-fade-top { syntax: "<length>"; inherits: false; initial-value: 0px; }
        @property --sidebar-fade-bottom { syntax: "<length>"; inherits: false; initial-value: 0px; }
      `,
    })

  if (noMask)
    await page.addStyleTag({
      content: `[data-slot="replica-sidebar-scroll"] { mask-image: none !important; }`,
    })
  await page.evaluate((bare) => {
    const host = window as unknown as {
      __scrollStart: (pointerX: number, pointerY: number) => void
      __scrollStop: () => RunStats
    }
    const state = {
      samples: [] as Sample[],
      frames: [] as number[],
      mutations: { childList: 0, class: 0, style: 0, fade: 0, targets: {} } as MutationTally,
      styleSamples: [] as string[],
      longFrames: [] as LongFrame[],
      scrollEvents: [] as ScrollEvent[],
      running: false,
      pointerX: 0,
      pointerY: 0,
    }
    let observer: MutationObserver | undefined
    let long: PerformanceObserver | undefined
    let scrollTarget: HTMLElement | null = null
    let onScroll: ((event: Event) => void) | undefined

    host.__scrollStart = (pointerX, pointerY) => {
      state.samples = []
      state.frames = []
      state.mutations = { childList: 0, class: 0, style: 0, fade: 0, targets: {} }
      state.styleSamples = []
      state.longFrames = []
      state.scrollEvents = []
      state.running = true
      state.pointerX = pointerX
      state.pointerY = pointerY

      const list = document.querySelector('[data-slot="replica-sidebar-scroll"]')
      const viewport = list as HTMLElement | null
      const rows = [...document.querySelectorAll('[data-slot="replica-row"][data-session-id]')]
      const anchors = bare
        ? []
        : [rows[0], rows[Math.floor(rows.length / 2)], rows.at(-1)].filter(
            (element): element is HTMLElement => element instanceof HTMLElement,
          )
      const groups = bare ? [] : [...document.querySelectorAll<HTMLElement>('[data-slot="replica-project-row"]')]

      // Every scroll change, not one per frame: a jump that happens between frames still shows its real size here.
      onScroll = (event: Event) => {
        const element = event.target as HTMLElement | null

        if (state.scrollEvents.length < 20_000 && element)
          state.scrollEvents.push({
            t: +(performance.now() - startedAt).toFixed(1),
            top: element.scrollTop,
            ch: element.clientHeight,
            sh: element.scrollHeight,
          })
      }
      scrollTarget = list instanceof HTMLElement ? list : null
      scrollTarget?.addEventListener("scroll", onScroll, { passive: true })

      // `long-animation-frame` names the script that held the frame and how much of it was forced style/layout,
      // which is the difference between a slow app and a slow probe.
      long = new PerformanceObserver((list) => {
        for (const entry of list.getEntries() as unknown as {
          duration: number
          startTime: number
          scripts: { sourceFunctionName: string; sourceURL: string; sourceCharPosition: number; duration: number; forcedStyleAndLayoutDuration: number }[]
        }[]) {
          state.longFrames.push({
            dur: +entry.duration.toFixed(1),
            start: +(entry.startTime - performance.now()).toFixed(1),
            scripts: entry.scripts.map((script) => ({
              name: script.sourceFunctionName,
              url: script.sourceURL.replace(/^http:\/\/127\.0\.0\.1:\d+/, ""),
              line: script.sourceCharPosition,
              dur: +script.duration.toFixed(1),
              forced: +script.forcedStyleAndLayoutDuration.toFixed(1),
            })),
          })
        }
      })
      long.observe({ type: "long-animation-frame" })

      observer = new MutationObserver((records) => {
        for (const record of records) {
          const name = record.attributeName ?? "childList"
          const key =
            name === "childList"
              ? "childList"
              : name === "class"
                ? "class"
                : name === "style"
                  ? "style"
                  : name.startsWith("data-fade")
                    ? "fade"
                    : undefined

          if (!key) continue
          state.mutations[key] += 1
          const target =
            record.target instanceof Element
              ? `${record.target.tagName.toLowerCase()}.${record.target.getAttribute("data-slot") ?? record.target.getAttribute("data-component") ?? ""}`
              : "?"
          const tally = `${key} ${target}`
          state.mutations.targets[tally] = (state.mutations.targets[tally] ?? 0) + 1

          if (key === "style" && state.styleSamples.length < 6)
            state.styleSamples.push(`${target} → ${String(record.target instanceof Element ? record.target.getAttribute("style") : "").slice(0, 100)}`)
        }
      })
      observer.observe(list ?? document.documentElement, {
        attributes: true,
        childList: true,
        subtree: true,
        attributeFilter: ["class", "style", "data-fade-top", "data-fade-bottom"],
      })

      let last = performance.now()
      const startedAt = last

      const tick = (now: number) => {
        if (!state.running) return

        state.frames.push(+(now - last).toFixed(1))
        last = now

        if (viewport) {
          const under = bare
            ? undefined
            : document
                .elementFromPoint(pointerX, pointerY)
                ?.closest<HTMLElement>('[data-slot="replica-row"][data-session-id]')?.dataset.sessionId
          const title = under
            ? document.querySelector<HTMLElement>(
                `[data-slot="replica-row"][data-session-id="${under}"] [data-slot="replica-row-title"]`,
              )
            : undefined

          state.samples.push({
            t: +(now - startedAt).toFixed(1),
            top: viewport.scrollTop,
            sh: viewport.scrollHeight,
            anchors: anchors.map((element) => +element.getBoundingClientRect().top.toFixed(2)),
            groups: groups.map((element) => +element.getBoundingClientRect().top.toFixed(2)),
            under,
            titleWidth: title ? +title.getBoundingClientRect().width.toFixed(2) : undefined,
          })
        }

        requestAnimationFrame(tick)
      }

      requestAnimationFrame(tick)
    }

    host.__scrollStop = () => {
      state.running = false
      if (onScroll) scrollTarget?.removeEventListener("scroll", onScroll)
      scrollTarget = null
      onScroll = undefined
      observer?.takeRecords()
      observer?.disconnect()
      observer = undefined
      long?.takeRecords()
      long?.disconnect()
      long = undefined

      return {
        samples: state.samples,
        scrollEvents: state.scrollEvents,
        frames: state.frames,
        mutations: state.mutations,
        styleSamples: state.styleSamples,
        longFrames: state.longFrames,
        rows: document.querySelectorAll('[data-slot="replica-row"][data-session-id]').length,
        groups: document.querySelectorAll('[data-slot="replica-project-row"]').length,
      }
    }
  }, bare)

  return home
}

const percentile = (values: number[], ratio: number) =>
  values.length === 0 ? 0 : values[Math.min(values.length - 1, Math.floor(values.length * ratio))]

const viewport = (page: Page) =>
  page.evaluate((selector) => {
    const element = document.querySelector(selector) as HTMLElement | undefined

    return { top: element?.scrollTop ?? 0, height: element?.clientHeight ?? 0, scrollHeight: element?.scrollHeight ?? 0 }
  }, viewportSelector)

const scrollTo = (page: Page, top: number) =>
  page.evaluate(
    ([selector, value]) => {
      const element = document.querySelector(selector) as HTMLElement | undefined

      if (element) element.scrollTop = value
    },
    [viewportSelector, top] as const,
  )

async function measure(page: Page, pass: number) {
  await scrollTo(page, 0)
  await page.waitForTimeout(400)

  const box = await page.evaluate((selector) => {
    const element = document.querySelector(selector)

    if (!element) return { x: 200, y: 400 }

    const rect = element.getBoundingClientRect()

    return { x: rect.left + rect.width * 0.5, y: rect.top + rect.height * 0.4 }
  }, viewportSelector)
  const point = pointer === "outside" ? { x: 900, y: 400 } : { x: Math.round(box.x), y: Math.round(box.y) }
  // `offscreen` scrolls the list without ever hovering it: the wheel is addressed to the list's coordinates while the
  // pointer itself sits outside the window, so any per-frame cost of hover invalidation disappears.
  const wheelTarget = pointer === "offscreen" ? { x: Math.round(box.x), y: Math.round(box.y) } : point

  await page.mouse.move(pointer === "offscreen" ? -100 : point.x, pointer === "offscreen" ? -100 : point.y)
  await page.waitForTimeout(120)

  const cdp = await page.context().newCDPSession(page)
  await cdp.send("Performance.enable")
  const before = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]))

  type TraceEvent = { name: string; dur?: number; ts?: number; ph?: string; cat?: string; tid?: number; pid?: number; args?: { data?: unknown } }
  const events: TraceEvent[] = []
  let traceDone: (() => void) | undefined

  if (trace) {
    cdp.on("Tracing.dataCollected", (payload: { value: TraceEvent[] }) => events.push(...payload.value))
    cdp.on("Tracing.tracingComplete", () => traceDone?.())
    await cdp.send("Tracing.start", {
      categories: "devtools.timeline,blink.user_timing,loading,blink.resource,v8,v8.execute",
      transferMode: "ReportEvents",
    })
  }

  if (profile) {
    await cdp.send("Profiler.enable")
    await cdp.send("Profiler.setSamplingInterval", { interval: 500 })
    await cdp.send("Profiler.start")
  }

  const start = await viewport(page)
  await page.evaluate(
    ([x, y]) => (window as unknown as { __scrollStart: (x: number, y: number) => void }).__scrollStart(x, y),
    [point.x, point.y] as const,
  )

  for (let step = 0; step < steps; step++) {
    if (pointer === "offscreen")
      await cdp.send("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        x: wheelTarget.x,
        y: wheelTarget.y,
        deltaX: 0,
        deltaY: delta,
      })
    else await page.mouse.wheel(0, delta)
    await page.waitForTimeout(delay)
  }

  await page.waitForTimeout(250)

  const stats = (await page.evaluate(() =>
    (window as unknown as { __scrollStop: () => RunStats }).__scrollStop(),
  )) as RunStats
  const after = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]))
  const end = await viewport(page)

  if (trace) {
    const done = new Promise<void>((resolve) => (traceDone = resolve))
    await cdp.send("Tracing.end")
    await done

    // Complete events whose parent is the main thread's RunTask tell us what actually held the thread.
    const longest = events
      .filter((event) => event.ph === "X" && (event.dur ?? 0) > 30_000)
      .toSorted((a, b) => (b.dur ?? 0) - (a.dur ?? 0))
      .slice(0, 16)
      .map((event) => `${event.name} ${((event.dur ?? 0) / 1000).toFixed(0)}ms`)

    console.log(`${label} pass=${pass} trace ${JSON.stringify(longest)}`)

    const totals = new Map<string, { sum: number; count: number }>()

    for (const event of events) {
      if (event.ph !== "X" || !event.dur) continue
      const shown = totals.get(event.name) ?? { sum: 0, count: 0 }
      shown.sum += event.dur
      shown.count += 1
      totals.set(event.name, shown)
    }

    console.log(
      `${label} pass=${pass} traceTotals ${JSON.stringify(
        [...totals.entries()]
          .toSorted((a, b) => b[1].sum - a[1].sum)
          .slice(0, 12)
          .map(([name, shown]) => `${name} ${(shown.sum / 1000).toFixed(0)}ms x${shown.count}`),
      )}`,
    )

    const top = events
      .filter((event) => event.ph === "X")
      .toSorted((a, b) => (b.dur ?? 0) - (a.dur ?? 0))[0]
    if (top) {
      const children = events
        .filter(
          (event) =>
            event.ph === "X" &&
            event !== top &&
            (event.ts ?? 0) >= (top.ts ?? 0) &&
            (event.ts ?? 0) + (event.dur ?? 0) <= (top.ts ?? 0) + (top.dur ?? 0) &&
            (event.dur ?? 0) > 20_000,
        )
        .toSorted((a, b) => (b.dur ?? 0) - (a.dur ?? 0))
        .slice(0, 14)
        .map((event) => `${event.name} ${((event.dur ?? 0) / 1000).toFixed(0)}ms ${JSON.stringify(event.args?.data ?? "").slice(0, 120)}`)
      console.log(`${label} pass=${pass} traceTop=${top.name} ${((top.dur ?? 0) / 1000).toFixed(0)}ms ${JSON.stringify(children)}`)
    }
  }

  if (profile) {
    const { profile: cpu } = (await cdp.send("Profiler.stop")) as {
      profile: {
        nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number }; hitCount?: number }[]
        samples?: number[]
        timeDeltas?: number[]
      }
    }
    const byId = new Map(cpu.nodes.map((node) => [node.id, node]))
    const self = new Map<string, number>()

    for (const sample of cpu.samples ?? []) {
      const node = byId.get(sample)
      if (!node) continue
      const url = node.callFrame.url.replace(/^http:\/\/127\.0\.0\.1:\d+/, "")
      const key = `${node.callFrame.functionName || "(anonymous)"} ${url}:${node.callFrame.lineNumber + 1}`
      self.set(key, (self.get(key) ?? 0) + 1)
    }

    const total = [...self.values()].reduce((sum, count) => sum + count, 0) || 1
    console.log(
      `${label} pass=${pass} cpu ${JSON.stringify(
        [...self.entries()]
          .toSorted((a, b) => b[1] - a[1])
          .slice(0, 14)
          .map(([key, count]) => [key, `${((count / total) * 100).toFixed(1)}%`]),
      )}`,
    )
  }

  await cdp.detach()

  const deltaMetric = (name: string) => +((after[name] ?? 0) - (before[name] ?? 0)).toFixed(4)

  // A downward-only wheel must never move the scroll offset back, nor any fixed row back down the screen.
  const back: { i: number; from: number; to: number }[] = []
  const anchorBack: { i: number; from: number; to: number; anchor: number }[] = []
  const groupBack: { i: number; from: number; to: number }[] = []
  const heights = new Set<number>()
  let underChanges = 0
  let titleChanges = 0
  let lastUnder: string | undefined
  let frameSteps: number[] = []

  for (let i = 1; i < stats.samples.length; i++) {
    const prev = stats.samples[i - 1]
    const next = stats.samples[i]

    heights.add(next.sh)

    if (next.top < prev.top) back.push({ i, from: prev.top, to: next.top })

    for (let a = 0; a < Math.min(prev.anchors.length, next.anchors.length); a++) {
      const movement = next.anchors[a] - prev.anchors[a]

      if (movement > 0) anchorBack.push({ i, from: prev.anchors[a], to: next.anchors[a], anchor: a })
    }

    for (let g = 0; g < Math.min(prev.groups.length, next.groups.length); g++) {
      const movement = next.groups[g] - prev.groups[g]

      if (movement > 0) groupBack.push({ i, from: prev.groups[g], to: next.groups[g] })
    }

    if (next.under !== lastUnder) underChanges += 1
    lastUnder = next.under

    // A hovered row's title shrinking between frames is row-local chrome animating under a stationary pointer.
    if (
      next.under !== undefined &&
      next.under === prev.under &&
      next.titleWidth !== undefined &&
      prev.titleWidth !== undefined &&
      Math.abs(next.titleWidth - prev.titleWidth) > 0.5
    )
      titleChanges += 1

    if (next.top > prev.top) frameSteps.push(next.top - prev.top)
  }

  // The stalls that read as a jerk: a frame this long shows the list frozen, then jumping several wheel steps.
  const slowFrames = stats.frames
    .map((gap, index) => ({ index, gap, sample: stats.samples[index] }))
    .filter((frame) => frame.gap > 50)
    .slice(0, 5)
    .map((frame) => ({ t: frame.sample?.t, gap: frame.gap, top: frame.sample?.top, sh: frame.sample?.sh }))

  // Uneven movement while the wheel steps evenly is what reads as a shake, even when the offset never goes back.
  const stepsMedian = percentile(frameSteps.toSorted((a, b) => a - b), 0.5)
  const uneven = frameSteps.filter((step) => Math.abs(step - stepsMedian) > Math.max(4, stepsMedian * 0.5)).length
  const frames = stats.frames.slice(1).toSorted((a, b) => a - b)
  const scrolled = end.top - start.top

  console.log(
    `${label} pass=${pass} rows=${stats.rows} groups=${stats.groups} pointer=${pointer} ` +
      `top=${start.top}..${end.top} scrolled=${scrolled.toFixed(0)} samples=${stats.samples.length} frames=${frames.length} ` +
      `frameP50=${percentile(frames, 0.5)} frameP95=${percentile(frames, 0.95)} frameMax=${frames.at(-1) ?? 0}`,
  )
  console.log(
    `${label} pass=${pass} back=${back.length} backPx=${back.reduce((sum, item) => sum + (item.from - item.to), 0).toFixed(1)} ` +
      `anchorBack=${anchorBack.length} groupBack=${groupBack.length} unevenSteps=${uneven} ` +
      `heights=${[...heights].join(",")} underChanges=${underChanges} titleChanges=${titleChanges}`,
  )
  console.log(
    `${label} pass=${pass} childList=${stats.mutations.childList} class=${stats.mutations.class} style=${stats.mutations.style} ` +
      `fade=${stats.mutations.fade} layoutCount=${deltaMetric("LayoutCount")} ` +
      `layoutMs=${(deltaMetric("LayoutDuration") * 1000).toFixed(1)} styleCount=${deltaMetric("RecalcStyleCount")} ` +
      `styleMs=${(deltaMetric("RecalcStyleDuration") * 1000).toFixed(1)} taskMs=${(deltaMetric("TaskDuration") * 1000).toFixed(1)}`,
  )

  const scrollBack = stats.scrollEvents
    .map((event, index) => ({ event, prev: stats.scrollEvents[index - 1] }))
    .filter((pair) => pair.prev !== undefined && pair.event.top < pair.prev.top - 1)
    .slice(0, 6)
    .map((pair) => ({
      t: pair.event.t,
      from: pair.prev?.top,
      to: pair.event.top,
      ch: `${pair.prev?.ch}->${pair.event.ch}`,
      sh: `${pair.prev?.sh}->${pair.event.sh}`,
    }))

  if (scrollBack.length > 0) console.log(`${label} pass=${pass} scrollEvents ${JSON.stringify(scrollBack)}`)
  if (slowFrames.length > 0) console.log(`${label} pass=${pass} slowFrames ${JSON.stringify(slowFrames)}`)
  if (countIO) {
    const io = await page.evaluate(
      () => (window as unknown as { __io: { created: number; observed: number } }).__io,
    )
    console.log(`${label} pass=${pass} io created=${io.created} observed=${io.observed}`)
  }

  if (stats.longFrames.length > 0)
    console.log(
      `${label} pass=${pass} longFrames ${JSON.stringify(
        stats.longFrames
          .toSorted((a, b) => b.dur - a.dur)
          .slice(0, 3)
          .map((frame) => ({
            dur: Math.round(frame.dur),
            scripts: frame.scripts
              .toSorted((a, b) => b.dur - a.dur)
              .slice(0, 3)
              .map((script) => `${script.name || "anonymous"}@${script.url}:${script.line} ${Math.round(script.dur)}ms forced=${Math.round(script.forced)}ms`),
          })),
      )}`,
    )
  if (back.length > 0) console.log(`${label} pass=${pass} scrollback ${JSON.stringify(back.slice(0, 6))}`)
  if (anchorBack.length > 0) console.log(`${label} pass=${pass} anchorback ${JSON.stringify(anchorBack.slice(0, 6))}`)
  if (groupBack.length > 0) console.log(`${label} pass=${pass} groupback ${JSON.stringify(groupBack.slice(0, 6))}`)
  if (stats.mutations.class + stats.mutations.style + stats.mutations.childList > 0)
    console.log(`${label} pass=${pass} targets ${JSON.stringify(Object.entries(stats.mutations.targets).slice(0, 12))}`)
  if (stats.styleSamples.length > 0) console.log(`${label} pass=${pass} styleSamples ${JSON.stringify(stats.styleSamples)}`)

  return { back: back.length, anchorBack: anchorBack.length, scrolled, frames: frames.length }
}

const browser = await chromium.launch({ channel: "chrome", headless: false })
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
const page = await context.newPage()

await preparePage(page, count)

for (let pass = 1; pass <= passes; pass++) await measure(page, pass)

await browser.close()
