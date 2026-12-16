import { expect, story } from "../../stories/playwright/story"

story("browses the conversation's pictures with the previous and next controls", async ({ mount, page }) => {
  const root = await mount("picture-gallery--multiple-pictures-prompt")
  const first = root.getByAltText("first.png")
  const second = root.getByAltText("second.gif")

  await expect(first).toBeVisible()
  await expect(second).toBeVisible()
  await first.click()

  const preview = page.locator('[data-component="image-preview"]')
  const shown = preview.locator('[data-slot="image-preview-image"]')
  await expect(preview).toHaveAttribute("data-stage", "rest")
  await expect(shown).toHaveAttribute("alt", "first.png")
  await expect(preview.locator('[data-slot="image-preview-previous"]')).toBeVisible()
  await expect(preview.locator('[data-slot="image-preview-next"]')).toBeVisible()

  await preview.locator('[data-slot="image-preview-next"]').click()
  await expect(shown).toHaveAttribute("alt", "second.gif")

  await page.keyboard.press("ArrowLeft")
  await expect(shown).toHaveAttribute("alt", "first.png")

  await page.keyboard.press("ArrowRight")
  await expect(shown).toHaveAttribute("alt", "second.gif")

  // Previous wraps from the first image to the last, and closing after moving returns to the current image's place.
  await preview.locator('[data-slot="image-preview-previous"]').click()
  await expect(shown).toHaveAttribute("alt", "first.png")
  await preview.locator('[data-slot="image-preview-previous"]').click()
  await expect(shown).toHaveAttribute("alt", "second.gif")

  await page.keyboard.press("Escape")
  await expect(preview).toHaveCount(0)
  await expect(first).toBeVisible()
  await expect(second).toBeVisible()
})
