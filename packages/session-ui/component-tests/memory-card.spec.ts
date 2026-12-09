import type { Locator } from "@playwright/test"
import { expect, story } from "../../stories/playwright/story"

const openTurn = async (root: Locator) => {
  await root.locator('[data-slot="answer-fold"]').first().locator('[data-slot="answer-run-header"] button').click()
  await root.locator('[data-slot="answer-group"]').first().locator(":scope > button").click()
}

story("a memory call opens onto its card, not the raw input", async ({ mount, page }) => {
  const root = await mount("answer-page--memory-flow")
  await openTurn(root)

  const rows = root.locator('[data-slot="answer-row"][data-kind="tool"]')
  await expect(rows).toHaveCount(2)

  // Both memory rows open as entries: scope, trigger and tags, with the body as markdown.
  for (const row of await rows.all()) await row.locator("[data-disclosure-row]").click()

  const cards = root.locator('[data-slot="answer-memory-card"]')
  await expect(cards).toHaveCount(2)
  await expect(root.locator('[data-slot="answer-io-card"]')).toHaveCount(0)

  const tags = root.locator('[data-slot="answer-memory-tag"]')
  await expect(tags.first()).toHaveText("偏好")
  expect(await root.locator('[data-slot="answer-memory-trigger"]').allTextContents()).toEqual(["中文", "中文"])
  await expect(root.locator('[data-slot="answer-memory-scope"]').first()).toHaveText(/Global|全局记忆/)

  // The settlement row opens onto the same cards instead of the raw <memory> block.
  const notice = root.locator('[data-slot="answer-row"][data-kind="notice"]')
  await expect(notice).toHaveCount(1)
  await notice.locator("[data-disclosure-row]").click()
  await expect(root.locator('[data-slot="answer-memory-card"]')).toHaveCount(3)
  await page.screenshot({ path: "component-tests/test-results/memory-card.png", fullPage: true })
})
