import { expect, test, type Page } from "@playwright/test"
import pkg from "../../package.json" with { type: "json" }
import { SERVER, type SeedInput } from "../utils/app"
import { openHeldStart } from "../utils/direction"
import { expectAppVisible } from "../utils/waits"
import { mockWorkspace } from "../utils/workspace"

// The web app's version, whose release notes What's New asks for.
const current = pkg.version

const SEEN = "vulkara.global.dat:plugin.updater.seen"

const RELEASE_NOTES = "vulkara.global.dat:plugin.updater.releaseNotes"

const cors = { "access-control-allow-origin": "*" }

// One file per version, so What's New only ever asks for its own.
const NOTES_URL = `https://vulk.auchovy.com/versions/v${current}/CHANGELOG.md`

// The same file whatever version the app reports: the held fixture below is not built as a release.
const NOTES_GLOB = "https://vulk.auchovy.com/versions/*/CHANGELOG.md"

// The file as the site serves it. Its opening heading is the version the dialog header carries, so a reader sees it once.
const notes = `# v${current}

## ⭐ 新增新能

- 拆分窗格：并排查看两个视图。

## 🐞 BUG 修复

- 修复打包版加载插件失败。
`

// A user who last saw 1.9.1, stored where the app kept it before the updater plugin owned What's New.
const upgraded = { storage: { "highlights.v1": { version: "1.9.1" } } }

test("What's New renders the version's release notes and is seen once shown", async ({ page }) => {
  const requests = await startUpgraded(page)
  const dialog = page.getByRole("dialog")

  await expect(dialog.getByRole("heading", { name: "Release notes", exact: true })).toBeVisible()
  await expect(dialog.getByText(`v${current}`, { exact: true })).toBeVisible()
  await expect(dialog.getByRole("heading", { level: 1 })).toHaveCount(0)
  await expect(dialog.getByRole("heading", { name: "⭐ 新增新能", exact: true })).toBeVisible()
  await expect(dialog.getByRole("listitem").filter({ hasText: "拆分窗格" })).toBeVisible()
  // Seen as soon as it shows, so however it closes, the next start shows nothing.
  await expect.poll(() => stored(page, SEEN)).toEqual({ version: current })

  await dialog.getByRole("button", { name: "Get started", exact: true }).click()
  await expect(dialog).toBeHidden()
  expect(requests).toEqual([NOTES_URL])
})

test("Don't show these in the future turns release notes off and closes What's New", async ({ page }) => {
  await startUpgraded(page)
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByRole("heading", { name: "Release notes", exact: true })).toBeVisible()
  await dialog.getByRole("button", { name: "Don't show these in the future", exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect.poll(() => stored(page, RELEASE_NOTES)).toEqual({ enabled: false })
})

test("a rejected update check shows one failure title without repeating it as a description", async ({ page }) => {
  await mockWorkspace(page, { name: "UpdateCheck", sessions: [] })
  await page.goto(
    `/e2e/utils/settings-wsl.html?${new URLSearchParams({ server: SERVER, mode: "stopped", updater: "" })}`,
  )
  const settings = page.getByTestId("settings-screen")
  const check = settings.getByRole("button", { name: "Check now", exact: true })
  await expect(check).toBeEnabled()
  await check.click()
  await expect(page.getByText("Request failed", { exact: true })).toBeVisible()
  await expect(page.getByText("Request failed", { exact: true })).toHaveCount(1)
  await expect(page.getByText("You're up to date", { exact: true })).toHaveCount(0)
})

test("What's New opened after the attachment mounts waits for the routes, then keeps focus over restored Settings", async ({
  page,
}) => {
  const held = Promise.withResolvers<void>()
  await serveNotes(page, {}, held.promise)
  await mockWorkspace(page, { name: "Whats New", sessions: [], seed: upgraded })
  const app = await openHeldStart(page, "/settings")
  await app.start()
  held.resolve()
  // What's New marks the release seen as it opens: after attachment, while a plugin still holds the routes.
  await expect.poll(() => stored(page, SEEN)).toEqual({ version: "test" })

  const dialog = page.getByRole("dialog")
  const focused = () => dialog.evaluate((element) => element.contains(document.activeElement))
  await expect(dialog).toHaveCount(0)
  await expect(page.getByTestId("settings-screen")).toHaveCount(0)
  await app.finish()
  await expect(page.getByTestId("settings-screen")).toBeAttached()
  await expect(dialog.getByRole("heading", { name: "Release notes", exact: true })).toBeVisible()
  await expect.poll(focused).toBe(true)

  for (const key of ["Tab", "Tab", "Tab", "Tab", "Shift+Tab"]) {
    await page.keyboard.press(key)
    await expect.poll(focused).toBe(true)
  }
})

test("a failed release notes request leaves What's New for the next start", async ({ page }) => {
  const failed = Promise.withResolvers<void>()
  const requests: string[] = []

  await page.route(NOTES_GLOB, async (route) => {
    requests.push(route.request().url())

    if (requests.length > 1) return route.fulfill({ headers: { ...cors, "content-type": "text/markdown" }, body: notes })

    await route.fulfill({ status: 503, headers: cors })
    failed.resolve()
  })

  await start(page, upgraded)
  await failed.promise
  expect(await stored(page, SEEN)).toEqual({ version: "1.9.1" })
  await page.reload()
  await expect(page.getByRole("dialog").getByRole("heading", { name: "Release notes", exact: true })).toBeVisible()
})

// Each start ends with the current version seen and no dialog; only a release in range is worth a request.
for (const row of [
  { name: "the first run only remembers the version", seed: {}, requests: 0 },
  {
    name: "a version seen before, stored as highlights.v1, shows nothing",
    seed: { storage: { "highlights.v1": { version: current } } },
    requests: 0,
  },
  {
    name: "release notes turned off before, in settings.v3, only remember the version",
    seed: { ...upgraded, settings: { general: { releaseNotes: false } } },
    requests: 0,
  },
  {
    name: "a version released without a release notes file only remembers the version",
    seed: upgraded,
    answer: { status: 404 },
    requests: 1,
  },
  {
    name: "an empty release notes file only remembers the version",
    seed: upgraded,
    answer: { body: "" },
    requests: 1,
  },
]) {
  test(`What's New: ${row.name}`, async ({ page }) => {
    const requests = await serveNotes(page, row.answer)
    await start(page, row.seed)
    await expect.poll(() => stored(page, SEEN)).toEqual({ version: current })
    expect(requests).toHaveLength(row.requests)
    await expect(page.getByRole("dialog")).toHaveCount(0)
  })
}

/** Answers the version's release notes, this file unless told otherwise, and records each request for them. */
async function serveNotes(page: Page, answer: { body?: string; status?: number } = {}, held?: Promise<void>) {
  const requests: string[] = []

  await page.route(NOTES_GLOB, async (route) => {
    requests.push(route.request().url())
    await held

    return route.fulfill({
      status: answer.status ?? 200,
      headers: { ...cors, "content-type": "text/markdown" },
      body: answer.body ?? notes,
    })
  })

  return requests
}

/** Opens Home over one empty project, with this storage, and waits until the window renders. */
async function start(page: Page, seed: SeedInput) {
  await mockWorkspace(page, { name: "Whats New", sessions: [], seed })
  await page.goto("/")
  await expectAppVisible(page.getByRole("button", { name: "Settings", exact: true }))
}

/**
 * Starts as a user who last saw 1.9.1 and serves the release notes only once Home renders. What's New is a modal that
 * hides Home from assistive technology, so opening it first would hide the Settings button `start` waits for.
 */
async function startUpgraded(page: Page) {
  const held = Promise.withResolvers<void>()
  const requests = await serveNotes(page, {}, held.promise)
  await start(page, upgraded)
  held.resolve()

  return requests
}

function stored(page: Page, key: string) {
  return page.evaluate((name) => localStorage.getItem(name), key).then((raw) => JSON.parse(raw ?? "null"))
}
