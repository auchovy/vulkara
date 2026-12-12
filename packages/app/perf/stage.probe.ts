// oxlint-disable anti-slop/require-readable-spacing, anti-slop/no-object-parameters
// Diagnostic probe: the DOM facts the shell's session stage trades on, not product code. Switching conversations
// has to repaint one layer and keep the other one intact, a non-session route has to paint none of them, and a
// parked layer must be reachable by neither focus nor the pointer. See `PERF/PROBES.md`.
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
const label = flag("label", "stage")
const origin = `http://127.0.0.1:${port}`
const server = `http://127.0.0.1:4096`
const target = fixture.targetID
const source = fixture.sourceID
const ready = (id: string) =>
  `[data-message-id="${(id === target ? fixture.expected.targetMessageIDs : fixture.expected.sourceMessageIDs).at(-1)}"]`
const tab = (id: string) => `[data-session-id="${id}"]:not([data-component="home-session-row-container"])`

const browser = await chromium.launch({ channel: "chrome", headless: false })
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
const page = await context.newPage()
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

// `data-probe-tag` is stamped on the first transcript and never by the app: seeing it after a switch means the
// layer kept its DOM instead of being rebuilt.
const snapshot = () =>
  page.evaluate(() => {
    const layers = [...document.querySelectorAll<HTMLElement>("[data-session-layer]")]
    const parked = layers.filter((element) => element.style.contentVisibility === "hidden")
    const focusable = parked[0]?.querySelector<HTMLElement>("a[href], button, [tabindex]")
    if (focusable) focusable.focus()

    return {
      layers: layers.map((element) => ({
        session: element.getAttribute("data-session-layer")?.split("/").at(-1),
        painted: element.style.contentVisibility !== "hidden",
        nodes: element.querySelectorAll("*").length,
        messages: element.querySelectorAll("[data-message-id]").length,
      })),
      painted: layers.length - parked.length,
      parkedFocusable: !!focusable && document.activeElement === focusable,
      keptDOM: document.querySelectorAll("[data-probe-tag]").length,
      route: location.pathname.split("/").slice(-2).join("/"),
    }
  })

const report = async (step: string) => console.log(`${label} ${step}:`, JSON.stringify(await snapshot()))

await page.goto(origin + sessionHref(target, server), { waitUntil: "domcontentloaded", timeout: 60_000 })
await page.waitForSelector(ready(target), { timeout: 60_000 })
await page.waitForTimeout(800)
await page.evaluate(() => document.querySelector('[data-slot="answer-timeline"]')?.setAttribute("data-probe-tag", "kept"))
await report("cold-deep-link")

await page.click(tab(source), { timeout: 30_000 })
await page.waitForSelector(ready(source), { timeout: 60_000 })
await page.waitForTimeout(800)
await report("to-source")

await page.click(tab(target), { timeout: 30_000 })
await page.waitForSelector(ready(target), { timeout: 60_000 })
await page.waitForTimeout(800)
await report("back-to-target")

// A non-session route paints nothing from the stage and must not drop what is parked behind it.
await page.locator('[data-slot="replica-primary-nav"] button').first().click({ timeout: 30_000 })
await page.waitForTimeout(1000)
await report("inbox")

await page.click(tab(target), { timeout: 30_000 })
await page.waitForSelector(ready(target), { timeout: 60_000 })
await page.waitForTimeout(800)
await report("back-from-inbox")

// Typing lands in the painted conversation, never in a parked one.
await page.locator('[data-session-layer][style*="visible"]').first().click({ position: { x: 40, y: 40 }, timeout: 30_000 })
await page.keyboard.type("probe-input", { delay: 10 })
await page.waitForTimeout(300)
console.log(
  `${label} typing:`,
  JSON.stringify(
    await page.evaluate(() => {
      const layers = [...document.querySelectorAll<HTMLElement>("[data-session-layer]")]
      const holds = (element: HTMLElement) => !!element.textContent?.includes("probe-input")

      return {
        painted: layers.filter((element) => element.style.contentVisibility !== "hidden").some(holds),
        parked: layers.filter((element) => element.style.contentVisibility === "hidden").some(holds),
      }
    }),
  ),
)

await browser.close()
