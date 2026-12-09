// oxlint-disable anti-slop/require-readable-spacing, anti-slop/require-safety-comment-for-type-assertion, anti-slop/no-object-parameters
// Diagnostic probe: raw CDP and DOM plumbing for one-off measurements, not product code.
// Switches away from a scrolled session and back, which is what makes the page restore a remembered mid-transcript
// row (`attemptRestore`), and counts the layout reads in that window. See `packages/app/AGENTS.md` (Performance
// probes).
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
const origin = `http://127.0.0.1:${port}`
const documentCount = (metrics: Record<string, number>) => metrics.Nodes ?? 0
const server = `http://127.0.0.1:4096`
const target = fixture.targetID
const source = fixture.sourceID
const ready = (id: string) =>
  `[data-message-id="${(id === target ? fixture.expected.targetMessageIDs : fixture.expected.sourceMessageIDs).at(-1)}"]`
const tab = (id: string) => `[data-session-id="${id}"]:not([data-component="home-session-row-container"])`

const prepare = async (page: Page) => {
  await mockVulkaraServer(page, {
    server,
    sessions: fixture.sessions,
    provider: fixture.provider,
    directory: fixture.directory,
    project: fixture.project,
    pageMessages: pageMessagesFrom(fixture.messages),
  })
  await installTimelineSettings(page)
  await installProjects(page, [fixture.directory])
  await installTabs(page, { server, directory: fixture.directory, sessions: [target, source] })
  await page.addInitScript(() => {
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

const browser = await chromium.launch({ channel: "chrome", headless: false })
const samples: unknown[] = []

for (let run = 1; run <= runs; run++) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  await prepare(page)
  const loadCdp = await context.newCDPSession(page)
  await loadCdp.send("Performance.enable")
  const loadMetrics = async () =>
    Object.fromEntries((await loadCdp.send("Performance.getMetrics")).metrics.map((m: any) => [m.name, m.value]))
  const loadStart = await loadMetrics()
  await page.goto(origin + sessionHref(target, server), { waitUntil: "domcontentloaded", timeout: 60_000 })
  await page.waitForSelector(ready(target), { timeout: 60_000 })
  const loadReady = await loadMetrics()
  await page.waitForTimeout(800)
  const loadSettled = await loadMetrics()
  const loadDelta = (before: Record<string, number>, after: Record<string, number>, name: string) =>
    +(((after[name] ?? 0) - (before[name] ?? 0)) * 1000).toFixed(1)
  console.log(
    `${label} run ${run} initial first: task=${loadDelta(loadStart, loadReady, "TaskDuration")} style=${loadDelta(loadStart, loadReady, "RecalcStyleDuration")} styles=${(loadReady.RecalcStyleCount ?? 0) - (loadStart.RecalcStyleCount ?? 0)} layout=${loadDelta(loadStart, loadReady, "LayoutDuration")} layouts=${(loadReady.LayoutCount ?? 0) - (loadStart.LayoutCount ?? 0)} script=${loadDelta(loadStart, loadReady, "ScriptDuration")} dom=${(documentCount(loadReady) - documentCount(loadStart)).toFixed(0)}`,
  )
  console.log(
    `${label} run ${run} initial settle: task=${loadDelta(loadReady, loadSettled, "TaskDuration")} style=${loadDelta(loadReady, loadSettled, "RecalcStyleDuration")} styles=${(loadSettled.RecalcStyleCount ?? 0) - (loadReady.RecalcStyleCount ?? 0)} layout=${loadDelta(loadReady, loadSettled, "LayoutDuration")}`,
  )

  // Real scrolling: every scroll event is a thumb update, which is the path the fix targets.
  await page.evaluate(() => ((globalThis as any).__slow = {}))
  const wheelStart = await page.evaluate(() => ({ ...(globalThis as any).__layout }))
  const box = await page.locator(".scroll-view__viewport").boundingBox()
  if (box) {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    for (let i = 0; i < 12; i++) await page.mouse.wheel(0, -300)
    for (let i = 0; i < 12; i++) await page.mouse.wheel(0, 300)
  }
  await page.waitForTimeout(600)
  const wheelReads = await page.evaluate((before: Record<string, number>) => {
    const now = (globalThis as any).__layout as Record<string, number>
    return Object.fromEntries(Object.entries(now).map(([key, value]) => [key, +(Number(value) - Number(before[key])).toFixed(2)]))
  }, wheelStart)
  const wheelSlow = await page.evaluate(() => {
    const slow = (globalThis as any).__slow as Record<string, number> | undefined
    ;(globalThis as any).__slow = {}
    return Object.fromEntries(
      Object.entries(slow ?? {})
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([key, value]) => [key, Math.round(value)]),
    )
  })

  // Leave the first answer partway up: the position the client remembers on the way out.
  const scrollStart = await page.evaluate(() => ({ ...(globalThis as any).__layout }))
  // Experiment: leaving the answer at its end makes the return restore nothing, which separates the restore
  // machine's read/write loop from the transcript mount itself.
  if (!args.includes("--top"))
    await page.evaluate(() => {
      const viewport = document.querySelector<HTMLElement>(".scroll-view__viewport")
      if (viewport) viewport.scrollTop = Math.round(viewport.scrollHeight * 0.45)
    })
  await page.waitForTimeout(800)
  const scrollReads = await page.evaluate((before: Record<string, number>) => {
    const now = (globalThis as any).__layout as Record<string, number>
    return Object.fromEntries(Object.entries(now).map(([key, value]) => [key, +(Number(value) - Number(before[key])).toFixed(2)]))
  }, scrollStart)
  const moved = await page.evaluate(() => {
    const viewport = document.querySelector<HTMLElement>(".scroll-view__viewport")
    if (!viewport) return -1
    const box = viewport.getBoundingClientRect()
    const rows = [...viewport.querySelectorAll<HTMLElement>("[data-answer-key]")]
    const top = rows.find((row) => row.getBoundingClientRect().bottom > box.top + 8)
    ;(globalThis as any).__left = { scrollTop: viewport.scrollTop, top: top?.getAttribute("data-answer-key") ?? "" }
    return viewport.scrollTop
  })

  // Experiment: does the return re-style the page because `:has()` cannot be scoped? Dropping every `:has()` rule
  // before leaving isolates the invalidation walk from the session switch itself.
  if (args.includes("--noready")) {
    // Experiment: the return mounts every block at once and each one writes `data-markdown-ready`; if the rule
    // graph behind that attribute is what makes the page recalculate, dropping those rules removes the spikes.
    const removed = await page.evaluate(() => {
      let count = 0
      const strip = (owner: { cssRules: CSSRuleList; deleteRule(index: number): void }) => {
        for (let index = owner.cssRules.length - 1; index >= 0; index--) {
          const rule = owner.cssRules[index] as CSSStyleRule & { cssRules?: CSSRuleList; deleteRule?: (index: number) => void }
          if (rule.selectorText !== undefined) {
            if (/markdown-ready|local-links/.test(rule.selectorText)) {
              owner.deleteRule(index)
              count += 1
            }
            continue
          }
          if (rule.cssRules && rule.deleteRule) strip(rule as any)
        }
      }
      for (const sheet of Array.from(document.styleSheets)) {
        try {
          if (sheet.cssRules) strip(sheet)
        } catch {}
      }
      return count
    })
    console.log(`${label} removed ready rules: ${removed}`)
    await page.waitForTimeout(300)
  }
  if (args.includes("--nohas")) {
    const removed = await page.evaluate(() => {
      let count = 0
      const strip = (owner: { cssRules: CSSRuleList; deleteRule(index: number): void }) => {
        for (let index = owner.cssRules.length - 1; index >= 0; index--) {
          const rule = owner.cssRules[index] as CSSStyleRule & { cssRules?: CSSRuleList; deleteRule?: (index: number) => void }
          if (rule.selectorText !== undefined) {
            if (rule.selectorText.includes(":has(")) {
              owner.deleteRule(index)
              count += 1
            }
            continue
          }
          if (rule.cssRules && rule.deleteRule) strip(rule as any)
        }
      }
      for (const sheet of Array.from(document.styleSheets)) {
        try {
          if (sheet.cssRules) strip(sheet)
        } catch {}
      }
      return count
    })
    console.log(`${label} removed :has rules: ${removed}`)
    await page.waitForTimeout(300)
  }
  const cdp = await context.newCDPSession(page)
  await cdp.send("Performance.enable")
  const metrics = async () =>
    Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m: any) => [m.name, m.value]))
  const diff = (before: Record<string, number>, after: Record<string, number>, name: string) =>
    +(((after[name] ?? 0) - (before[name] ?? 0)) * 1000).toFixed(1)

  // Experiment: let offscreen answer rows skip style and layout, so a rebuilt or reattached timeline only pays for
  // the rows near the viewport.
  if (args.includes("--cv")) {
    const size = flag("size", "240")
    await page.addStyleTag({
      content: `[data-answer-key]{content-visibility:auto;contain-intrinsic-size:auto ${size}px}`,
    })
    await page.waitForTimeout(400)
  }
  // Experiment: is the timeline the same DOM node after leaving and returning, or a rebuilt one?
  await page.evaluate(() => document.querySelector('[data-slot="answer-timeline"]')?.setAttribute("data-probe-tag", "kept"))
  const dom = () =>
    page.evaluate(() => ({
      tagged: document.querySelectorAll("[data-probe-tag]").length,
      all: document.querySelectorAll("*").length,
      markdown: document.querySelectorAll('[data-component="markdown"]').length,
      answers: document.querySelectorAll("[data-answer-key]").length,
      pages: document.querySelectorAll("[data-session-panel], [data-component=session-page]").length,
    }))
  const domBefore = await dom()
  await page.click(tab(source), { timeout: 30_000 })
  await page.waitForSelector(ready(source), { timeout: 60_000 })
  await page.waitForTimeout(600)
  const domSource = await dom()

  await page.evaluate(() => {
    ;(globalThis as any).__slow = {}
    ;(globalThis as any).__before = { ...(globalThis as any).__layout }
  })
  await page.evaluate(() => {
    const stats: Record<string, number> = {}
    ;(globalThis as any).__mut = stats
    ;(globalThis as any).__sheets = document.styleSheets.length
    const name = (node: Node) => {
      const element = node instanceof Element ? node : node.parentElement
      if (!element) return "?"
      return (
        element.getAttribute("data-slot") ??
        element.getAttribute("data-component") ??
        element.getAttribute("data-ui") ??
        element.tagName.toLowerCase()
      )
    }
    new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "attributes") {
          const key = `${name(record.target)}@${record.attributeName}`
          stats[key] = (stats[key] ?? 0) + 1
        } else {
          stats["childList"] = (stats["childList"] ?? 0) + 1
          for (const node of [...record.addedNodes])
            if (node.nodeName === "STYLE" || node.nodeName === "LINK")
              stats[`added ${node.nodeName}`] = (stats[`added ${node.nodeName}`] ?? 0) + 1
        }
      }
    }).observe(document.documentElement, { attributes: true, subtree: true, childList: true })
  })
  const trace = args.includes("--trace")
  const collected: any[] = []
  const complete = Promise.withResolvers<void>()
  if (trace) {
    cdp.on("Tracing.dataCollected", (event: any) => collected.push(...event.value))
    cdp.on("Tracing.tracingComplete", () => complete.resolve())
    await cdp.send("Tracing.start", {
      traceConfig: {
        includedCategories: [
          "devtools.timeline",
          "disabled-by-default-devtools.timeline",
          "disabled-by-default-devtools.timeline.invalidationTracking",
        ],
      },
    })
  }
  const returnStart = await metrics()
  await page.click(tab(target), { timeout: 30_000 })
  await page.waitForSelector(ready(target), { timeout: 60_000 })
  const firstPaint = await metrics()
  await page.waitForTimeout(1500)
  const settled = await metrics()
  const reads = await page.evaluate(() => {
    const stats = (globalThis as any).__layout as Record<string, number>
    return { now: { ...stats }, before: (globalThis as any).__before as Record<string, number> }
  })
  const delta = Object.fromEntries(
    Object.entries(reads.now).map(([key, value]) => [key, +(Number(value) - Number(reads.before[key])).toFixed(2)]),
  )
  samples.push(delta)
  const slow = await page.evaluate(() => {
    const slow = (globalThis as any).__slow as Record<string, number> | undefined
    ;(globalThis as any).__slow = {}
    return slow ?? {}
  })
  console.log(
    `${label} run ${run} return first: task=${diff(returnStart, firstPaint, "TaskDuration")} style=${diff(returnStart, firstPaint, "RecalcStyleDuration")} styles=${(firstPaint.RecalcStyleCount ?? 0) - (returnStart.RecalcStyleCount ?? 0)} layout=${diff(returnStart, firstPaint, "LayoutDuration")} layouts=${(firstPaint.LayoutCount ?? 0) - (returnStart.LayoutCount ?? 0)} script=${diff(returnStart, firstPaint, "ScriptDuration")}`,
  )
  console.log(
    `${label} run ${run} return settle: task=${diff(firstPaint, settled, "TaskDuration")} style=${diff(firstPaint, settled, "RecalcStyleDuration")} styles=${(settled.RecalcStyleCount ?? 0) - (firstPaint.RecalcStyleCount ?? 0)} layout=${diff(firstPaint, settled, "LayoutDuration")} layouts=${(settled.LayoutCount ?? 0) - (firstPaint.LayoutCount ?? 0)} script=${diff(firstPaint, settled, "ScriptDuration")}`,
  )
  if (trace) {
    await cdp.send("Tracing.end")
    await complete.promise
    const sizes: number[] = []
    const durations: number[] = []
    const reasons = new Map<string, number>()
    for (const event of collected) {
      if (event.name === "UpdateLayoutTree") {
        sizes.push(event.args?.elementCount ?? event.args?.data?.elementCount ?? -1)
        durations.push(event.dur ?? 0)
      }
      if (event.name === "StyleRecalcInvalidationTracking") {
        const data = event.args?.data ?? {}
        const key = `${data.reason ?? "?"} | ${data.nodeName ?? ""} | ${String(data.extraData?.value ?? data.extraData?.text ?? "").slice(0, 70)}`
        reasons.set(key, (reasons.get(key) ?? 0) + 1)
      }
    }
    const big = [...collected]
      .filter((event) => event.name === "UpdateLayoutTree")
      .sort((a, b) => (b.args?.elementCount ?? 0) - (a.args?.elementCount ?? 0))
      .slice(0, 4)
    for (const event of big) {
      const frames = (event.args?.data?.stackTrace ?? []).filter((entry: any) => entry.url).slice(0, 3)
      console.log(
        `  ${label} big recalc ${event.args?.elementCount ?? "?"} elements: ${frames.map((frame: any) => `${(frame.url ?? "").split("/").pop()}:${frame.lineNumber}:${frame.functionName}`).join(" <- ") || "no stack"}`,
      )
    }
    const sorted = [...sizes].sort((a, b) => b - a)
    console.log(
      `${label} run ${run} trace recalcs: total=${durations.reduce((a, b) => a + b, 0) / 1000}ms n=${sizes.length} sizes=${sorted.slice(0, 14).join(",")} sum=${sizes.reduce((a, b) => a + b, 0)}`,
    )
    for (const [key, count] of [...reasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10))
      console.log(`  ${count}x ${key}`)
  }
  const mutations = await page.evaluate(() =>
    Object.fromEntries(
      Object.entries((globalThis as any).__mut as Record<string, number>)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([key, value]) => [key, value]),
    ),
  )
  console.log(
    `${label} run ${run} sheets ${await page.evaluate(() => ((globalThis as any).__sheets as number))} -> ${await page.evaluate(() => document.styleSheets.length)}`,
  )
  if (args.includes("--detach") || args.includes("--hide")) {
    const hide = args.includes("--hide")
    const before = await metrics()
    await page.evaluate((hide) => {
      const element = document.querySelector('[data-slot="answer-timeline"]') as HTMLElement | null
      ;(globalThis as any).__keepel = element
      ;(globalThis as any).__keeppos = { parent: element?.parentNode, next: element?.nextSibling }
      if (!element) return
      if (hide) element.style.display = "none"
      else element.remove()
    }, hide)
    await page.waitForTimeout(600)
    const during = await metrics()
    await page.evaluate((hide) => {
      const element = (globalThis as any).__keepel as HTMLElement | null
      const position = (globalThis as any).__keeppos as { parent: Node; next: Node | null }
      if (!element || !position.parent) return
      if (hide) element.style.display = ""
      else position.parent.insertBefore(element, position.next)
    }, hide)
    await page.waitForTimeout(900)
    const after = await metrics()
    console.log(
      `${label} run ${run} ${hide ? "hide" : "detach"}: hide style=${diff(before, during, "RecalcStyleDuration")} styles=${(during.RecalcStyleCount ?? 0) - (before.RecalcStyleCount ?? 0)} layout=${diff(before, during, "LayoutDuration")} | show style=${diff(during, after, "RecalcStyleDuration")} styles=${(after.RecalcStyleCount ?? 0) - (during.RecalcStyleCount ?? 0)} layout=${diff(during, after, "LayoutDuration")} task=${diff(during, after, "TaskDuration")}`,
    )
  }
  const returnSlow = await page.evaluate(() => {
    const slow = (globalThis as any).__slow as Record<string, number> | undefined
    ;(globalThis as any).__slow = {}
    return Object.fromEntries(
      Object.entries(slow ?? {})
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([key, value]) => [key, Math.round(value)]),
    )
  })
  const landed = await page.evaluate(() => {
    const viewport = document.querySelector<HTMLElement>(".scroll-view__viewport")
    if (!viewport) return { scrollTop: -1, top: "", height: 0 }
    const box = viewport.getBoundingClientRect()
    const rows = [...viewport.querySelectorAll<HTMLElement>("[data-answer-key]")]
    const top = rows.find((row) => row.getBoundingClientRect().bottom > box.top + 8)
    return {
      scrollTop: viewport.scrollTop,
      height: viewport.scrollHeight,
      top: top?.getAttribute("data-answer-key") ?? "",
    }
  })
  console.log(
    `${label} run ${run} landed=${JSON.stringify(landed)} left=${JSON.stringify(await page.evaluate(() => (globalThis as any).__left ?? null))}`,
  )
  console.log(`${label} run ${run} return slow reads:`, JSON.stringify(returnSlow))
  if (args.includes("--chain")) {
    const chain = await page.evaluate(() => {
      const out: string[] = []
      let node: Element | null = document.querySelector("[data-answer-key]")
      for (let depth = 0; depth < 12 && node; depth++) {
        out.push(
          `${depth} <${node.tagName.toLowerCase()}> slot=${node.getAttribute("data-slot") ?? ""} component=${node.getAttribute("data-component") ?? ""} ui=${node.getAttribute("data-ui") ?? ""} class=${String(node.className ?? "").slice(0, 40)}`,
        )
        node = node.parentElement
      }
      return out
    })
    for (const line of chain) console.log(`  ${label} chain ${line}`)
  }
  console.log(
    `${label} run ${run} tag before=${await page.evaluate(() => document.querySelectorAll("[data-probe-tag]").length)} after-source=${domSource.tagged} final=${await page.evaluate(() => document.querySelectorAll("[data-probe-tag]").length)}`,
  )
  console.log(`${label} run ${run} dom before=${JSON.stringify(domBefore)} source=${JSON.stringify(domSource)} target=${JSON.stringify(await dom())}`)
  console.log(`${label} run ${run} return mutations:`, JSON.stringify(mutations))
  console.log(`${label} run ${run} scrolled=${moved} wheel-reads=${JSON.stringify(wheelReads)} scroll-reads=${JSON.stringify(scrollReads)} return-reads=${JSON.stringify(delta)}`)
  console.log(`${label} wheel slow:`, JSON.stringify(wheelSlow))
  console.log(`${label} slow reads:`, JSON.stringify(Object.fromEntries(Object.entries(slow as Record<string, number>).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => [k, Math.round(v)]))))
  await context.close()
}

console.log(`${label} read counts:`, JSON.stringify(samples))
await browser.close()
