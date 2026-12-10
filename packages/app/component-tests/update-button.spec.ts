import { expect, sourceURL, story } from "../../stories/playwright/story"

const fixture = sourceURL(new URL("./update-button.fixture.tsx", import.meta.url))

// Any story loads the app runtime; the fixture mounts the real rail control beside it.
story.beforeEach(async ({ mount, page }) => {
  await mount("ui-line-comment--editor")

  // Load the fixture before the test mounts it: Vite must not reload the page to optimize its dependencies mid-fixture.
  for (let attempt = 0; ; attempt++) {
    try {
      await page.evaluate((url) => import(url), fixture)

      return
    } catch (error) {
      if (attempt >= 2) throw error

      await page.waitForLoadState("networkidle")
    }
  }
})

story("appears when a release exists and fills its ring while downloading", async ({ page }) => {
  const result = await page.evaluate(async (fixture) => {
    const { mountUpdateButton } = await import(fixture)

    const frame = () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))

    const mounted = mountUpdateButton({
      check: async () => ({ status: "available", version: "3.7.0" }),
      download: async () => ({ status: "downloading", version: "3.7.0", percent: 42 }),
      open: async () => true,
    })

    // SAFETY: mountUpdateButton builds its host with document.createElement("div").
    const host = mounted.host as HTMLDivElement
    const button = () => host.querySelector<HTMLElement>("[data-slot=replica-update]")

    const wait = async (predicate: () => boolean) => {
      for (let attempt = 0; attempt < 60 && !predicate(); attempt++) await frame()
    }

    await wait(() => button() !== null)

    const available = {
      state: button()?.dataset.state,
      label: button()?.getAttribute("aria-label") ?? "",
    }

    button()?.click()
    await wait(() => button()?.dataset.state === "downloading")

    const downloading = {
      state: button()?.dataset.state,
      percent: button()?.textContent?.trim() ?? "",
      offset: host.querySelector("circle[stroke-dashoffset]")?.getAttribute("stroke-dashoffset") ?? "",
    }

    mounted.unmount()

    return { available, downloading }
  }, fixture)

  expect(result.available.state).toBe("available")
  expect(result.available.label).toContain("3.7.0")
  expect(result.downloading.state).toBe("downloading")
  expect(result.downloading.percent).toBe("42")
  // The ring is drawn by the remaining arc, so 42% leaves 58 of the 100 path units.
  expect(result.downloading.offset).toBe("58")
})

story("hands a finished download to the installer and stays clickable afterwards", async ({ page }) => {
  const result = await page.evaluate(async (fixture) => {
    const { mountUpdateButton } = await import(fixture)

    const frame = () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))

    let opened = 0

    const mounted = mountUpdateButton({
      check: async () => ({ status: "available", version: "3.7.0" }),
      download: async () => ({ status: "ready", version: "3.7.0", percent: 100 }),
      open: async () => {
        opened += 1

        return true
      },
    })

    // SAFETY: mountUpdateButton builds its host with document.createElement("div").
    const host = mounted.host as HTMLDivElement
    const button = () => host.querySelector<HTMLElement>("[data-slot=replica-update]")

    const wait = async (predicate: () => boolean) => {
      for (let attempt = 0; attempt < 60 && !predicate(); attempt++) await frame()
    }

    await wait(() => button() !== null)
    button()?.click()
    await wait(() => button()?.dataset.state === "ready")

    const afterDownload = {
      state: host.querySelector<HTMLElement>("[data-slot=replica-update]")?.dataset.state,
      opened,
    }

    // A dismissed installer is reopened by clicking the control again.
    button()?.click()
    await frame()

    const afterReopen = { opened }
    mounted.unmount()

    return { afterDownload, afterReopen }
  }, fixture)

  expect(result.afterDownload.state).toBe("ready")
  expect(result.afterDownload.opened).toBe(1)
  expect(result.afterReopen.opened).toBe(2)
})

story("stays out of the way when nothing is newer", async ({ page }) => {
  const result = await page.evaluate(async (fixture) => {
    const { mountUpdateButton } = await import(fixture)

    const frame = () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))

    const mounted = mountUpdateButton({
      check: async () => ({ status: "idle" }),
      download: async () => ({ status: "idle" }),
      open: async () => false,
    })

    // SAFETY: mountUpdateButton builds its host with document.createElement("div").
    const host = mounted.host as HTMLDivElement

    for (let attempt = 0; attempt < 10; attempt++) await frame()
    const rendered = host.querySelector("[data-slot=replica-update]") !== null

    mounted.unmount()

    return { rendered }
  }, fixture)

  expect(result.rendered).toBe(false)
})
