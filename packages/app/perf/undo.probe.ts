// oxlint-disable anti-slop/require-readable-spacing, anti-slop/require-safety-comment-for-type-assertion, anti-slop/no-object-parameters, anti-slop/no-runtime-typeof, anti-slop/no-unsafe-dictionary-type, anti-slop-effect/prefer-effect-match
// Diagnostic probe: raw CDP and DOM plumbing for one-off measurements, not product code.
// Measures the real composer path of /undo on the 72-turn stress transcript. The probe types "/undo" into the
// composer key by key (suggestion popover work per keystroke), presses Enter, and the mock's onRevertStage hook
// then pushes the session.revert.staged event the store reacts to. See `packages/app/AGENTS.md` (Performance
// probes).
import { chromium, type CDPSession, type Page } from "@playwright/test"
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
const runs = Number(flag("runs", "2"))
const command = flag("command", "undo")
const origin = `http://127.0.0.1:${port}`
const server = `http://127.0.0.1:4096`
const target = fixture.targetID
const targetMessages = fixture.messages[target] as { id: string; type: string }[]
const lastUser = [...targetMessages].reverse().find((message) => message.type === "user")!.id
const ready = `[data-message-id="${fixture.expected.targetMessageIDs.at(-1)}"]`
const composer = '[data-component="composer"] [data-component="composer-editor"][contenteditable="true"]'

type Stage = { name: string; task: number; style: number; styleCount: number; layout: number; layoutCount: number }

const prepare = async (page: Page) => {
  const mock = await mockVulkaraServer(page, {
    server,
    sessions: fixture.sessions.map((item) => ({ ...item })),
    provider: fixture.provider,
    directory: fixture.directory,
    project: fixture.project,
    pageMessages: pageMessagesFrom(fixture.messages),
    onRevertStage: (input) => {
      void mock.push([{ type: "session.revert.staged", data: { sessionID: input.sessionID, revert: { messageID: input.messageID } } }])
    },
  })
  await installTimelineSettings(page)
  await installProjects(page, [fixture.directory])
  await installTabs(page, { server, directory: fixture.directory, sessions: [target] })
  await page.addInitScript(() => {
    // Count how many timeline rows actually re-render: wrap the row container's class setter.
    document.addEventListener("DOMContentLoaded", () => {})
    ;(globalThis as any).__rows = { mounted: 0 }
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
          stats[ms] += performance.now() - started
          return value
        },
        set: desc.set,
      })
    }
    wrapGetter(Element.prototype, "scrollTop", "scrollTop")
    wrapGetter(Element.prototype, "scrollHeight", "scrollHeight")
    wrapGetter(Element.prototype, "clientHeight", "clientHeight")
    // Count Range#toString on ranges rooted in the composer: that is `composerCursor`, the caret read that a
    // keystroke used to perform once in the input event and again on keyup.
    const rangeToString = Range.prototype.toString
    const probe = { count: 0, ms: 0 }
    ;(globalThis as any).__range = probe
    Range.prototype.toString = function () {
      const start = this.startContainer as Node
      const host = (start instanceof Element ? start : start.parentElement)?.closest('[contenteditable="true"]')
      if (!host) return rangeToString.call(this)
      const started = performance.now()
      const value = rangeToString.call(this)
      probe.count += 1
      probe.ms += performance.now() - started
      return value
    }
    const rect = Element.prototype.getBoundingClientRect
    Element.prototype.getBoundingClientRect = function () {
      const started = performance.now()
      const value = rect.call(this)
      stats.rect += 1
      stats.rectMs += performance.now() - started
      return value
    }
  })
  return mock
}

const browser = await chromium.launch({ channel: "chrome", headless: false })

for (let run = 1; run <= runs; run++) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  await prepare(page)
  await page.goto(origin + sessionHref(target, server), { waitUntil: "domcontentloaded", timeout: 60_000 })
  await page.waitForSelector(ready, { timeout: 60_000 })
  await page.waitForTimeout(1200)

  // Experiment: which stylesheet's `:has()` rules pay for the per-key recalculation? A child-list change in the
  // suggestion popover invalidates `:has()` candidates up the ancestor chain, so the answer is a combination of the
  // popover's structure changes and whichever sheets the page carries. Each variant reloads the page (which restores
  // the deleted rules), deletes one sheet group, and types the same five keys.
  if (args.includes("--matrix")) {
    const matrixCdp = await context.newCDPSession(page)
    await matrixCdp.send("Performance.enable")
    // A single highlight move is the smallest real listener update: one `data-active` write, plus whatever the panel
    // and the selection indicator do in response. Replaying deleted rules on top of a clean sheet shows the smallest
    // set of `:has()` selectors that makes that write recalculate the whole page.
    const variants = ["toggle+nohas+minusrootbody", "toggle+nohas+rewrite", "toggle+nohas+minus23", "toggle+nohas"]
    const groups = ["index", "route", "ui", "half1", "half2", "q1", "q2", "q3", "q4", "q1a", "q1b"]

    for (const variant of variants) {
      const parts = variant.split("+")
      const action = parts[0]
      const nohas = parts.includes("nohas")
      const replay = parts.slice(1).find((part) => part !== "nohas" && part !== "long" && part !== "noind")

      await page.goto(origin + sessionHref(target, server), { waitUntil: "domcontentloaded", timeout: 60_000 })
      await page.waitForSelector(ready, { timeout: 60_000 })
      await page.waitForTimeout(1000)

      const removed = !nohas
        ? 0
        : await page.evaluate(() => {
            let count = 0
            const strip = (owner: { cssRules: CSSRuleList; deleteRule(index: number): void }, href: string) => {
              for (let index = owner.cssRules.length - 1; index >= 0; index--) {
                const rule = owner.cssRules[index] as CSSStyleRule & { cssRules?: CSSRuleList; deleteRule?: (index: number) => void }
                if (rule.selectorText !== undefined) {
                  if (rule.selectorText.includes(":has(")) {
                    const dropped = ((window as any).__dropped ?? []) as { href: string; cssText: string; selectorText: string }[]
                    dropped.push({ href, cssText: rule.cssText, selectorText: rule.selectorText })
                    ;(window as any).__dropped = dropped
                    owner.deleteRule(index)
                    count += 1
                  }
                  continue
                }
                if (rule.cssRules && rule.deleteRule) strip(rule as any, href)
              }
            }
            for (const sheet of Array.from(document.styleSheets)) {
              try {
                if (sheet.cssRules) strip(sheet, sheet.href ?? "")
              } catch {}
            }
            return count
          })

      if (replay) {
        const replayCss = await page.evaluate((replay) => {
          const dropped = ((window as any).__dropped ?? []) as { href: string; cssText: string }[]
          const index = dropped.filter((rule) => rule.href.includes("index-"))
          const route = dropped.filter((rule) => rule.href.includes("route-"))
          const ui = dropped.filter((rule) => !rule.href.includes("index-") && !rule.href.includes("route-"))
          const quarter = Number(replay.slice(1)) - 1
          const selected =
            replay === "index"
              ? index
              : replay === "route"
                ? route
                : replay === "ui"
                  ? ui
                  : replay === "half1"
                    ? index.filter((_, position) => position % 2 === 0)
                    : replay === "half2"
                      ? index.filter((_, position) => position % 2 === 1)
                      : replay === "q1a"
                        ? index.filter((_, position) => position % 8 === 0)
                        : replay === "q1b"
                          ? index.filter((_, position) => position % 8 === 4)
                          : replay === "minusrootbody"
                            ? index.filter((rule) => !((rule as any).selectorText ?? "").includes(":root body"))
                            : replay === "rewrite"
                              ? index.map((rule) => ({ ...(rule as any), cssText: (rule as any).cssText.replaceAll(":root body ", "") }))
                              : replay === "minus23"
                            ? index.filter((rule) => {
                                const text = (rule as any).selectorText ?? ""
                                return !text.includes("message-nav-item") && !text.includes(":root body")
                              })
                            : replay.startsWith("pair")
                            ? [...replay.slice(4)].map((at) => index.filter((_, position) => position % 8 === 4)[Number(at)])
                            : replay.startsWith("s013")
                              ? [0, 1, 3].map((at) => index.filter((_, position) => position % 8 === 4)[at])
                            : replay.startsWith("s")
                              ? [index.filter((_, position) => position % 8 === 4)[Number(replay.slice(1))]]
                          : index.filter((_, position) => position % 4 === quarter * 2)
          return { css: selected.map((rule) => rule.cssText).join("\n"), selectors: selected.map((rule) => (rule as any).selectorText ?? "") }
        }, replay)
        await page.addStyleTag({ content: replayCss.css })

      }

      await page.click(composer, { timeout: 30_000 })
      await page.keyboard.press("ControlOrMeta+A")
      await page.keyboard.press("Backspace")
      await page.waitForTimeout(300)
      await page.keyboard.press("/")
      await page.waitForSelector('[data-component="composer-suggestions"] [data-suggestion-id]', { timeout: 10_000 })
      await page.waitForTimeout(600)

      const read = async () =>
        Object.fromEntries((await matrixCdp.send("Performance.getMetrics")).metrics.map((m: any) => [m.name, m.value]))
      if (parts.includes("noind")) {
        await page.evaluate(() => document.querySelector('[data-slot="selection-indicator"]')?.remove())
        await page.waitForTimeout(200)
      }
      const before = await read()
      if (action === "toggle") {
        await page.evaluate(() => {
          const rows = [...document.querySelectorAll('[data-component="composer-suggestions"] [data-suggestion-id]')]
          const active = document.querySelector('[data-component="composer-suggestions"] [data-suggestion-id][data-active]')
          active?.removeAttribute("data-active")
          rows[1]?.setAttribute("data-active", "true")
        })
      }
      await page.waitForTimeout(parts.includes("long") ? 1600 : 400)
      const after = await read()
      console.log(
        `${label} matrix ${variant} removed=${removed} task=${+(((after.TaskDuration ?? 0) - (before.TaskDuration ?? 0)) * 1000).toFixed(1)} style=${+(((after.RecalcStyleDuration ?? 0) - (before.RecalcStyleDuration ?? 0)) * 1000).toFixed(1)} styles=${(after.RecalcStyleCount ?? 0) - (before.RecalcStyleCount ?? 0)} layout=${+(((after.LayoutDuration ?? 0) - (before.LayoutDuration ?? 0)) * 1000).toFixed(1)}`,
      )
    }
    await matrixCdp.detach()
    await context.close()
    continue
  }

  // Experiment: who performs the forced layout reads? Each getBoundingClientRect / clientHeight / addRange that lands
  // between a write and a read forces the page to lay out, and their callers tell us which pipeline to batch.
  if (args.includes("--stacks")) {
    await page.evaluate(() => {
      ;(globalThis as any).__stacks = {}
      const record = (label: string, started: number) => {
        const stats = (globalThis as any).__stacks as Record<string, { count: number; ms: number }>
        const frame = (new Error().stack ?? "").split("\n").slice(2, 6).join(" < ")
        const key = `${label} :: ${frame}`
        const entry = stats[key] ?? { count: 0, ms: 0 }
        entry.count += 1
        entry.ms += performance.now() - started
        stats[key] = entry
      }
      const wrapMethod = (owner: Record<string, any>, name: string) => {
        const original = owner[name]
        if (typeof original !== "function") return
        owner[name] = function (this: any, ...args: any[]) {
          const started = performance.now()
          const value = original.apply(this, args)
          record(name, started)
          return value
        }
      }
      const wrapGetter = (owner: Record<string, any>, name: string) => {
        const descriptor = Object.getOwnPropertyDescriptor(owner, name)
        if (!descriptor?.get) return
        Object.defineProperty(owner, name, {
          configurable: true,
          get() {
            const started = performance.now()
            const value = descriptor.get!.call(this)
            record(name, started)
            return value
          },
          set: descriptor.set,
        })
      }
      wrapMethod(Element.prototype as any, "getBoundingClientRect")
      wrapMethod(Element.prototype as any, "scrollIntoView")
      wrapMethod(Range.prototype as any, "getBoundingClientRect")
      wrapMethod(Range.prototype as any, "toString")
      wrapMethod(Selection.prototype as any, "addRange")
      wrapGetter(Element.prototype as any, "clientHeight")
      wrapGetter(Element.prototype as any, "scrollHeight")
      wrapGetter(Element.prototype as any, "scrollTop")
      wrapGetter(Element.prototype as any, "offsetWidth")
      wrapGetter(Element.prototype as any, "offsetHeight")
    })
  }

  // Experiment: warm the typing path before measuring. The first page load in a browser process pays one-time
  // costs (script compile, font activation, renderer warm-up) that land inside the same five keys the probe
  // measures, so a cold first load reports per-key costs the running app never pays.
  if (args.includes("--warm")) {
    await page.click(composer, { timeout: 30_000 })
    for (const key of ["/", "u", "n", "d", "o"]) {
      await page.keyboard.press(key)
      await page.waitForTimeout(150)
    }
    for (let index = 0; index < 5; index++) await page.keyboard.press("Backspace")
    await page.keyboard.press("Escape")
    await page.waitForTimeout(800)
  }

  // Experiment: let offscreen transcript rows leave the style/layout tree, so only the visible part of the page
  // participates in every recalculation the composer typing triggers.
  // Experiment: what does the page's stylesheet graph look like? `document.styleSheets` may not expose every sheet
  // (adopted sheets, cross-origin links), so report what is reachable before drawing conclusions about which rules
  // the engine evaluates.
  if (args.includes("--hasinfo")) {
    const info = await page.evaluate(() => {
      const walk = (rules: CSSRuleList, has: { total: number; root: string[] }, errors: string[]) => {
        for (let index = 0; index < rules.length; index++) {
          const rule = rules[index] as CSSStyleRule & { cssRules?: CSSRuleList; conditionText?: string }
          const text = rule.selectorText ?? ""
          if (text.includes(":has(")) {
            has.total += 1
            if (/^(html|body|#root|:root)\b/.test(text) || text.includes(":root body") || /^\*/.test(text)) has.root.push(text.slice(0, 160))
          }
          if (rule.cssRules) walk(rule.cssRules, has, errors)
        }
      }
      const sheets = Array.from(document.styleSheets).map((sheet) => {
        const entry = { href: sheet.href?.split("/").pop() ?? "(inline)", rules: -1, has: 0, root: [] as string[], error: "" as string }
        try {
          const rules = sheet.cssRules
          entry.rules = rules.length
          const found = { total: 0, root: [] as string[] }
          walk(rules, found, [])
          entry.has = found.total
          entry.root = found.root
        } catch (error) {
          entry.error = String(error).slice(0, 200)
        }
        return entry
      })
      const adopted = (document.adoptedStyleSheets ?? []).map((sheet) => sheet.cssRules.length)
      return { sheets, adopted }
    })
    console.log(`${label} stylesheet info:`, JSON.stringify(info).slice(0, 2500))
    await page.waitForTimeout(200)
  }

  // Experiment: stylesheet `:has()` rules. Chrome must re-check any element that a `:has()` selector could match after
  // every DOM change, so a document-level one (html:has(...), #root:has(...)) makes every keystroke recalculate the
  // whole tree. Dropping those rules shows how much of the per-key cost they own.
  const nohas = args.find((arg) => arg.startsWith("--nohas"))
  if (nohas) {
    const scope = nohas === "--nohas=root" ? "root" : nohas === "--nohas=minus23" ? "minus23" : nohas === "--nohas=activehas" ? "activehas" : "all"
    const rootOnly = scope === "root"
    const removed = await page.evaluate((scope) => {
      let count = 0
      const errors: string[] = []
      const dropped: string[] = []
      const strip = (owner: { cssRules: CSSRuleList; deleteRule(index: number): void }) => {
        for (let index = owner.cssRules.length - 1; index >= 0; index--) {
          const rule = owner.cssRules[index] as CSSStyleRule & { cssRules?: CSSRuleList; deleteRule?: (index: number) => void }
          if (rule.selectorText !== undefined) {
            const rootScoped = /^(html|body|#root|:root)/.test(rule.selectorText)
            const pair = !/(message-nav-item|:root body)/.test(rule.selectorText)
            const activeOnly = /:has\([^()]*\[data-active\]/.test(rule.selectorText)
            const matched =
              scope === "minus23" ? pair : scope === "activehas" ? activeOnly : scope === "all" ? true : rootScoped
            if (rule.selectorText.includes(":has(") && matched) {
              if (dropped.length < 12) dropped.push(rule.selectorText.slice(0, 120))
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
        } catch (error) {
          errors.push(String(error).slice(0, 120))
        }
      }
      return { count, errors, dropped }
    }, scope)
    console.log(`${label} removed :has rules (${rootOnly ? "root" : "all"}):`, JSON.stringify(removed).slice(0, 1400))
    await page.waitForTimeout(300)
  }

  // Experiment: which attribute writes happen during typing? Every write can invalidate style, and the trace shows
  // each recalculation covers the whole document.
  if (args.includes("--mut")) {
    await page.evaluate(() => {
      ;(globalThis as any).__mut = {}
      const label = (element: Element) => {
        const component = element.getAttribute("data-component")
        const slot = element.getAttribute("data-slot")
        return `${element.tagName.toLowerCase()}${element.id ? "#" + element.id : ""}${component ? "[c=" + component + "]" : ""}${slot ? "[s=" + slot + "]" : ""}`
      }
      new MutationObserver((records) => {
        const stats = (globalThis as any).__mut as Record<string, number>
        for (const record of records) {
          if (record.type === "attributes") {
            const key = `${label(record.target as Element)}@${record.attributeName}`
            stats[key] = (stats[key] ?? 0) + 1
            continue
          }
          if (record.type !== "childList") continue
          const key = `${label(record.target as Element)} childList +${record.addedNodes.length} -${record.removedNodes.length}`
          stats[key] = (stats[key] ?? 0) + 1
        }
      }).observe(document.documentElement, { attributes: true, subtree: true, childList: true, characterData: true })
    })
  }

  // Experiment: does the transcript's document size drive the per-keystroke style cost? Keep only the last rows.
  if (args.includes("--slim")) {
    await page.evaluate(() => {
      const rows = [...document.querySelectorAll("[data-answer-key]")]
      rows.slice(0, Math.max(0, rows.length - 3)).forEach((row) => row.remove())
    })
    await page.waitForTimeout(300)
  }

  // Experiment: take the transcript out of the rendering tree completely, leaving only the composer. Any cost that
  // survives is the composer's own pipeline, not the 2133 transcript nodes.
  if (args.includes("--mute")) {
    await page.addStyleTag({ content: "[data-answer-key]{content-visibility:hidden}" })
    await page.waitForTimeout(300)
  }

  if (args.includes("--cv")) {
    await page.addStyleTag({
      content: "[data-answer-key]{content-visibility:auto;contain-intrinsic-size:auto 120px}",
    })
    await page.waitForTimeout(300)
  }

  const cdp = await context.newCDPSession(page)
  await cdp.send("Performance.enable")
  await cdp.send("Profiler.enable")
  await cdp.send("Profiler.setSamplingInterval", { interval: 200 })
  await cdp.send("Profiler.start")

  const readMetrics = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]))
  const stages: Stage[] = []
  const stage = async (name: string) => {
    const metrics = await readMetrics()
    stages.push({
      name,
      task: +((metrics.TaskDuration ?? 0) * 1000).toFixed(1),
      style: +((metrics.RecalcStyleDuration ?? 0) * 1000).toFixed(1),
      styleCount: metrics.RecalcStyleCount ?? 0,
      layout: +((metrics.LayoutDuration ?? 0) * 1000).toFixed(1),
      layoutCount: metrics.LayoutCount ?? 0,
    })
  }

  // Style invalidation reasons for the typing window, to name what makes the page recalculate.
  const collected: any[] = []
  const complete = Promise.withResolvers<void>()
  const trace = args.includes("--trace")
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

  await stage("start")

  // The real path: focus the composer, type "/undo" key by key, then Enter on the active suggestion.
  // Each keystroke gets its own stage, so the per-key cost of the suggestion pipeline is visible.
  await page.click(composer, { timeout: 30_000 })

  const plain = args.includes("--plain")
  const arrows = args.includes("--arrows")
  const keys = plain ? ["a", "b", "c", "d", "e"] : arrows ? ["/", ...Array(5).fill("ArrowDown")] : ["/", ...command.split("")]
  for (const [at, key] of keys.entries()) {
    await page.keyboard.press(key)
    if (at === 0 && !plain) await page.waitForSelector('[data-component="composer-suggestions"] [data-suggestion-id]', { timeout: 10_000 })
    await page.waitForTimeout(400)
    await stage(`key-${key}`)
    if (args.includes("--mut")) {
      const keyMutations = await page.evaluate(() => {
        const stats = ((globalThis as any).__mut ?? {}) as Record<string, number>
        ;(globalThis as any).__mut = {}
        return Object.entries(stats)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 12)
      })
      console.log(`  ${label} run ${run} key ${JSON.stringify(key)} mutations:`, JSON.stringify(Object.fromEntries(keyMutations)))
    }
    if (args.includes("--stacks")) {
      const keyStacks = await page.evaluate(() => {
        const stats = ((globalThis as any).__stacks ?? {}) as Record<string, { count: number; ms: number }>
        ;(globalThis as any).__stacks = {}
        return Object.entries(stats)
          .sort((a, b) => b[1].ms - a[1].ms)
          .slice(0, 5)
          .map(([entry, value]) => `${Math.round(value.ms)}ms x${value.count} ${entry.slice(0, 200)}`)
      })
      for (const line of keyStacks) console.log(`  ${label} run ${run} key ${JSON.stringify(key)} caller:`, line)
    }
  }
  await stage("slash-typed")

  if (plain) {
    await stage("plain-done")
  } else if (arrows) {
    await stage("arrows-done")
  } else {
  await page.keyboard.press("Enter")
  // The staged event lands on the stream; give the projection and the scroll machine their window.
  await page.waitForTimeout(1500)
  await stage("undo-executed")
  await page.waitForTimeout(400)
  await stage("settle")
  }

  const profile = await cdp.send("Profiler.stop")
  const nodes = new Map<number, any>(profile.profile.nodes.map((n: any) => [n.id, n]))
  const totalTime = new Map<string, { ms: number; where: string }>()
  const deltas = profile.profile.timeDeltas ?? []
  let index = 0
  for (const sample of profile.profile.samples ?? []) {
    const node = nodes.get(sample)
    const ms = deltas[index] ?? 0
    index++
    if (!node) continue
    const name = node.callFrame.functionName || "(anonymous)"
    const where = `${(node.callFrame.url ?? "").split("/").pop() ?? "?"}:${(node.callFrame.lineNumber ?? 0) + 1}`
    const entry = totalTime.get(name) ?? { ms: 0, where }
    entry.ms += ms
    totalTime.set(name, entry)
  }
  const top = [...totalTime.entries()]
    .filter(([name]) => name !== "(idle)" && name !== "(program)" && name !== "(garbage collector)")
    .sort((a, b) => b[1].ms - a[1].ms)
    .slice(0, 8)
    .map(([name, entry]) => `${name}:${Math.round(entry.ms)}ms@${entry.where}`)

  if (trace) {
    await cdp.send("Tracing.end")
    await complete.promise
    const layoutStacks = new Map<string, number>()
    const layoutInvals = new Map<string, number>()
    const styleInvals = new Map<string, number>()
    const scheduleStacks = new Map<string, number>()
    const styleSamples = new Map<string, string[]>()
    const raw: any[] = []
    const layoutDurations: number[] = []
    const recalcSizes: number[] = []
    const eventNames = new Map<string, number>()
    const selectorTotals = new Map<string, { attempts: number; matches: number; elapsed: number }>()
    for (const event of collected) {
      eventNames.set(event.name, (eventNames.get(event.name) ?? 0) + 1)
      if (event.name === "SelectorStats") {
        const selectors = event.args?.data?.selectors ?? event.args?.selectors ?? []
        for (const entry of selectors) {
          const key = String(entry.selector ?? "?")
          const total = selectorTotals.get(key) ?? { attempts: 0, matches: 0, elapsed: 0 }
          total.attempts += entry.match_attempts ?? 0
          total.matches += entry.match_count ?? 0
          total.elapsed += entry.elapsed ?? 0
          selectorTotals.set(key, total)
        }
      }
      if (event.name === "UpdateLayoutTree") {
        recalcSizes.push(event.args?.elementCount ?? event.args?.data?.elementCount ?? -1)
      }
      if (event.name === "UpdateLayoutTree") {
        const frame = event.args?.data?.stackTrace?.find((entry: any) => entry.url)
        if (frame) {
          const key = `${(frame.url ?? "").split("/").pop()}:${frame.lineNumber}:${frame.functionName}`
          layoutStacks.set(key, (layoutStacks.get(key) ?? 0) + 1)
        }
      }
      if (event.name === "ScheduleStyleRecalculation") {
        const frames = event.args?.data?.stackTrace ?? event.args?.stackTrace ?? []
        const frame = frames.find((entry: any) => entry.url)
        if (frame) {
          const key = `${(frame.url ?? "").split("/").pop()}:${frame.lineNumber}:${frame.columnNumber}`
          scheduleStacks.set(key, (scheduleStacks.get(key) ?? 0) + 1)
        }
      }
      if (event.name === "LayoutInvalidationTracking") {
        const data = event.args?.data ?? {}
        const key = `${data.reason ?? "?"} ${data.nodeName ?? ""}`.trim()
        layoutInvals.set(key, (layoutInvals.get(key) ?? 0) + 1)
      }
      if (event.name === "StyleRecalcInvalidationTracking" && raw.length < 6) {
        const data = event.args?.data ?? {}
        if (data.reason === "Related style rule") raw.push(data)
      }
      if (event.name === "StyleRecalcInvalidationTracking") {
        const data = event.args?.data ?? {}
        const extra = data.extraData?.value ?? data.extraData?.text ?? ""
        const key = `${data.reason ?? "?"}|${data.nodeName ?? ""}|${String(extra).slice(0, 90)}`
        styleInvals.set(key, (styleInvals.get(key) ?? 0) + 1)
        if (data.reason === "Related style rule" || data.reason === "Selector matched") {
          const sample = styleSamples.get(key) ?? []
          if (sample.length < 3) sample.push(`${String(extra).slice(0, 200)}`)
          styleSamples.set(key, sample)
        }
      }
      if (event.name === "Layout") {
        layoutDurations.push(event.dur ?? 0)
        const frame = event.args?.data?.stackTrace?.find((entry: any) => entry.url)
        if (frame) {
          const key = `${(frame.url ?? "").split("/").pop()}:${frame.lineNumber}:${frame.functionName}`
          layoutStacks.set(key, (layoutStacks.get(key) ?? 0) + 1)
        }
      }
    }
    console.log(`${label} run ${run} events:`, JSON.stringify(Object.fromEntries([...eventNames.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25))))
    const hottest = [...selectorTotals.entries()].sort((a, b) => b[1].elapsed - a[1].elapsed).slice(0, 12)
    console.log(`${label} run ${run} selector stats:`, JSON.stringify(hottest.map(([selector, total]) => `${Math.round(total.elapsed / 1000)}ms a=${total.attempts} m=${total.matches} ${selector.slice(0, 110)}`)))
    console.log(`${label} run ${run} schedule stacks:`, JSON.stringify(Object.fromEntries([...scheduleStacks.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10))))
    console.log(`${label} run ${run} layout stacks:`, JSON.stringify(Object.fromEntries([...layoutStacks.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6))))
    console.log(`${label} run ${run} layout invalidations:`, JSON.stringify(Object.fromEntries([...layoutInvals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6))))
    const topLayouts = [...layoutDurations].sort((a, b) => b - a).slice(0, 5).map((us) => `${Math.round(us / 1000)}ms`)
    console.log(`${label} run ${run} layouts longest:`, topLayouts.join(" "))
    const sizes = [...recalcSizes].sort((a, b) => b - a)
    console.log(`${label} run ${run} recalc elementCounts: ${sizes.slice(0, 12).join(",")} total=${sizes.reduce((a, b) => a + b, 0)} n=${sizes.length}`)
    for (const data of raw) console.log(`${label} run ${run} raw inval:`, JSON.stringify(data).slice(0, 700))
    console.log(`${label} run ${run} style invals:`, JSON.stringify(Object.fromEntries([...styleInvals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10))))
    for (const [key, samples] of [...styleSamples.entries()].slice(0, 3)) {
      console.log(`${label} run ${run} style sample ${key}:\n  ${samples.join("\n  ")}`)
    }
  }

  const lastGone = await page.evaluate((id: string) => !document.querySelector(`[data-message-id="${id}"]`), lastUser)
  const rowCount = await page.evaluate(() => document.querySelectorAll("[data-answer-key]").length)
  const nodeCount = await page.evaluate(() => document.querySelectorAll("*").length)
  const reads = await page.evaluate(() => {
    const stats = (globalThis as any).__layout as Record<string, number>
    const range = (globalThis as any).__range as Record<string, number>
    return Object.fromEntries(
      [...Object.entries(stats), ...Object.entries(range)].map(([key, value]) => [key, +Number(value).toFixed(2)]),
    )
  })

  for (let at = 1; at < stages.length; at++) {
    const previous = stages[at - 1]!
    const current = stages[at]!
    console.log(
      `  ${label} run ${run} ${current.name}: task=${+(current.task - previous.task).toFixed(1)} style=${+(current.style - previous.style).toFixed(1)} styles=${current.styleCount - previous.styleCount} layout=${+(current.layout - previous.layout).toFixed(1)} layouts=${current.layoutCount - previous.layoutCount}`,
    )
  }
  console.log(
    `${label} run ${run} applied=${lastGone} rows=${rowCount} nodes=${nodeCount} reads=${JSON.stringify(reads)}`,
  )
  const mutations = await page.evaluate(() => {
    const stats = (globalThis as any).__mut as Record<string, number> | undefined
    return stats ? Object.entries(stats).sort((a, b) => b[1] - a[1]).slice(0, 20) : []
  })
  if (mutations.length) console.log(`${label} run ${run} mutations:`, JSON.stringify(Object.fromEntries(mutations)))
  console.log(`${label} run ${run} hot: ${top.join(" ")}`)
  const stacks = await page.evaluate(() => {
    const stats = (globalThis as any).__stacks as Record<string, { count: number; ms: number }> | undefined
    if (!stats) return []
    return Object.entries(stats)
      .sort((a, b) => b[1].ms - a[1].ms)
      .slice(0, 10)
      .map(([key, entry]) => `${Math.round(entry.ms)}ms x${entry.count} ${key.slice(0, 260)}`)
  })
  for (const line of stacks) console.log(`${label} run ${run} layout caller:`, line)
  await cdp.detach()
  await context.close()
}

await browser.close()
