// The composer with a lot in it: a 44,000-character saved draft, and a long prompt history with screenshots. At
// 1440×900.
import { bench, web } from "@hona/strobe"
import { fixture, mockStressTimeline } from "../e2e/utils/session-fixture"
import { countDraftEncodes, draftEnd, mockLargeDraft, recalled, seedHistory } from "./fixtures/composer"
import { installProjects } from "./fixtures/home"
import { cached } from "./fixtures/mock"
import { mockTimelineSession, timeline } from "./fixtures/timeline"

const composer = '[data-component="composer-editor"]'

// A few keys from an empty composer, so every run starts with the first key that changes the editor.
const opening = "Hello"

const newSession = '[data-component="new-session"] [data-component="composer-editor"][contenteditable="true"]'

const typed = " Keep the existing error handling and add coverage."

export default bench({
  targets: {
    web: web({
      expect: { title: "Vulkara" },
      viewport: { width: 1440, height: 900 },
      async prepare({ case: name, playwright, mock, url }) {
        const server = new URL(url).origin
        const page = cached(playwright.page, mock)

        if (name.includes("transcript"))
          return mockTimelineSession(page, { server, historyTurns: 120 })

        if (!name.includes("history")) {
          await countDraftEncodes(page)

          return mockLargeDraft(page, server)
        }

        await seedHistory(page, server)
        await mockStressTimeline(page, { server })
        await installProjects(page, [fixture.directory])

        return { path: "/" }
      },
      url: ({ prepared }) => prepared.path,
    }),
  },

  async setup({ case: name, page }) {
    if (name.includes("transcript")) {
      await page.waitFor(timeline, { timeout: 60_000 })
      await page.waitFor(composer)
      await page.click(composer)
      await page.idle()

      return
    }

    if (name.includes("history")) {
      await page.waitFor('[data-action="home-new-session"]', { timeout: 60_000 })
      await page.idle()

      return
    }

    // The caret at the end of the large draft.
    await page.waitFor(composer, { text: draftEnd, timeout: 60_000 })
    await page.click(composer)
    await page.press("ControlOrMeta+End")
    await page.idle()
  },

  cases: {
    // The same keystrokes on 120 turns of history instead of a large draft. The first key mutates the editor, the
    // send button and the placeholder, and every ancestor selector re-evaluates: a cost that grows with the
    // transcript here is the composer's style invalidation reaching the whole page.
    "type into a long transcript": {
      primary: "main.work",
      metrics: ["interaction.p95"],
      async run({ page }) {
        await page.type(composer, opening, { delay: 50 })
        await page.idle()
      },
      async reset({ page }) {
        for (let step = 0; step < opening.length; step++) await page.press("Backspace")
        await page.idle()
      },
    },

    // Each keystroke changes the draft and saves it; `count.draft.encode` is how many times the draft was encoded.
    "type in a large draft": {
      primary: "main.work",
      metrics: ["interaction.p95", "count.draft.encode"],
      async run({ page }) {
        await page.type(composer, typed, { delay: 50 })
        await page.idle()
      },
      async reset({ page }) {
        for (let step = 0; step < typed.length; step++) await page.press("Backspace")
        await page.idle()
      },
    },

    // Twenty caret moves: each saves the caret position, not the text.
    "move the cursor in a large draft": {
      primary: "main.work",
      metrics: ["interaction.p95", "count.draft.encode"],
      async run({ page }) {
        for (let step = 0; step < 20; step++) await page.press("ArrowLeft", { until: "frame" })
        await page.idle()
      },
      async reset({ page }) {
        await page.press("ControlOrMeta+End")
        await page.idle()
      },
    },

    // A new session's composer loads the history (counted: the run waits until the page settles), then ArrowUp
    // recalls the newest prompt and its screenshot.
    "recall a prompt from history": {
      primary: "main.work",
      metrics: ["run.duration"],
      async run({ page }) {
        await page.click('[data-action="home-new-session"]', { until: newSession })
        await page.idle()
        await page.press("ArrowUp")
        await page.waitFor(newSession, { text: recalled })
        await page.idle()
      },
      async reset({ page }) {
        await page.goto("/", { until: '[data-action="home-new-session"]', timeout: 60_000 })
        await page.idle()
      },
    },
  },
})
