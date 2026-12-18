import type { Locator, Page } from "@playwright/test"
import { expect, story } from "../../stories/playwright/story"

story("cycles full prompts with plain arrows without opening the picker", async ({ mount, page }) => {
  const component = await mount("vulkara-composer-flow--prompt-history")
  const input = component.getByRole("textbox", { name: "Prompt", exact: true })
  const options = component.getByRole("option")
  const composer = component.locator('[data-component="composer"]')
  const content = component.locator('[data-slot="composer-content"]')
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  const height = await composer.evaluate((element) => element.getBoundingClientRect().height)

  await input.press("ArrowUp")
  await expect(input).toHaveText("Explain the latest changes")
  await expect(input).toBeFocused()
  await expect(options).toHaveCount(0)
  await expect(content).toHaveCSS("mask-image", "none")
  await input.press("ArrowUp")
  await expect(input).toHaveText("Review the composer layout\nKeep keyboard navigation accessible")
  await expect(component.getByRole("img", { name: "layout.png", exact: true })).toBeVisible()
  await expect(component.getByText("Keep the search separate from the draft", { exact: true })).toBeVisible()
  await expect
    .poll(() => composer.evaluate((element) => element.getBoundingClientRect().height))
    .toBeGreaterThan(height)
  await expect(options).toHaveCount(0)
  await input.press("ArrowUp")
  await expect(input).toHaveText("Run the focused tests")
  await input.press("ArrowUp")
  await expect(input).toHaveText("Run the focused tests")
  await input.press("ArrowDown")
  await expect(input).toHaveText("Review the composer layout\nKeep keyboard navigation accessible")
  await input.press("ArrowDown")
  await expect(input).toHaveText("Explain the latest changes")
  await input.press("ArrowDown")
  await expect(input).toBeEmpty()
  await expect(composer).toHaveCSS("height", `${height}px`)

  // A new cycle saves and restores an empty-text draft's attachments and comments.
  await input.press("ArrowUp")
  await input.press("ArrowUp")
  await expect(input).toHaveText("Review the composer layout\nKeep keyboard navigation accessible")
  await input.fill("")
  await input.press("ArrowUp")
  await expect(input).toHaveText("Explain the latest changes")
  await expect(component.getByRole("img", { name: "layout.png", exact: true })).toHaveCount(0)
  await input.press("ArrowDown")
  await expect(input).toBeEmpty()
  await expect(component.getByRole("img", { name: "layout.png", exact: true })).toBeVisible()
  await expect(component.getByText("Keep the search separate from the draft", { exact: true })).toBeVisible()

  await input.press("ArrowUp")
  await input.press("ArrowUp")
  await expect(input).toHaveText("Review the composer layout\nKeep keyboard navigation accessible")
  await input.press("ArrowRight")
  await input.press("Shift+ArrowUp")
  await expect(options).toHaveCount(0)
  await expect.poll(() => input.evaluate(() => window.getSelection()?.toString())).toBe("R")
  await input.press("ArrowRight")
  await input.pressSequentially("!")
  await expect(input).toHaveText("R!eview the composer layout\nKeep keyboard navigation accessible")
  await input.press("ArrowUp")
  await expect(input).toHaveText("R!eview the composer layout\nKeep keyboard navigation accessible")

  await input.fill("")
  await input.press("ArrowUp")
  await expect(input).toHaveText("Explain the latest changes")
  await input.press("Enter")
  await expect(input).toBeEmpty()
  await expect(component.getByRole("status")).toHaveText("Submitted: Explain the latest changes")
  await input.press("ArrowUp")
  await expect(input).toHaveText("Explain the latest changes")
  await expect(options).toHaveCount(0)

  await input.fill("!")
  await expect(input).toBeEmpty()
  await input.press("ArrowUp")
  await expect(input).toHaveText("bun typecheck")
  await expect(options).toHaveCount(0)
  await input.press("ArrowDown")
  await expect(input).toBeEmpty()
  await input.press("ArrowUp")
  await input.press("Enter")
  await expect(component.getByRole("status")).toHaveText("Submitted: bun typecheck")
})

story(
  "previews history in the composer, accepts without sending, and cancels back to the original draft",
  async ({ mount, page }) => {
    const component = await mount("vulkara-composer-flow--prompt-history")
    const input = component.getByRole("textbox", { name: "Prompt", exact: true })
    const search = component.getByRole("combobox", { name: "Prompt history", exact: true })
    const options = component.getByRole("option")
    const composer = component.locator('[data-component="composer"]')
    const content = component.locator('[data-slot="composer-content"]')
    const viewport = component.locator('[data-component="composer-scroll"]')
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    const height = await composer.evaluate((element) => element.getBoundingClientRect().height)

    await input.press("Shift+ArrowUp")
    await expect(search).toBeFocused()
    await expect(input).toHaveText("Explain the latest changes")
    await expect(composer).toHaveCSS("height", `${height}px`)
    const menu = await component.locator('[data-component="composer-suggestions"]').boundingBox()

    if (!menu) throw new Error("Missing history menu")
    await expect(options).toHaveText([
      "Explain the latest changes",
      "Review the composer layout Keep keyboard navigation accessible",
      "Run the focused tests",
    ])
    await expect(component.getByRole("option", { selected: true })).toHaveText("Explain the latest changes")
    await expect(
      component.getByRole("option", { name: "Explain the latest changes", exact: true }).locator("bdi"),
    ).toHaveCSS("font-weight", "400")
    await search.press("ArrowDown")
    await expect(component.getByRole("option", { selected: true })).toHaveText(
      "Review the composer layout Keep keyboard navigation accessible",
    )
    await expect(input).toHaveText("Review the composer layout\nKeep keyboard navigation accessible")
    await expect(composer).toHaveCSS("height", `${height}px`)
    await expect
      .poll(() => component.locator('[data-slot="composer-content"]').evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0)
    await expect(input).toBeInViewport()
    await expect
      .poll(() =>
        input.evaluate(
          (element) =>
            element.getBoundingClientRect().top -
            element.closest('[data-slot="composer-content"]')!.getBoundingClientRect().top,
        ),
      )
      .toBe(0)
    await expect(content).not.toHaveCSS("mask-image", "none")
    await expect(viewport).toHaveCSS("mask-image", "none")
    await expect(content).toHaveCSS("--composer-fade-bottom", "16px")
    await content.evaluate((element) => {
      element.scrollTop = element.scrollHeight
    })
    await expect(content).toHaveCSS("--composer-fade-bottom", "0px")
    await expect
      .poll(async () => (await component.locator('[data-component="composer-suggestions"]').boundingBox())?.y)
      .toBe(menu.y)
    await expect(component.getByRole("img", { name: "layout.png", exact: true })).toBeVisible()
    await expect(component.getByText("Keep the search separate from the draft", { exact: true })).toBeVisible()
    await search.press("ArrowDown")
    await expect(input).toHaveText("Run the focused tests")
    await expect(composer).toHaveCSS("height", `${height}px`)
    await search.press("ArrowDown")
    await expect(input).toHaveText("Run the focused tests")
    await search.press("ArrowUp")
    await expect(input).toHaveText("Review the composer layout\nKeep keyboard navigation accessible")
    await expect(search).toBeFocused()
    await search.fill("ACCESSIBLE")
    await expect(composer).toHaveCSS("height", `${height}px`)
    await expect
      .poll(() =>
        component
          .locator('[data-slot="composer-content"]')
          .evaluate((element) => element.scrollHeight > element.clientHeight),
      )
      .toBe(true)
    await search.press("Enter")
    await expect(options).toHaveCount(0)
    await expect(content).toHaveCSS("mask-image", "none")
    await expect(viewport).not.toHaveCSS("mask-image", "none")
    await expect(content).toHaveCSS("--composer-fade-bottom", "0px")
    await expect(input).toBeFocused()
    await expect(input).toHaveText("Review the composer layout\nKeep keyboard navigation accessible")
    await expect(component.getByRole("status")).toHaveText("Ready")
    await expect
      .poll(() => composer.evaluate((element) => element.getBoundingClientRect().height))
      .toBeGreaterThan(height)

    // History must not intercept navigation in a populated multiline editor.
    await input.press("ControlOrMeta+Home")
    await input.press("ArrowUp")
    await expect(search).toHaveCount(0)
    await expect(input).toHaveText("Review the composer layout\nKeep keyboard navigation accessible")

    // An empty-text draft can still have attachments and comments. Previewing must not lose them on cancel.
    await input.fill("")
    const restoredHeight = await composer.evaluate((element) => element.getBoundingClientRect().height)
    await input.press("Shift+ArrowUp")
    await expect(input).toHaveText("Explain the latest changes")
    await expect(component.getByRole("img", { name: "layout.png", exact: true })).toHaveCount(0)
    await expect(composer).toHaveCSS("height", `${restoredHeight}px`)
    await search.press("Escape")
    await expect(options).toHaveCount(0)
    await expect(input).toBeFocused()
    await expect(input).toBeEmpty()
    await expect(composer).toHaveCSS("height", `${restoredHeight}px`)
    await expect(component.getByRole("img", { name: "layout.png", exact: true })).toBeVisible()
    await expect(component.getByText("Keep the search separate from the draft", { exact: true })).toBeVisible()
  },
)

story("searches history, cancels with Escape, and keeps shell history separate", async ({ mount, page }) => {
  const component = await mount("vulkara-composer-flow--prompt-history")
  const input = component.getByRole("textbox", { name: "Prompt", exact: true })
  const search = component.getByRole("combobox", { name: "Prompt history", exact: true })

  await input.press("Shift+ArrowUp")
  await expect(search).toBeFocused()
  await search.fill("ACCESSIBLE")
  await expect(component.getByRole("option")).toHaveCount(1)
  await expect(input).toHaveText("Review the composer layout\nKeep keyboard navigation accessible")
  await expect(search).toBeFocused()
  await search.press("Escape")
  await expect(search).toHaveCount(0)
  await expect(input).toBeFocused()
  await expect(component.getByRole("option")).toHaveCount(0)
  await expect(input).toBeEmpty()

  await input.press("Shift+ArrowUp")
  await expect(search).toBeFocused()
  await search.fill("no matching prompt")
  await expect(component.getByRole("option")).toHaveCount(0)
  await expect(component.getByText("No matching items", { exact: true })).toBeVisible()
  await search.press("ArrowUp")
  await search.press("Enter")
  await expect(search).toHaveValue("no matching prompt")
  await expect(input).toHaveText("Explain the latest changes")
  await search.fill("tests")
  await expect(input).toHaveText("Run the focused tests")
  await expect(search).toBeFocused()
  await search.press("Enter")
  await expect(search).toHaveCount(0)
  await expect(input).toBeFocused()
  await expect(component.getByRole("status")).toHaveText("Ready")

  await input.fill("")
  await input.press("Shift+ArrowUp")
  await component.getByRole("option", { name: "Run the focused tests", exact: true }).click()
  await expect(input).toHaveText("Run the focused tests")
  await expect(input).toBeFocused()
  await expect(component.getByRole("status")).toHaveText("Ready")

  await page.mouse.move(0, 0)
  await input.fill("")
  await input.press("Shift+ArrowUp")
  await expect(input).toHaveText("Explain the latest changes")
  await expect(component.getByRole("option")).toHaveCount(3)
  await expect(search).toBeFocused()
  await search.press("Enter")
  await expect(input).toBeFocused()
  await input.press("Shift+Digit1")
  await expect(component.getByRole("option")).toHaveCount(0)
  await expect(input).toHaveText("Explain the latest changes!")

  await input.fill("!")
  await expect(input).toBeEmpty()
  await input.press("Shift+ArrowUp")
  await expect(input).toHaveText("bun typecheck")
  await expect(component.getByRole("option")).toHaveText(["bun typecheck"])
  await search.press("Escape")
  await expect(input).toBeFocused()
  await expect(input).toBeEmpty()
  await input.press("Shift+ArrowUp")
  await search.press("Enter")
  await expect(input).toHaveText("bun typecheck")
  await expect(component.getByRole("status")).toHaveText("Ready")
})

story("pins history search above the scrolling prompts", async ({ mount }) => {
  const component = await mount("vulkara-composer-flow--prompt-history", { args: { many: true } })
  const input = component.getByRole("textbox", { name: "Prompt", exact: true })
  await input.press("Shift+ArrowUp")
  const menu = component.locator('[data-component="composer-suggestions"]')
  const search = menu.getByRole("combobox", { name: "Prompt history", exact: true })
  const viewport = menu.locator("[data-scrollable]")
  await expect.poll(() => viewport.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true)

  const clippedTop = () =>
    viewport.evaluate((element) => {
      const top = element.getBoundingClientRect().top

      return Array.from(element.querySelectorAll('[role="option"]')).some((row) => {
        const rect = row.getBoundingClientRect()

        return rect.top < top && rect.bottom > top
      })
    })

  await expect.poll(clippedTop).toBe(false)

  for (let index = 0; index < 12; index++) await search.press("ArrowDown")
  await expect(menu.getByRole("option", { selected: true })).toBeInViewport({ ratio: 1 })
  await expect.poll(clippedTop).toBe(false)
  await expect.poll(async () => (await search.boundingBox())!.y - (await viewport.boundingBox())!.y).toBeLessThan(0)
  const top = (await search.boundingBox())!.y

  await viewport.evaluate((element) => {
    element.scrollTop = 0
  })
  await expect(search).toBeInViewport()
  expect((await search.boundingBox())!.y).toBe(top)
  await viewport.evaluate((element) => {
    element.scrollTop = element.scrollHeight
  })
  await expect(search).toBeInViewport()
  expect((await search.boundingBox())!.y).toBe(top)
})

for (const direction of ["ltr", "rtl"]) {
  story(`scrolls overflowing controls beside fixed actions in ${direction}`, async ({ mount, page }) => {
    const component = await mount("vulkara-composer-flow--toolbar-overflow", {
      globals: { direction },
    })

    const controls = component.locator('[data-slot="composer-controls"]')
    const actions = component.locator('[data-slot="composer-actions"]')
    const submit = component.locator('[data-action="composer-submit"]')
    const add = component.locator('[data-action="composer-attach"]')
    const agent = controls.getByRole("button", { name: "Choose agent" })
    const variant = controls.getByRole("button", { name: "Choose model variant" })
    await expect(controls).toHaveCSS("overflow-x", "auto")
    await expect(controls).toHaveCSS("overscroll-behavior-x", "contain")
    await expect(controls).toHaveCSS("direction", direction)
    await expect(controls).toHaveCSS("padding-inline-start", "0px")
    await expect(controls).toHaveCSS("padding-inline-end", "0px")
    await expect(component.locator('[data-action="composer-alternate-delivery"]')).toHaveCount(0)
    // A late Inter swap resizes the controls and shifts the toolbar; measure after fonts settle.
    await page.evaluate(() => document.fonts.ready.then(() => undefined))

    for (const width of [1024, 360]) {
      await page.setViewportSize({ width, height: 720 })
      await expect
        .poll(() => controls.evaluate((element) => element.scrollWidth - element.clientWidth))
        .toBeGreaterThan(0)
      const fixed = await submit.boundingBox()
      const fixedAdd = await add.boundingBox()
      const viewport = await controls.boundingBox()
      const action = await actions.boundingBox()
      expect(fixed).not.toBeNull()
      expect(viewport).not.toBeNull()
      expect(action).not.toBeNull()
      expect(fixedAdd).not.toBeNull()

      if (!fixed || !viewport || !action || !fixedAdd) return
      expect(direction === "ltr" ? fixedAdd.x + fixedAdd.width : viewport.x + viewport.width).toBeCloseTo(
        direction === "ltr" ? viewport.x - 4 : fixedAdd.x - 4,
        1,
      )
      expect(direction === "ltr" ? viewport.x + viewport.width : action.x + action.width).toBeCloseTo(
        direction === "ltr" ? action.x - 12 : viewport.x - 12,
        1,
      )

      await controls.evaluate((element) => {
        element.scrollLeft = 0
      })
      await expect(controls).toHaveAttribute("data-overflow-start", "false")
      await expect(controls).toHaveAttribute("data-overflow-end", "true")
      await expect(controls).toHaveCSS(
        "mask-image",
        `linear-gradient(to ${direction === "ltr" ? "right" : "left"}, rgba(0, 0, 0, 0), rgb(0, 0, 0) 0px, rgb(0, 0, 0) calc(100% - 16px), rgba(0, 0, 0, 0))`,
      )
      const first = await agent.boundingBox()

      if (!first) throw new Error("Missing agent control")
      expect(
        direction === "ltr" ? first.x - viewport.x : viewport.x + viewport.width - first.x - first.width,
      ).toBeCloseTo(0, 0)
      await controls.evaluate((element) => {
        element.scrollLeft =
          ((getComputedStyle(element).direction === "rtl" ? -1 : 1) * (element.scrollWidth - element.clientWidth)) / 2
      })
      await expect(controls).toHaveAttribute("data-overflow-start", "true")
      await expect(controls).toHaveAttribute("data-overflow-end", "true")
      const scrolled = (await controls.boundingBox())!
      expect(scrolled.x).toBeCloseTo(viewport.x, 1)
      expect(scrolled.width).toBeCloseTo(viewport.width, 1)
      await controls.hover()
      await page.mouse.wheel(direction === "ltr" ? 1000 : -1000, 0)
      await expect.poll(() => controls.evaluate((element) => Math.abs(element.scrollLeft))).toBeGreaterThan(0)
      expect(await submit.boundingBox()).toEqual(fixed)
      expect(await add.boundingBox()).toEqual(fixedAdd)

      // The fade disappears at the endpoint instead of reserving padding.
      await variant.focus()
      await controls.evaluate((element) => {
        element.scrollLeft = getComputedStyle(element).direction === "rtl" ? -element.scrollWidth : element.scrollWidth
      })
      await expect(controls).toHaveAttribute("data-overflow-start", "true")
      await expect(controls).toHaveAttribute("data-overflow-end", "false")
      const last = await variant.boundingBox()

      if (!last) throw new Error("Missing variant control")
      expect(
        Math.abs(direction === "ltr" ? viewport.x + viewport.width - last.x - last.width : last.x - viewport.x),
      ).toBeLessThan(1)
      expect(
        Math.abs((direction === "ltr" ? action.x - last.x - last.width : last.x - action.x - action.width) - 12),
      ).toBeLessThan(1)
      await page.keyboard.press("Enter")
      // Below the mobile breakpoint the variant picker opens in a bottom drawer instead of a menu.
      await expect(
        width < 768
          ? page
              .getByRole("dialog", { name: "Choose model variant", exact: true })
              .getByRole("button", { name: "high", exact: true })
          : page.getByRole("menuitemradio", { name: "high", exact: true }),
      ).toBeVisible()
      await page.keyboard.press("Escape")
      await expect(variant).toBeFocused()
      await expect(submit).toBeInViewport()
      await expect(add).toBeInViewport()
      await add.click()
      await expect(page.getByRole("menuitem", { name: "Images and files" })).toBeVisible()
      await page.keyboard.press("Escape")
      await expect(add).toBeFocused()
      expect(await add.boundingBox()).toEqual(fixedAdd)
    }
  })
}

story("does not mask or pad controls when they fit", async ({ mount }) => {
  const component = await mount("vulkara-composer-flow--model-and-variant")
  const controls = component.locator('[data-slot="composer-controls"]')
  await expect(controls).toHaveAttribute("data-overflow-start", "false")
  await expect(controls).toHaveAttribute("data-overflow-end", "false")
  await expect(controls).toHaveCSS("mask-image", "none")
  await expect(controls).toHaveCSS("padding-inline-start", "0px")
  await expect(controls).toHaveCSS("padding-inline-end", "0px")
})

story("keeps toolbar focus rings whole and keyboard-only", async ({ mount, page }) => {
  const component = await mount("vulkara-composer-flow--toolbar-overflow", { args: { alternate: "none" } })
  const controls = component.locator('[data-slot="composer-controls"]')
  const agent = controls.getByRole("button", { name: "Choose agent" })
  const variant = controls.getByRole("button", { name: "Choose model variant" })
  await page.evaluate(() => document.fonts.ready.then(() => undefined))

  // Arriving from the keyboard on a control parked half under the edge scrolls all of it, ring included, into view.
  await controls.evaluate((element) => {
    const control = element.querySelector('[aria-label="Choose agent"]')!.getBoundingClientRect()
    element.scrollLeft = control.width / 2
  })
  await page.keyboard.press("Shift")
  await agent.focus()
  await expect(agent).toHaveCSS("outline-style", "solid")
  await expect(agent).toHaveCSS("outline-offset", "-2px")
  await expect.poll(() => controls.evaluate((element) => element.scrollLeft)).toBe(0)

  // A menu the pointer opened returns focus to its trigger without a ring, even when Escape closes it.
  await variant.click()
  await expect(page.getByRole("menuitemradio", { name: "high", exact: true })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(variant).toBeFocused()
  await expect(variant).toHaveCSS("outline-style", "none")
})

story("keeps command selection on the keyboard until the pointer moves", async ({ mount, page }) => {
  const component = await mount("vulkara-composer-flow--slash-suggestions")

  const input = component.getByRole("textbox", { name: "Prompt", exact: true })

  const menu = component.locator('[data-component="composer-suggestions"]')

  const test = menu.getByRole("button", { name: "/test", exact: true })

  const review = menu.getByRole("button", { name: "/review", exact: true })

  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  await expect(test).toHaveAttribute("data-active", "")

  const box = await review.boundingBox()

  if (!box) throw new Error("Missing review command")

  await input.press("Escape")
  await expect(menu).toHaveCount(0)
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await input.fill("/")
  await expect(test).toHaveAttribute("data-active", "")
  await expect(review).toHaveCSS("background-color", "rgba(0, 0, 0, 0)")

  // Layout changes can deliver pointer events without any actual mouse movement.
  await review.dispatchEvent("pointermove", { movementX: 0, movementY: 0 })
  await expect(test).toHaveAttribute("data-active", "")

  await page.mouse.move(box.x + box.width / 2 + 2, box.y + box.height / 2)
  await expect(review).toHaveAttribute("data-active", "")
  await expect(test).not.toHaveAttribute("data-active")
})

story("grows suggestions while preserving visible timeline context", async ({ mount }) => {
  const component = await mount("vulkara-composer-flow--constrained-command-suggestions")
  const boundary = component.locator('[data-slot="composer-suggestion-boundary-story"]')
  const suggestions = component.locator('[data-component="composer-suggestions"]')

  await expect(suggestions).toHaveCSS("max-height", "164px")
  await expect(suggestions).toHaveCSS("scroll-padding-bottom", "18px")
  await expect.poll(() => suggestions.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true)
  await expect
    .poll(async () => {
      const menu = await suggestions.boundingBox()

      const items = await suggestions.locator("[data-suggestion-id]").evaluateAll((elements) =>
        elements.map((element) => {
          const rect = element.getBoundingClientRect()

          return { top: rect.top, bottom: rect.bottom }
        }),
      )

      if (!menu) return false
      const bottom = menu.y + menu.height

      return items.some((item) => item.top < bottom && item.bottom > bottom)
    })
    .toBe(true)

  await boundary.evaluate((element) => {
    element.style.height = "400px"
  })
  await expect(suggestions).toHaveCSS("max-height", "308px")
})

story("keeps the @ menu and its last results open while the next search is pending", async ({ mount }) => {
  const component = await mount("vulkara-composer-flow--slow-file-search")
  const input = component.getByRole("textbox", { name: "Prompt", exact: true })
  const menu = component.locator('[data-component="composer-suggestions"]')
  const row = (id: string) => menu.locator(`[data-suggestion-id="${id}"]`)
  const pending = (query: string) => component.getByRole("button", { name: `Return files for ${query}`, exact: true })

  await input.pressSequentially("@r")
  await pending("r").click()
  await expect(row("file:r/plan.md")).toBeVisible()
  await expect(row("agent:review")).toHaveAttribute("data-active", "")
  const height = (await menu.boundingBox())!.height

  await input.pressSequentially("e")
  await expect(pending("re")).toBeVisible()
  await expect(row("file:r/plan.md")).toBeVisible()
  expect((await menu.boundingBox())!.height).toBe(height)

  await pending("re").click()
  await expect(row("file:re/plan.md")).toBeVisible()
  await expect(row("file:r/plan.md")).toHaveCount(0)
  await expect(row("agent:review")).toHaveAttribute("data-active", "")

  // Only a settled search with nothing to show empties the menu, and it stays open to say so.
  await input.pressSequentially("z")
  await expect(pending("rez")).toBeVisible()
  await expect(row("file:re/plan.md")).toBeVisible()
  await pending("rez").click()
  await expect(menu.getByText("No matching items", { exact: true })).toBeVisible()
})

story("ignores a detached suggestion boundary", async ({ mount }) => {
  const component = await mount("vulkara-composer-flow--detached-command-suggestion-boundary")
  await expect(component.locator('[data-component="composer-suggestions"]')).toHaveCSS("max-height", "308px")
})

// ThemeProvider writes resolved token values into a <style> block, so toggling data-color-scheme by hand
// leaves every --v2-* variable at its previous value. Switch themes through the theme global instead.
for (const [theme, background] of [
  ["light", "rgb(255, 255, 255)"],
  ["dark", "rgb(36, 36, 36)"],
] as const) {
  story(`raises the docked composer only in dark mode (${theme})`, async ({ mount }) => {
    const component = await mount("vulkara-composer-flow--empty-draft", { globals: { theme } })
    await expect(component.locator('[data-component="composer"]')).toHaveCSS("background-color", background)
  })
}

story("centers add menu shortcuts in a consistent column", async ({ mount, page }) => {
  const component = await mount("vulkara-composer-flow--empty-draft")
  await component.locator('[data-action="composer-attach"]').click()

  const shortcuts = page.locator('[role="menu"] [data-slot="menu-v2-item-shortcut"]')
  await expect(shortcuts).toHaveCount(4)

  const boxes = await shortcuts.evaluateAll((items) =>
    items.map((item) => {
      const box = item.getBoundingClientRect()

      return { width: box.width, center: box.left + box.width / 2 }
    }),
  )

  expect(new Set(boxes.map((box) => box.width)).size).toBe(1)
  expect(new Set(boxes.map((box) => box.center)).size).toBe(1)
})

for (const draft of ["empty-draft", "multiline-draft", "mixed-attachments"]) {
  story(`select all stays inside the composer with ${draft}`, async ({ mount, page }) => {
    const component = await mount(`vulkara-composer-flow--${draft}`)
    const input = component.getByRole("textbox", { name: "Prompt", exact: true })
    const text = await input.textContent()

    for (let count = 0; count < 2; count++) {
      await input.press("ControlOrMeta+a")
      expect(
        await input.evaluate((editor) => {
          const selection = window.getSelection()

          return {
            text: selection?.toString(),
            inside: editor.contains(selection?.anchorNode ?? null) && editor.contains(selection?.focusNode ?? null),
          }
        }),
      ).toEqual({ text, inside: true })
    }

    await page.keyboard.type("Replacement draft")
    await expect(input).toHaveText("Replacement draft")
    await expect(component.getByRole("status")).toHaveText("Ready")

    if (draft === "mixed-attachments") {
      await expect(component.getByAltText("layout.png")).toBeVisible()
      await expect(component.getByAltText("screenshot.png")).toBeVisible()
      await expect(component.getByText("Keep the normal flow flat", { exact: true })).toBeVisible()
    }
  })
}

story.describe("touch attachments", () => {
  story.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

  story("keeps attachment remove buttons visible without hover", async ({ mount, page }) => {
    const component = await mount("vulkara-composer-flow--mixed-attachments")
    expect(await page.evaluate(() => matchMedia("(hover: none)").matches)).toBe(true)

    const remove = component.getByRole("button", { name: "Remove attachment", exact: true })
    await expect(remove).not.toHaveCount(0)

    for (const button of await remove.all()) await expect(button).toHaveCSS("opacity", "1")

    const count = await remove.count()
    await remove.first().tap()
    await expect(remove).toHaveCount(count - 1)
  })
})

story("renders a draft once and supports editing, caret restoration, and failure recovery", async ({ mount, page }) => {
  await page.addInitScript(() => {
    const replace = Element.prototype.replaceChildren
    Element.prototype.replaceChildren = function (this: Element, ...nodes) {
      // The ref can run before data-component is assigned, so count on every target.
      this.setAttribute("data-test-replacements", String(Number(this.getAttribute("data-test-replacements")) + 1))

      return replace.apply(this, nodes)
    }
  })
  const component = await mount("vulkara-composer-flow--failed-submission-restoration")
  const input = component.getByRole("textbox", { name: "Prompt", exact: true })
  await expect(input).toHaveText("Preserve this draft on failure")
  await expect(input).toHaveAttribute("data-test-replacements", "1")

  await input.press("Home")
  await input.press("Shift+ArrowRight")
  await input.pressSequentially("XY")
  await expect(input).toHaveText("XYreserve this draft on failure")
  await expect(input).toHaveAttribute("data-test-replacements", "1")

  // Closing the model picker restores the controller's saved caret through its editor ref.
  await component.locator('[data-action="composer-model"]').click()
  await page
    .getByRole("dialog", { name: "Select model", exact: true })
    .getByRole("combobox", { name: "Search models", exact: true })
    .press("Escape")
  await expect(input).toBeFocused()
  await input.pressSequentially("!")
  await expect(input).toHaveText("XY!reserve this draft on failure")
  await component.getByRole("button", { name: "Send", exact: true }).click()
  await expect(component.getByRole("status")).toHaveText("Submission failed; draft restored")
  await expect(input).toHaveText("Preserve this draft on failure")
})

story("shows thinking on composer hover or when a non-default variant is selected", async ({ mount, page }) => {
  const component = await mount("vulkara-composer-flow--model-and-variant")
  const composer = component.locator('[data-component="composer"]')
  const input = composer.getByRole("textbox", { name: "Prompt", exact: true })
  const control = composer.getByRole("button", { name: "Choose model variant" })

  await component.getByRole("status").click()
  await page.mouse.move(0, 0)
  await expect(control).toHaveText("balanced")
  await expect(control).toHaveCSS("opacity", "1")

  await control.click()
  await page.getByRole("menuitemradio", { name: "default", exact: true }).click()
  await component.getByRole("status").click()
  await expect(control).toHaveText("default")
  await expect(control).toHaveCSS("opacity", "0")
  await expect(control).toHaveCSS("pointer-events", "none")

  await input.hover()
  await expect(control).toHaveCSS("opacity", "1")
  await expect(control).toHaveCSS("pointer-events", "auto")
  await input.click()
  await page.mouse.move(0, 0)
  await expect(input).toBeFocused()
  await expect(control).toHaveCSS("opacity", "0")

  await input.hover()
  await control.click()
  const high = page.getByRole("menuitemradio", { name: "high" })
  await expect(high).toBeVisible()
  await page.mouse.move(0, 0)
  await expect(control).toHaveAttribute("aria-expanded", "true")
  await expect(control).toHaveCSS("opacity", "1")
  await expect(high).toBeVisible()
  await high.click()
  await component.getByRole("status").click()
  await expect(control).toHaveText("high")
  await expect(control).toHaveCSS("opacity", "1")

  await control.click()
  await page.getByRole("menuitemradio", { name: "default", exact: true }).click()
  await component.getByRole("status").click()
  await expect(control).toHaveCSS("opacity", "0")
})

story("keeps default thinking accessible by keyboard without composer hover", async ({ mount, page }) => {
  const component = await mount("vulkara-composer-flow--model-and-variant")
  const input = component.getByRole("textbox", { name: "Prompt", exact: true })
  const control = component.getByRole("button", { name: "Choose model variant" })

  await control.click()
  await page.getByRole("menuitemradio", { name: "default", exact: true }).click()
  await input.click()
  await page.mouse.move(0, 0)
  await expect(control).toHaveCSS("opacity", "0")

  // Tab through Add, Agent, and Model to the visually hidden thinking trigger.
  for (let count = 0; count < 4; count++) await page.keyboard.press("Tab")
  await expect(control).toBeFocused()
  await expect(control).toHaveCSS("opacity", "1")
  await page.keyboard.press("Enter")
  await expect(control).toHaveAttribute("aria-expanded", "true")
  await expect(page.getByRole("menuitemradio", { name: "default", exact: true })).toBeFocused()
  await expect(control).toHaveCSS("opacity", "1")
  await page.keyboard.press("Escape")
  await expect(control).toHaveAttribute("aria-expanded", "false")
  await expect(control).toBeFocused()
  await expect(control).toHaveCSS("opacity", "1")
  await page.keyboard.press("Enter")
  await expect(page.getByRole("menuitemradio", { name: "default", exact: true })).toBeFocused()
  await page.keyboard.press("End")
  await expect(page.getByRole("menuitemradio", { name: "high", exact: true })).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(control).toHaveText("high")
  await expect(control).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(page.getByRole("menuitemradio", { name: "default", exact: true })).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(control).toHaveText("default")
  await expect(control).toBeFocused()
  await expect(control).toHaveCSS("opacity", "1")
  await page.keyboard.press("Tab")
  await expect(control).not.toBeFocused()
  await expect(control).toHaveCSS("opacity", "0")
})

story.describe("mobile variant drawer", () => {
  story.use({ viewport: { width: 360, height: 720 } })

  // Guards patches/@corvu%2Fdrawer@0.2.4.patch. The drawer starts its opening transition two frames after it opens.
  // Dismissing it before then used to slide it open anyway, and dismissing it in that frame left it closing off screen
  // for good, holding focus and disabling pointer input on the page. Playwright input cannot target those frames, so
  // the page dismisses it.
  for (const moment of ["before", "as"] as const) {
    story(`closes and restores focus when dismissed ${moment} it starts opening`, async ({ mount, page }) => {
      const component = await mount("vulkara-composer-flow--model-and-variant")
      const variant = component.getByRole("button", { name: "Choose model variant" })
      const drawer = page.getByRole("dialog", { name: "Choose model variant", exact: true })
      const high = drawer.getByRole("button", { name: "high", exact: true })

      // Load the lazy drawer first so the dismissal below races only the drawer's own transition.
      await variant.click()
      await expect(high).toBeInViewport()
      const content = await drawer.elementHandle()

      if (!content) throw new Error("Missing variant drawer")
      await page.keyboard.press("Escape")
      await expect(drawer).toBeHidden()
      await expect(variant).toBeFocused()

      await variant.evaluate(
        (trigger: HTMLElement, race) =>
          new Promise<void>((resolve) => {
            const dismiss = () => {
              document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))
              resolve()
            }

            // Mutation records arrive before the browser renders the opening transition's first frame.
            const observer = new MutationObserver(() => {
              if (!race.content.hasAttribute("data-opening")) return
              observer.disconnect()
              dismiss()
            })

            if (race.moment === "as") observer.observe(race.content, { attributeFilter: ["data-opening"] })
            trigger.click()

            if (race.moment === "before") dismiss()
          }),
        { content, moment },
      )
      await expect(drawer).toBeHidden()
      await expect(variant).toBeFocused()
      await expect(page.locator("body")).not.toHaveCSS("pointer-events", "none")

      await variant.click()
      await expect(high).toBeInViewport()
    })
  }
})

// Typing a fence line used to expand it as soon as the third tick landed, which swallowed the
// language tag and split a longer nested run. Completion now waits for the line to be committed.
async function typeFenceLines(input: Locator, page: Page, lines: string[]) {
  await input.click()

  for (const [index, line] of lines.entries()) {
    await page.keyboard.type(line)

    if (index >= lines.length - 1) continue

    await page.keyboard.press("Shift+Enter")
    // Let the idle render rebuild its decoration between lines, as it does for a real typist.
    await page.waitForTimeout(200)
  }
}

for (const fence of ["```js", "```"]) {
  story(`keeps an unclosed ${fence} as plain text until a closing fence arrives`, async ({ mount, page }) => {
    const component = await mount("vulkara-composer-flow--empty-draft")
    const input = component.getByRole("textbox", { name: "Prompt", exact: true })
    await input.click()
    await page.keyboard.type(fence)
    await page.keyboard.press("Shift+Enter")
    await page.waitForTimeout(300)
    await expect(input.locator("[data-md-code-block]")).toHaveCount(0)
    await expect(input.locator("[data-md-marker-block]")).toHaveCount(0)

    await page.keyboard.type("hello")
    await page.keyboard.press("Shift+Enter")
    await page.keyboard.type("```")
    await page.waitForTimeout(300)

    await expect(input.locator("[data-md-code-block]")).toHaveCount(1)
    await expect(input.locator("[data-md-code-block]")).toContainText("hello")
  })
}

story("keeps a language tag and a second fenced block intact while typing", async ({ mount, page }) => {
  const component = await mount("vulkara-composer-flow--empty-draft")
  const input = component.getByRole("textbox", { name: "Prompt", exact: true })
  await typeFenceLines(input, page, ["```js", "a", "```", "", "hello", "", "```ts", "b", "```"])

  await expect(input).toHaveText("```js\na\n```\n\nhello\n\n```ts\nb\n```")
  await expect(input.locator("[data-md-code-block]")).toHaveCount(2)
})

story("keeps a longer nested fence intact while typing", async ({ mount, page }) => {
  const component = await mount("vulkara-composer-flow--empty-draft")
  const input = component.getByRole("textbox", { name: "Prompt", exact: true })
  await typeFenceLines(input, page, ["````md", "```js", "const a = 1", "```", "````"])

  await expect(input).toHaveText("````md\n```js\nconst a = 1\n```\n````")
  await expect(input.locator("[data-md-code-block]")).toHaveCount(1)
  await expect(input.locator("[data-md-code-block]")).toHaveText("```js\nconst a = 1\n```")
})

story("keeps a shorter fence line visible inside a longer closed fence", async ({ mount, page }) => {
  const component = await mount("vulkara-composer-flow--empty-draft")
  const input = component.getByRole("textbox", { name: "Prompt", exact: true })
  await typeFenceLines(input, page, ["````md", "```js", "x"])
  await page.keyboard.press("Shift+Enter")
  await page.waitForTimeout(300)
  // A three-tick run cannot close a four-tick fence, so this line is body text. Treating it as the
  // closing fence hid the whole line, and the character typed after it never showed up.
  await page.keyboard.type("```")
  await page.waitForTimeout(400)
  await page.keyboard.type("y")
  await page.keyboard.press("Shift+Enter")
  await page.keyboard.type("````")
  await page.waitForTimeout(300)

  const block = input.locator("[data-md-code-block]")
  await expect(block).toHaveCount(1)
  await expect(block).toContainText("```js")
  await expect(block).toContainText("```y")
})

story("keeps a lone run of ticks visible while typing", async ({ mount, page }) => {
  const component = await mount("vulkara-composer-flow--empty-draft")
  const input = component.getByRole("textbox", { name: "Prompt", exact: true })
  await input.click()

  for (const char of ["`", "`", "`", "`"]) {
    await page.keyboard.type(char)
    // The tick renders on the next frame: that is where the run used to collapse into a hidden marker.
    await page.waitForTimeout(150)
  }

  await expect(input).toHaveText("````")
  await expect(input.locator("[data-md-marker-block]")).toHaveCount(0)
})

story("keeps the caret visible after closing inline code", async ({ mount, page }) => {
  const component = await mount("vulkara-composer-flow--empty-draft")
  const input = component.getByRole("textbox", { name: "Prompt", exact: true })
  await input.click()
  await page.keyboard.type("`a`")
  // The closing tick renders as a hidden marker; a caret restored inside it has no line box.
  await page.waitForTimeout(300)

  const caret = await input.evaluate(() => {
    const selection = window.getSelection()
    const range = selection?.rangeCount ? selection.getRangeAt(0) : undefined
    const node = selection?.anchorNode
    const element = node instanceof Element ? node : node?.parentElement

    return {
      height: range?.getBoundingClientRect().height ?? 0,
      marker: !!element?.closest("[data-md-marker]"),
    }
  })

  expect(caret.marker).toBe(false)
  expect(caret.height).toBeGreaterThan(0)

  // Forward-deleting the placeholder after the chip must not leave the caret without a line box.
  await page.keyboard.press("Delete")
  await page.waitForTimeout(200)
  expect(
    await input.evaluate(() => {
      const selection = window.getSelection()

      return selection?.rangeCount ? selection.getRangeAt(0).getBoundingClientRect().height : 0
    }),
  ).toBeGreaterThan(0)
})

story("paints the draft's inline and fenced code on the answer's shared surface", async ({ mount, page }) => {
  const component = await mount("vulkara-composer-flow--empty-draft")
  const input = component.getByRole("textbox", { name: "Prompt", exact: true })
  await typeFenceLines(input, page, ["`value`", "", "```ts", "const a = 1", "```"])
  await page.waitForTimeout(300)

  const inline = await input.locator("[data-md-code]").evaluate((element) => {
    const style = getComputedStyle(element)

    return { background: style.backgroundColor, radius: style.borderRadius, weight: style.fontWeight }
  })

  expect(inline).toEqual({ background: "rgb(233, 234, 234)", radius: "4px", weight: "400" })

  const block = await input.locator("[data-md-code-block]").evaluate((element) => {
    const style = getComputedStyle(element)

    return { background: style.backgroundColor, radius: style.borderRadius, weight: style.fontWeight }
  })

  expect(block).toEqual({ background: "rgb(233, 234, 234)", radius: "8px", weight: "400" })
})

story("shows markdown emphasis as the characters the user typed", async ({ mount, page }) => {
  const component = await mount("vulkara-composer-flow--empty-draft")
  const input = component.getByRole("textbox", { name: "Prompt", exact: true })
  await input.click()
  await page.keyboard.type("**bold** and # heading and [link](https://example.com)")
  await page.waitForTimeout(300)

  await expect(input).toHaveText("**bold** and # heading and [link](https://example.com)")
  await expect(input.locator("strong, em, h1, a, [data-md-em]")).toHaveCount(0)
  expect(await input.evaluate((element) => getComputedStyle(element).fontWeight)).toBe("400")
})

story("renders a single-backtick span as inline code", async ({ mount, page }) => {
  const component = await mount("vulkara-composer-flow--empty-draft")
  const input = component.getByRole("textbox", { name: "Prompt", exact: true })
  await input.click()
  await page.keyboard.type("`value`")
  await page.waitForTimeout(300)

  await expect(input).toHaveText("`value`")
  await expect(input.locator("[data-md-code]")).toHaveText("value")
  await expect(input.locator("[data-md-marker]")).toHaveCount(2)
})

story("renders a triple-backtick fence as a block", async ({ mount, page }) => {
  const component = await mount("vulkara-composer-flow--empty-draft")
  const input = component.getByRole("textbox", { name: "Prompt", exact: true })
  await typeFenceLines(input, page, ["```ts", "const a = 1", "```"])
  await page.waitForTimeout(300)

  await expect(input).toHaveText("```ts\nconst a = 1\n```")
  await expect(input.locator("[data-md-code-block]")).toHaveText("const a = 1")
  await expect(input.locator("[data-md-code-block]")).toHaveCount(1)
})

story("keeps the caret after an inline chip while typing continues", async ({ mount, page }) => {
  const component = await mount("vulkara-composer-flow--empty-draft")
  const input = component.getByRole("textbox", { name: "Prompt", exact: true })
  await input.click()
  await page.keyboard.type("`a`")
  await page.waitForTimeout(300)
  await page.keyboard.type("c")

  await expect(input).toHaveText("`a`c")
  expect(
    await input.evaluate((element) => {
      const selection = window.getSelection()
      const range = selection?.rangeCount ? selection.getRangeAt(0) : undefined

      if (!range) return undefined

      const before = range.cloneRange()
      before.selectNodeContents(element)
      before.setEnd(range.endContainer, range.endOffset)

      return before.toString().length
    }),
  ).toBe(4)
})

story("keeps a lone fence as plain text without inserting a closing fence", async ({ mount, page }) => {
  const component = await mount("vulkara-composer-flow--empty-draft")
  const input = component.getByRole("textbox", { name: "Prompt", exact: true })
  await typeFenceLines(input, page, ["```", "code"])

  await expect(input).toHaveText("```\ncode")
  await expect(input.locator("[data-md-code-block]")).toHaveCount(0)
  await expect(input.locator("[data-md-marker-block]")).toHaveCount(0)
})

story("keeps a committed fence line plain when the caret leaves it", async ({ mount, page }) => {
  const component = await mount("vulkara-composer-flow--empty-draft")
  const input = component.getByRole("textbox", { name: "Prompt", exact: true })
  await input.click()
  await page.keyboard.type("aaa")
  await page.keyboard.press("Shift+Enter")
  await page.keyboard.type("```")
  await page.keyboard.press("Shift+Enter")
  await page.waitForTimeout(300)
  await input.evaluate((element) => {
    const text = element.firstChild

    if (!(text instanceof Text)) return

    element.focus()
    const range = document.createRange()
    range.setStart(text, 0)
    range.collapse(true)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  })
  await page.keyboard.press("Shift+Enter")
  await page.waitForTimeout(300)

  await expect(input.locator("[data-md-code-block]")).toHaveCount(0)
  await expect(input.locator("[data-md-marker-block]")).toHaveCount(0)
  await expect(input).toContainText("aaa")
})

const syntaxHighlightCases: [language: string, code: string, token: string, highlighted: string][] = [
  ["js", "const a = 1 // hi", "keyword", "const "],
  ["bash", "echo hi # comment", "primitive", "echo "],
]

for (const [language, code, token, highlighted] of syntaxHighlightCases) {
  story(`highlights a fenced ${language} block by its language`, async ({ mount, page }) => {
    const component = await mount("vulkara-composer-flow--empty-draft")
    const input = component.getByRole("textbox", { name: "Prompt", exact: true })
    await typeFenceLines(input, page, [`\`\`\`${language}`, code, "```"])
    await page.waitForTimeout(300)

    expect(
      await input.evaluate(
        (_element, { name }) => {
          const highlight = CSS.highlights?.get(name)

          if (!highlight) return undefined
          const parts: string[] = []

          for (const range of highlight) parts.push(range.toString())

          return parts.join("")
        },
        { name: `composer-md-syntax-${token}` },
      ),
    ).toBe(highlighted)
  })
}

story("deletes an empty fenced block on backspace", async ({ mount, page }) => {
  const component = await mount("vulkara-composer-flow--empty-draft")
  const input = component.getByRole("textbox", { name: "Prompt", exact: true })
  await input.click()
  await page.keyboard.type("```js")
  await page.keyboard.press("Shift+Enter")
  await page.waitForTimeout(300)
  await page.keyboard.type("```")
  await page.waitForTimeout(300)
  await expect(input.locator("[data-md-code-block]")).toHaveCount(1)

  await page.keyboard.press("Backspace")
  await expect(input).toHaveText("")
  await expect(input.locator("[data-md-code-block]")).toHaveCount(0)
})

story("edits whitespace inside a fenced block before deleting the block", async ({ mount, page }) => {
  const component = await mount("vulkara-composer-flow--empty-draft")
  const input = component.getByRole("textbox", { name: "Prompt", exact: true })
  await typeFenceLines(input, page, ["```js", " ", "```"])
  await page.waitForTimeout(300)
  const block = input.locator("[data-md-code-block]")
  await expect(block).toHaveCount(1)

  await block.click()
  await page.keyboard.press("End")
  await page.keyboard.press("Backspace")
  await page.waitForTimeout(300)
  await expect(block).toHaveCount(1)
  await expect(block).toHaveText("")

  await page.keyboard.press("Backspace")
  await expect(input.locator("[data-md-code-block]")).toHaveCount(0)
})

const selectAllDeletes: [string, string[]][] = [
  ["plain text", ["hello"]],
  ["a fenced block", ["```js", "const a = 1", "```", "tail"]],
]

for (const [label, lines] of selectAllDeletes) {
  story(`undoes a select-all delete of ${label}`, async ({ mount, page }) => {
    const component = await mount("vulkara-composer-flow--empty-draft")
    const input = component.getByRole("textbox", { name: "Prompt", exact: true })
    await typeFenceLines(input, page, lines)
    await page.waitForTimeout(300)

    await page.keyboard.press("Control+a")
    await page.keyboard.press("Backspace")
    await expect(input).toHaveText("")

    await page.keyboard.press("Control+z")
    await expect(input).toHaveText(lines.join("\n"))
  })
}

story("keeps shift+enter inside a fenced block", async ({ mount, page }) => {
  const component = await mount("vulkara-composer-flow--empty-draft")
  const input = component.getByRole("textbox", { name: "Prompt", exact: true })
  await typeFenceLines(input, page, ["```js", "const a = 1", "```"])
  await page.waitForTimeout(300)

  const block = input.locator("[data-md-code-block]")
  await block.click()
  await page.keyboard.press("End")
  await page.keyboard.press("Shift+Enter")
  await page.keyboard.type("const b = 2")
  await page.waitForTimeout(300)
  await expect(block).toHaveCount(1)
  await expect(block).toContainText("const a = 1")
  await expect(block).toContainText("const b = 2")
  expect(
    await input.evaluate((element) => {
      const selection = window.getSelection()
      const current = element.querySelector("[data-md-code-block]")

      return !!selection?.anchorNode && !!current?.contains(selection.anchorNode)
    }),
  ).toBe(true)
})

story("keeps the caret visible when moving left of a leading inline chip", async ({ mount, page }) => {
  const component = await mount("vulkara-composer-flow--empty-draft")
  const input = component.getByRole("textbox", { name: "Prompt", exact: true })
  await input.click()
  await page.keyboard.type("`a`")
  await page.waitForTimeout(300)

  for (const _ of [1, 2, 3]) {
    await page.keyboard.press("ArrowLeft")
    expect(
      await input.evaluate(() => {
        const selection = window.getSelection()

        return selection?.rangeCount ? selection.getRangeAt(0).getBoundingClientRect().height : 0
      }),
    ).toBeGreaterThan(0)
  }

  await expect(input.locator("[data-md-code]")).toHaveText("a")
  await page.keyboard.type("x")
  await expect(input).toHaveText("x`a`")
})

story("moves the caret into a block formed around existing content", async ({ mount, page }) => {
  const component = await mount("vulkara-composer-flow--empty-draft")
  const input = component.getByRole("textbox", { name: "Prompt", exact: true })
  await input.click()
  await page.keyboard.type("aaa")
  await page.keyboard.press("Shift+Enter")
  await page.keyboard.type("```")
  await page.waitForTimeout(300)
  await input.evaluate((element) => {
    element.textContent = "```\naaa\n```"
    element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "```\naaa\n```" }))
    element.focus()
    const first = element.firstChild

    if (!(first instanceof Text)) return

    const range = document.createRange()
    range.setStart(first, 3)
    range.collapse(true)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  })
  await page.waitForTimeout(350)

  const block = input.locator("[data-md-code-block]")
  await expect(block).toHaveText("aaa")
  expect(
    await input.evaluate((element) => {
      const selection = window.getSelection()
      const current = element.querySelector("[data-md-code-block]")

      if (!selection?.anchorNode || !current?.contains(selection.anchorNode)) return false

      const range = selection.getRangeAt(0).cloneRange()
      range.selectNodeContents(current)
      range.setEnd(selection.anchorNode, selection.anchorOffset)

      return range.toString()
    }),
  ).toBe("aaa")
})

story("keeps a rendered inline chip frozen when a tick is typed before it", async ({ mount, page }) => {
  const component = await mount("vulkara-composer-flow--empty-draft")
  const input = component.getByRole("textbox", { name: "Prompt", exact: true })
  await input.click()
  await page.keyboard.type("`code`")
  await page.waitForTimeout(300)
  await page.keyboard.press("Home")
  await page.keyboard.type("`")
  await page.waitForTimeout(300)

  await expect(input.locator("[data-md-code]")).toHaveCount(1)
  await expect(input.locator("[data-md-code]")).toHaveText("code")
  await expect(input).toHaveText("``code`")
})

story("keeps a rendered inline chip frozen when code is pasted after it", async ({ mount, page }) => {
  const component = await mount("vulkara-composer-flow--empty-draft")
  const input = component.getByRole("textbox", { name: "Prompt", exact: true })
  await input.click()
  await page.keyboard.type("`a`")
  await page.waitForTimeout(300)
  await input.evaluate((element) => {
    const data = new DataTransfer()
    data.setData("text/plain", "`b`")
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }))
  })
  await page.waitForTimeout(300)

  await expect(input.locator("[data-md-code]")).toHaveCount(2)
  await expect(input.locator("[data-md-code]").first()).toHaveText("a")
  await expect(input.locator("[data-md-code]").last()).toHaveText("b")
})

story("keeps a rendered block frozen when a closing fence is typed inside it", async ({ mount, page }) => {
  const component = await mount("vulkara-composer-flow--empty-draft")
  const input = component.getByRole("textbox", { name: "Prompt", exact: true })
  await typeFenceLines(input, page, ["```js", "a", "```"])
  await page.waitForTimeout(300)

  await input.locator("[data-md-code-block]").click()
  await page.keyboard.press("End")
  await page.keyboard.press("Shift+Enter")
  await page.keyboard.type("b")
  await page.keyboard.press("Shift+Enter")
  await page.keyboard.type("```")
  await page.waitForTimeout(400)

  await expect(input.locator("[data-md-code-block]")).toHaveCount(1)
  await expect(input.locator("[data-md-code-block]")).toContainText("```")
  await expect(input.locator("[data-md-marker-block]")).toHaveCount(2)
})

story("exits a closed fenced block downward and types below it", async ({ mount, page }) => {
  const component = await mount("vulkara-composer-flow--empty-draft")
  const input = component.getByRole("textbox", { name: "Prompt", exact: true })
  await typeFenceLines(input, page, ["```js", "const a = 1", "```"])
  await page.waitForTimeout(300)

  await page.keyboard.press("ArrowDown")
  await page.keyboard.type("tail")

  await expect(input.locator("[data-md-code-block]")).toHaveText("const a = 1")
  await expect(input).toHaveText("```js\nconst a = 1\n```\ntail")
})

story("keeps the caret visible in an empty block and after a closing fence", async ({ mount, page }) => {
  const component = await mount("vulkara-composer-flow--empty-draft")
  const input = component.getByRole("textbox", { name: "Prompt", exact: true })
  await input.click()

  const caretHeight = () =>
    input.evaluate(() => {
      const selection = window.getSelection()

      return selection?.rangeCount ? selection.getRangeAt(0).getBoundingClientRect().height : 0
    })

  await page.keyboard.type("```js")
  await page.keyboard.press("Shift+Enter")
  await page.waitForTimeout(300)
  expect(await caretHeight()).toBeGreaterThan(0)

  await page.keyboard.type("code")
  await page.keyboard.press("Shift+Enter")
  await page.keyboard.type("```")
  await page.waitForTimeout(300)
  await expect(input.locator("[data-md-code-block]")).toHaveText("code")
  expect(await caretHeight()).toBeGreaterThan(0)
})
