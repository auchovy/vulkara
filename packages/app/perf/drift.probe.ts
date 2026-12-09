// oxlint-disable anti-slop/require-readable-spacing, anti-slop/require-safety-comment-for-type-assertion, anti-slop/no-array-filter-map, anti-slop/no-chained-type-assertions, anti-slop/no-object-parameters, anti-slop/no-runtime-typeof, anti-slop/no-unsafe-dictionary-type, anti-slop-effect/no-manual-tagged-construction, anti-slop-effect/prefer-effect-match
// Diagnostic probe: raw CDP and DOM plumbing for one-off measurements, not product code.
// Leaves a large simulated transcript partway up, opens another session, and returns, reporting whether the
// remembered row lands on the same screen position (drift) with and without `content-visibility:auto`. No provider
// calls: every transcript comes from the mock server. See `packages/app/AGENTS.md` (Performance probes).
import { chromium, type Page } from "@playwright/test"
import { sessionHref } from "../e2e/utils/app"
import { installTimelineSettings } from "../e2e/utils/session-fixture"
import { mockVulkaraServer } from "../e2e/utils/mock-server"
import { installProjects } from "./fixtures/home"
import { installTabs } from "./fixtures/tabs"
import { large } from "./fixtures/large"

const args = Bun.argv.slice(2)
const flag = (name: string, fallback: string) => {
  const at = args.indexOf(`--${name}`)
  return at === -1 ? fallback : args[at + 1]!
}

const port = Number(flag("port", "63520"))
const label = flag("label", "drift")
const fraction = Number(flag("fraction", "0.45"))
const cv = args.includes("--cv")
const size = flag("size", "240")
const only = flag("only", "")
const pages = Number(flag("pages", "4"))
const origin = `http://127.0.0.1:${port}`
const server = large.server

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "*",
  "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
}

const tab = (id: string) => `[data-session-id="${id}"]:not([data-component="home-session-row-container"])`
const ready = (id: string) => `[data-message-id="${large.lastUser[id]}"]`

// The mock server answers its own cursor tokens; the app's restore pages with the cursor the client builds
// (`encodeListCursor`), which the mock rejects. Answer those pages from the same fixture so the mid-transcript
// restore takes its real path instead of timing out into "land at the end".
const installCursorRoute = (page: Page) =>
  page.route("**/api/**", async (route) => {
    const request = route.request()
    if (request.method() !== "GET") return route.fallback()
    const url = new URL(request.url())
    if (url.origin !== server) return route.fallback()
    const match = url.pathname.match(/^\/api\/session\/([^/]+)\/message$/)
    const cursor = url.searchParams.get("cursor")
    if (!match || !cursor?.startsWith("eyJ")) return route.fallback()

    let decoded: { id: string; order: "asc" | "desc"; direction: "previous" | "next" }
    try {
      decoded = JSON.parse(Buffer.from(cursor, "base64url").toString())
    } catch {
      return route.fallback()
    }
    const items = large.messages[decodeURIComponent(match[1]!)] ?? []
    const at = items.findIndex((item) => item.id === decoded.id)
    if (at < 0)
      return route.fulfill({
        status: 404,
        headers: cors,
        json: { _tag: "MessageNotFoundError", message: "Message not found" },
      })
    const limit = Number(url.searchParams.get("limit") ?? 20)
    const slice =
      decoded.direction === "previous" ? items.slice(Math.max(0, at - limit), at) : items.slice(at + 1, at + 1 + limit)
    return route.fulfill({
      status: 200,
      headers: cors,
      json: { data: decoded.order === "desc" ? slice.toReversed() : slice, cursor: {} },
    })
  })

const prepare = async (page: Page) => {
  await mockVulkaraServer(page, {
    server,
    sessions: large.sessions,
    provider: large.provider,
    directory: large.directory,
    project: large.project,
    sessionStatus: large.status,
    pageMessages: (sessionID, limit, before) => {
      const items = large.messages[sessionID] ?? []
      const end = before ? Math.max(0, items.findIndex((item) => item.id === before)) : items.length
      const start = Math.max(0, end - limit)
      return { items: items.slice(start, end), cursor: start > 0 ? items[start]!.id : undefined }
    },
  })
  await installCursorRoute(page)
  await page.addInitScript(() => {
    const log: string[] = []
    ;(globalThis as any).__writes = log
    const desc = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")
    if (!desc?.set) return
    Object.defineProperty(Element.prototype, "scrollTop", {
      configurable: true,
      get: desc.get,
      set(value: number) {
        const element = this as Element
        if (element.matches?.('[data-slot="session-timeline-scroll"], .scroll-view__viewport')) {
          const frames = String(new Error().stack ?? "").split("\n").slice(1, 6).map((line) => line.trim().slice(0, 110))
          log.push(`${performance.now().toFixed(0)} set ${value} :: ${frames.join(" <- ")}`)
        }
        return desc.set!.call(this, value)
      },
    })
  })
  await installTimelineSettings(page)
  await installProjects(page, [large.directory])
  await installTabs(page, { server, directory: large.directory, sessions: large.specs.map((item) => item.id) })
}

const measure = (page: Page) =>
  page.evaluate(() => {
    const viewport = document.querySelector<HTMLElement>(".scroll-view__viewport")
    if (!viewport) return { missing: true }
    const box = viewport.getBoundingClientRect()
    const rows = [...viewport.querySelectorAll<HTMLElement>("[data-answer-key]")]
    const top = rows.find((row) => row.getBoundingClientRect().bottom > box.top + 8)
    return {
      scrollTop: Math.round(viewport.scrollTop),
      scrollHeight: Math.round(viewport.scrollHeight),
      clientHeight: Math.round(viewport.clientHeight),
      key: top?.dataset.answerKey ?? "",
      top: top ? +(top.getBoundingClientRect().top - box.top).toFixed(1) : null,
      rows: rows.length,
      gate: document.querySelector('[data-restore-pending="true"]') !== null,
    }
  })

const localPositions = (page: Page) =>
  page.evaluate(() =>
    Object.entries(localStorage)
      .filter(([key]) => key.startsWith("vulkara.timeline.position:"))
      .map(([key, value]) => [key.slice("vulkara.timeline.position:".length), value]),
  )

const rowTopOf = (page: Page, key: string) =>
  page.evaluate((key) => {
    const viewport = document.querySelector<HTMLElement>(".scroll-view__viewport")
    const row = [...document.querySelectorAll<HTMLElement>("[data-answer-key]")].find((item) => item.dataset.answerKey === key)
    if (!viewport || !row) return null
    return +(row.getBoundingClientRect().top - viewport.getBoundingClientRect().top).toFixed(1)
  }, key)

const browser = await chromium.launch({ channel: "chrome", headless: false })

for (const session of large.specs) {
  if (only && session.id !== only) continue
  const other = large.specs.find((item) => item.id !== session.id)!.id
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  if (args.includes("--trace")) page.on("console", (message) => { if (message.text().startsWith("DBG")) console.log(`  ${message.text()}`) })
  await prepare(page)
  await page.goto(origin + sessionHref(session.id, server), { waitUntil: "domcontentloaded", timeout: 60_000 })
  await page.waitForSelector(ready(session.id), { timeout: 60_000 })
  await page.waitForTimeout(900)

  if (cv) {
    await page.addStyleTag({
      content: `[data-answer-key]{content-visibility:auto;contain-intrinsic-size:auto ${size}px}`,
    })
    await page.waitForTimeout(600)
  }

  // A running session keeps streaming through the whole leave/return window, like the real thing.
  let stop = () => {}
  if (session.running) {
    const assistantMessageID = large.liveAssistant[session.id]!
    let current = true
    let rounds = 0
    const loop = (async () => {
      while (current) {
        rounds += 1
        const delta = `\n\n${"live ".repeat(12 + (rounds % 6) * 6)}round ${rounds}`
        await page
          .evaluate(
            ({ server, event }) => {
              const host = window as unknown as { __mockServerStreams?: Record<string, { push(payloads: unknown[]): void }> }
              host.__mockServerStreams?.[server]?.push([event])
            },
            {
              server,
              event: {
                id: `evt_drift_${rounds}`,
                type: "session.text.delta",
                created: Date.now(),
                data: { sessionID: session.id, assistantMessageID, ordinal: 0, delta },
              },
            },
          )
          .catch(() => {})
        await page.waitForTimeout(150)
      }
    })()
    stop = () => {
      current = false
      void loop
    }
  }

  await page.waitForTimeout(session.running ? 1200 : 0)

  // Detach from the end with a real upward wheel, then park the transcript partway up.
  const box = await page.locator(".scroll-view__viewport").boundingBox()
  if (box) {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.wheel(0, -320)
  }
  await page.waitForTimeout(150)
  // Page older history in first, so the remembered row sits outside the initial window: the return then takes the
  // real `loadAround` path instead of placing a row the first page already loaded.
  for (let index = 0; index < pages; index++) {
    await page.evaluate(() => {
      const viewport = document.querySelector<HTMLElement>(".scroll-view__viewport")
      if (viewport) viewport.scrollTop = 0
    })
    await page.waitForTimeout(700)
  }
  await page.evaluate((fraction) => {
    const viewport = document.querySelector<HTMLElement>(".scroll-view__viewport")
    if (viewport) viewport.scrollTop = Math.round(viewport.scrollHeight * fraction)
  }, fraction)
  // The transcript keeps settling after the scripted scroll (page inserts, folds, late layout), and the app saves
  // its position on scroll settle, so a fixed wait can freeze a frame the reader never saw. Poll until three
  // consecutive samples agree; the last one is the real "left here" state.
  const settle: {
    at: number
    scrollTop: number
    scrollHeight: number
    key: string
    top: number | null
    saved: string
  }[] = []
  for (let index = 0; index < 24; index++) {
    await page.waitForTimeout(150)
    const state = await measure(page)
    if ("missing" in state) break
    const saved = (await localPositions(page))[0]?.[1] ?? ""
    settle.push({ at: (index + 1) * 150, scrollTop: state.scrollTop, scrollHeight: state.scrollHeight, key: state.key, top: state.top, saved })
    const tail = settle.slice(-3)
    if (
      tail.length === 3 &&
      tail.every(
        (item) =>
          item.scrollTop === state.scrollTop &&
          item.scrollHeight === state.scrollHeight &&
          item.key === state.key &&
          item.top === state.top &&
          item.saved === saved,
      )
    )
      break
  }
  console.log(`  ${label} ${session.id} settle=${JSON.stringify(settle)}`)

  if (args.includes("--diag"))
    console.log(
      `  ${label} ${session.id} diag`,
      JSON.stringify(
        await page.evaluate((sessionID) => {
          const viewport = document.querySelector<HTMLElement>(".scroll-view__viewport")!
          const frame = viewport.getBoundingClientRect()
          const rows = [...viewport.querySelectorAll<HTMLElement>("[data-answer-key]")]
          const counts = new Map<string, number>()
          for (const row of rows) counts.set(row.dataset.answerKey!, (counts.get(row.dataset.answerKey!) ?? 0) + 1)
          const rect = (row: HTMLElement) => {
            const box = row.getBoundingClientRect()
            return { top: +(box.top - frame.top).toFixed(1), bottom: +(box.bottom - frame.top).toFixed(1), h: +box.height.toFixed(1) }
          }
          const saved = JSON.parse(
            localStorage.getItem(
              [...Object.keys(localStorage)].find((key) => key.endsWith(`session:${sessionID}`) || key.endsWith(`/${sessionID}`)) ?? "",
            ) ?? "{}",
          ) as { key?: string }
          return {
            duplicates: [...counts].filter(([, count]) => count > 1),
            spanning: rows.filter((row) => {
              const box = row.getBoundingClientRect()
              return box.top <= frame.top + 1 && box.bottom > frame.top + 1
            }).map((row) => ({ key: row.dataset.answerKey, ...rect(row) })),
            hit: document
              .elementsFromPoint(frame.left + frame.width / 2, frame.top + 1)
              .map((element) =>
                element instanceof HTMLElement
                  ? (element.closest<HTMLElement>("[data-answer-key]")?.dataset.answerKey ??
                    (element.className || element.tagName))
                  : element.nodeName,
              )
              .slice(0, 5),
            saved,
            savedRows: rows.filter((row) => row.dataset.answerKey === saved.key).map((row) => rect(row)),
            scrollTop: Math.round(viewport.scrollTop),
            scrollHeight: Math.round(viewport.scrollHeight),
          }
        }, session.id),
      ),
    )

  const left = await measure(page)
  const positions = await localPositions(page)
  const savedLeft = positions[0]
    ? (JSON.parse(positions[0][1]!) as { key: string; offset: number; bottom: boolean })
    : undefined
  const leftRowTop = savedLeft ? await rowTopOf(page, savedLeft.key) : null

  if (args.includes("--trace")) {
    await page.evaluate(() => {
      const log: string[] = []
      ;(globalThis as any).__gates = log
      const stamp = () => performance.now().toFixed(0)
      new MutationObserver((records) => {
        for (const record of records) {
          if (record.type === "attributes") {
            const element = record.target as HTMLElement
            if (element.matches?.('[data-slot="session-timeline-scroll"]'))
              log.push(`${stamp()} attr ${record.attributeName}=${element.getAttribute(record.attributeName!)}`)
            continue
          }
          for (const node of [...record.addedNodes])
            if (node instanceof HTMLElement && node.matches('[data-slot="session-timeline-scroll"]'))
              log.push(`${stamp()} added scroll view pending=${node.getAttribute("data-restore-pending")}`)
        }
      }).observe(document.documentElement, { attributes: true, subtree: true, childList: true, attributeFilter: ["data-restore-pending", "data-restore-reveal"] })
    })
  }
  await page.click(tab(other), { timeout: 30_000 })
  await page.waitForSelector(ready(other), { timeout: 60_000 })
  await page.waitForTimeout(700)

  await page.click(tab(session.id), { timeout: 30_000 })
  await page.waitForSelector(ready(session.id), { timeout: 60_000 })
  const samples: { at: number; state: Awaited<ReturnType<typeof measure>> }[] = []
  const started = Date.now()
  for (const delay of [0, 120, 300, 600, 1000, 1600, 2600, 4000]) {
    const wait = delay - (Date.now() - started)
    if (wait > 0) await page.waitForTimeout(wait)
    samples.push({ at: delay, state: await measure(page) })
  }
  stop()

  if (args.includes("--trace"))
    console.log(`  ${label} writes`, JSON.stringify(await page.evaluate(() => (globalThis as any).__writes)))
  if (args.includes("--trace")) console.log(`  ${label} gates ${JSON.stringify(await page.evaluate(() => (globalThis as any).__gates))}`)
  const final = samples.at(-1)!.state
  const finalRowTop = savedLeft ? await rowTopOf(page, savedLeft.key) : null
  const drift =
    savedLeft && finalRowTop !== null && leftRowTop !== null ? +(finalRowTop - leftRowTop).toFixed(1) : undefined
  console.log(
    `${label} ${session.id} mode=${cv ? `cv-${size}` : "base"} running=${session.running} left=${JSON.stringify(left)} savedLeft=${JSON.stringify(savedLeft)} leftRowTop=${leftRowTop} finalRowTop=${finalRowTop}`,
  )
  for (const sample of samples) console.log(`  ${label} ${session.id} t=${sample.at} ${JSON.stringify(sample.state)}`)
  console.log(
    `  ${label} ${session.id} drift=${drift === undefined ? "no-row" : drift.toFixed(1)} stale=${savedLeft && leftRowTop !== null ? (leftRowTop + savedLeft.offset).toFixed(1) : "?"} final-key=${"missing" in final ? "?" : final.key}`,
  )

  await context.close()
}

await browser.close()
