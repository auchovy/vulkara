import { expect, test } from "@playwright/test"
import { sessionHref, T0 } from "../utils/app"
import { mockWorkspace, newSessionLocation } from "../utils/workspace"

test.use({ serviceWorkers: "block" })

const selectors = [
  '[data-ui="window-titlebar"]',
  '[data-ui="titlebar-left"]',
  '[data-ui="titlebar-main"]',
  '[data-ui="primary-rail"]',
  '[data-ui="navigation-sidebar"]',
  '[data-ui="sidebar-header"]',
  '[data-ui="sidebar-row"]',
  '[data-ui="main-workspace"]',
]

test("replica v6 geometry", async ({ page }) => {
  await page.setViewportSize({ width: 1536, height: 960 })
  await mockWorkspace(page, {
    name: "ReplicaV6",
    sessions: [
      { id: "ses_replica_v6", title: "选择本地 Ollama 模型" },
      { id: "ses_replica_v6_b", title: "梳理 Electron 对话展示流程" },
      { id: "ses_replica_v6_c", title: "评估 Electron 应用逆向可行性" },
      {
        id: "ses_replica_v6_failed",
        title: "失败的会话",
        outcome: "failed",
        time: { created: T0, updated: T0 + 2_000, idle: T0 + 2_000 },
      },
    ],
    seed: { locale: "zh" },
  })
  await page.goto(sessionHref("ses_replica_v6"))
  await page.waitForSelector('[data-ui="window-titlebar"]', { timeout: 15_000 })
  await page.waitForSelector('[data-component="composer-editor"]', { timeout: 15_000 })
  await page.waitForTimeout(1_000)

  const metrics = await page.evaluate((list) => {
    const round = (value: number) => Math.round(value * 10) / 10

    return list.map((selector) => {
      const element = document.querySelector(selector)

      if (!element) return { selector, found: false }
      const rect = element.getBoundingClientRect()
      const style = getComputedStyle(element)

      return {
        selector,
        found: true,
        x: round(rect.x),
        y: round(rect.y),
        width: round(rect.width),
        height: round(rect.height),
        fontSize: style.fontSize,
        fontWeight: style.fontWeight,
        lineHeight: style.lineHeight,
        borderRadius: style.borderRadius,
        background: style.backgroundColor,
      }
    })
  }, selectors)

  const extra = await page.evaluate(() => {
    const round = (value: number) => Math.round(value * 10) / 10

    const box = (element: Element | null | undefined) => {
      if (!element) return null
      const rect = element.getBoundingClientRect()

      return { x: round(rect.x), y: round(rect.y), width: round(rect.width), height: round(rect.height) }
    }

    const title = document.querySelector('[data-ui="titlebar-title"]')
    const dock = document.querySelector('[data-component="session-composer-dock"]')
    const editor = document.querySelector('[data-component="composer-editor"]')
    const newChat = document.querySelector('[data-slot="replica-new-chat"]')
    const titlebar = document.querySelector('[data-ui="window-titlebar"]')
    const sidebar = document.querySelector('[data-ui="navigation-sidebar"]')

    return {
      viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
      titleText: title?.textContent,
      url: location.href,
      composerDock: box(dock),
      composerEditor: box(editor),
      newChat: box(newChat),
      titlebarFont: titlebar ? getComputedStyle(titlebar).fontFamily : null,
      sidebarFont: sidebar ? getComputedStyle(sidebar).fontFamily : null,
    }
  })

  const sidebar = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-ui="sidebar-row"]')].slice(0, 3)
    const failed = [...document.querySelectorAll('[data-ui="sidebar-row"]')].find((row) =>
      row.textContent?.includes("失败的会话"),
    )
    const dot = failed?.querySelector("span.rounded-full")

    return {
      text: document.querySelector('[data-ui="navigation-sidebar"]')?.textContent ?? "",
      rows: rows.map((row) => {
        const rect = row.getBoundingClientRect()

        return {
          y: Math.round(rect.y * 10) / 10,
          height: Math.round(rect.height * 10) / 10,
          icon: !!row.firstElementChild && row.firstElementChild.textContent === "",
        }
      }),
      failed: failed
        ? {
            title: failed.querySelector("span.truncate")?.textContent,
            dot: dot ? Math.round(dot.getBoundingClientRect().width * 10) / 10 : null,
          }
        : null,
    }
  })

  const rail = await page.evaluate(() => {
    const button = document.querySelector('[data-ui="primary-rail"] button')
    const style = button ? getComputedStyle(button) : undefined

    return {
      state: button?.getAttribute("data-state"),
      background: style?.backgroundColor,
      icon: !!button?.querySelector("svg"),
    }
  })

  const backgrounds = await page.evaluate(() => {
    const color = (element: Element | null) => (element ? getComputedStyle(element).backgroundColor : null)

    return {
      app: color(document.querySelector("[data-replica]")),
      shell: color(document.querySelector('[data-slot="replica-shell"]')),
      workbench: color(document.querySelector('[data-slot="replica-workbench"]')),
      root: color(document.getElementById("root")),
      body: color(document.body),
    }
  })

  console.log("REPLICA_V6", JSON.stringify({ metrics, extra, sidebar, rail, backgrounds }, null, 2))
  await page.screenshot({ path: "e2e/test-results/replica-v6-2048x1281.png" })

  const at = (selector: string) => metrics.find((entry) => entry.selector === selector)

  const near = (value: number | undefined, expected: number, tolerance: number) =>
    expect(Math.abs((value ?? 0) - expected)).toBeLessThanOrEqual(tolerance)

  expect(extra.viewport.width).toBe(1536)
  near(at('[data-ui="window-titlebar"]')?.height, 39, 1)
  near(at('[data-ui="titlebar-left"]')?.width, 346, 2)
  near(at('[data-ui="primary-rail"]')?.width, 46, 1)
  near(at('[data-ui="navigation-sidebar"]')?.width, 300, 2)
  near(at('[data-ui="main-workspace"]')?.x, 347, 2)
  near(at('[data-ui="sidebar-header"]')?.height, 49, 1)
  near(at('[data-ui="sidebar-row"]')?.height, 29, 1)
  near(extra.composerEditor?.width, 650, 8)
  near(extra.newChat?.height, 31, 1)
  expect(extra.titlebarFont).toBe(extra.sidebarFont)
  expect(extra.titleText).toBe("选择本地 Ollama 模型")
  expect(sidebar.text).not.toContain("项目")
  expect(sidebar.failed?.title).toBe("失败的会话")
  expect(sidebar.failed?.dot).toBe(6)
  expect(sidebar.rows.length).toBeGreaterThan(1)
  expect(sidebar.rows.every((row) => row.icon)).toBe(true)
  expect(sidebar.rows[1]!.y - sidebar.rows[0]!.y).toBeCloseTo(31, 0)
  expect(rail.state).toBe("pressed")
  expect(rail.background).toBe("rgb(238, 238, 238)")
  expect(rail.icon).toBe(true)
  expect(backgrounds.app).toBe("rgba(246, 246, 246, 0.9)")
})

test("replica rail opens the inbox", async ({ page }) => {
  await page.setViewportSize({ width: 1536, height: 960 })
  await mockWorkspace(page, {
    name: "ReplicaInbox",
    sessions: [{ id: "ses_replica_inbox", title: "收件箱入口" }],
    seed: { locale: "zh" },
  })
  await page.goto("/")
  await page.waitForSelector('[data-slot="replica-rail"]', { timeout: 15_000 })
  await page.locator('[data-slot="replica-rail"] button[aria-label="收件箱"]').click()
  await expect(page).toHaveURL(/\/inbox$/)
  await expect(page.locator('[data-slot="replica-sidebar-title"]')).toHaveText("收件箱")
  await expect(page.getByRole("button", { name: "全部标记已读" })).toBeVisible()
  await expect(page.locator('[data-ui="workspace-content"]')).toContainText("选择一项")
})

test("replica rail switches the navigation column per destination", async ({ page }) => {
  await page.setViewportSize({ width: 1536, height: 960 })
  await mockWorkspace(page, {
    name: "ReplicaDestinations",
    sessions: [{ id: "ses_replica_dest", title: "目的地" }],
    schedules: [
      {
        id: "sch_replica_dest",
        name: "Nightly report",
        when: { type: "cron", cron: "0 3 * * *" },
        tz: "UTC",
        action: { type: "prompt", prompt: "report" },
        status: "active",
        runCount: 1,
        time: { created: T0, updated: T0 + 4_000 },
      },
    ],
    seed: { locale: "zh" },
  })
  await page.goto("/")
  await page.waitForSelector('[data-slot="replica-rail"]', { timeout: 15_000 })

  await page.locator('[data-slot="replica-rail"] button[aria-label="定时任务"]').click()
  await expect(page).toHaveURL(/\/scheduled$/)
  await expect(page.locator('[data-slot="replica-sidebar-title"]')).toHaveText("定时任务")
  await expect(page.locator('[data-ui="scheduled-row"]')).toContainText("Nightly report")
  await expect(page.locator('[data-ui="workspace-content"]')).toContainText("Nightly report")

  await page.locator('[data-slot="replica-rail"] button[aria-label="探索"]').click()
  await expect(page).toHaveURL(/\/knowledge$/)
  await expect(page.locator('[data-slot="replica-sidebar-title"]')).toHaveText("探索")
  await expect(page.locator('[data-ui="navigation-sidebar"]').getByRole("button", { name: "新建知识库" })).toBeVisible()

  await page.locator('[data-slot="replica-rail"] button[aria-label="设置"]').click()
  await expect(page).toHaveURL(/\/settings/)
  await expect(page.getByTestId("settings-screen")).toBeVisible()
  await expect(page.locator('[data-ui="navigation-sidebar"]')).toHaveCount(0)
})

// The workspace tree's folder row answers a right-click the way a conversation row does, so the folder is a way into
// the project instead of a label that only folds.
test("replica workspace folder context menu", async ({ page }) => {
  await page.setViewportSize({ width: 1536, height: 960 })
  await mockWorkspace(page, {
    name: "ReplicaFolderMenu",
    sessions: [
      { id: "ses_folder_menu_a", title: "对齐文件夹右键" },
      { id: "ses_folder_menu_b", title: "补全工作区动作" },
    ],
    seed: { locale: "zh" },
  })
  await page.goto(sessionHref("ses_folder_menu_a"))

  const folder = page.locator('[data-slot="replica-project-row"]')
  await expect(folder).toBeVisible({ timeout: 15_000 })

  await folder.click({ button: "right" })

  const menu = page.getByRole("menu")
  await expect(menu.getByRole("menuitem", { name: "新建会话", exact: true })).toBeVisible()
  await expect(menu.getByRole("menuitem", { name: "重命名", exact: true })).toBeVisible()
  await expect(menu.getByRole("menuitem", { name: "折叠会话", exact: true })).toBeVisible()
  await expect(menu.getByRole("menuitem", { name: "复制路径", exact: true })).toBeVisible()
  await expect(menu.getByRole("menuitem", { name: "项目设置…", exact: true })).toBeVisible()

  await menu.getByRole("menuitem", { name: "折叠会话", exact: true }).click()

  await expect(folder).toHaveAttribute("aria-expanded", "false")
  await expect(page.getByRole("menu")).toHaveCount(0)
})

test("replica workspace folder starts a session in its project", async ({ page }) => {
  await page.setViewportSize({ width: 1536, height: 960 })
  await mockWorkspace(page, {
    name: "ReplicaFolderNewSession",
    sessions: [{ id: "ses_folder_new_session", title: "从文件夹开新会话" }],
    seed: { locale: "zh" },
  })
  await page.goto(sessionHref("ses_folder_new_session"))

  const folder = page.locator('[data-slot="replica-project-row"]')
  await expect(folder).toBeVisible({ timeout: 15_000 })

  await folder.click({ button: "right" })

  const menu = page.getByRole("menu")
  await menu.getByRole("menuitem", { name: "新建会话", exact: true }).click()

  // Home is the new-chat page in this shell, so the draft lands there instead of under a /new-session URL.
  await expect(page).not.toHaveURL(/\/session\//)
  await expect(newSessionLocation(page)).toContainText("ReplicaFolderNewSession")
})

// The folder's label is the project's display name, and the menu renames it where it stands: the row keeps its place,
// the name becomes a field, Escape abandons the edit, and Enter writes the label onto the project.
test("replica workspace folder renames its project in place", async ({ page }) => {
  await page.setViewportSize({ width: 1536, height: 960 })
  await mockWorkspace(page, {
    name: "ReplicaFolderRename",
    sessions: [{ id: "ses_folder_rename", title: "重命名工作区文件夹" }],
    seed: { locale: "zh" },
  })
  await page.goto(sessionHref("ses_folder_rename"))

  const folder = page.locator('[data-slot="replica-project-row"]')
  await expect(folder).toBeVisible({ timeout: 15_000 })

  await folder.click({ button: "right" })
  await page.getByRole("menu").getByRole("menuitem", { name: "重命名", exact: true }).click()

  const field = page.getByRole("textbox", { name: "重命名" })
  await expect(field).toBeVisible()
  await expect(field).toHaveValue("ReplicaFolderRename")

  await field.fill("暂时不保存")
  await field.press("Escape")
  await expect(folder).toContainText("ReplicaFolderRename")
  await expect(field).toHaveCount(0)

  await folder.click({ button: "right" })
  await page.getByRole("menu").getByRole("menuitem", { name: "重命名", exact: true }).click()
  await expect(field).toHaveValue("ReplicaFolderRename")

  await field.fill("长虹工作台")
  await field.press("Enter")

  await expect(folder).toContainText("长虹工作台")
  await expect(field).toHaveCount(0)
})

// A project this client has used owns its folder before it holds a session, so adding one shows up in the tree at once
// instead of leaving the workspace with nothing but the empty message.
test("replica workspace lists a project with no sessions", async ({ page }) => {
  await page.setViewportSize({ width: 1536, height: 960 })
  await mockWorkspace(page, {
    name: "ReplicaEmptyProject",
    sessions: [],
    seed: { locale: "zh" },
  })
  await page.goto("/")

  const folder = page.locator('[data-slot="replica-project-row"]')
  await expect(folder).toContainText("ReplicaEmptyProject", { timeout: 15_000 })
  await expect(page.locator('[data-slot="replica-project-row"] + div [data-ui="sidebar-row"]')).toHaveCount(0)
  await expect(page.getByText("还没有会话")).toHaveCount(0)
})

// An archived session still anchors its project's folder while the sidebar keeps archived rows out, and the session
// manager lists that session while the folder stays where it was instead of going missing.
test("replica workspace keeps a project folder whose sessions are archived", async ({ page }) => {
  await page.setViewportSize({ width: 1536, height: 960 })
  await mockWorkspace(page, {
    name: "ReplicaArchivedProject",
    sessions: [
      {
        id: "ses_folder_archived",
        title: "已归档的会话",
        time: { created: T0, updated: T0, idle: T0, archived: T0 },
      },
    ],
    // Nothing here was used on this client yet, so only the archived session can hold the folder.
    seed: { locale: "zh", usedProjects: {} },
  })
  await page.goto("/")

  const folder = page.locator('[data-slot="replica-project-row"]')
  const rows = page.locator('[data-slot="replica-project-row"] + div [data-ui="sidebar-row"]')
  await expect(folder).toContainText("ReplicaArchivedProject", { timeout: 15_000 })
  await expect(rows).toHaveCount(0)

  await page.getByRole("button", { name: "会话管理" }).click()

  const dialog = page.getByRole("dialog")
  await expect(dialog.getByText("会话管理", { exact: true })).toBeVisible()
  await expect(dialog.getByText("1 个会话")).toBeVisible()
  await expect(dialog.locator('[data-slot="session-manager-group"]')).toContainText("ReplicaArchivedProject")
  await expect(dialog.getByText("已归档的会话")).toBeVisible()
  await expect(dialog.getByText("已归档", { exact: true })).toBeVisible()

  await dialog.getByRole("button", { name: "折叠项目" }).click()
  await expect(dialog.getByText("已归档的会话")).toHaveCount(0)
  await dialog.getByRole("button", { name: "展开项目" }).click()
  await expect(dialog.getByText("已归档的会话")).toBeVisible()

  const archive = dialog.getByRole("button", { name: "归档", exact: true })
  const unarchive = dialog.getByRole("button", { name: "取消归档", exact: true })
  const remove = dialog.getByRole("button", { name: "删除", exact: true })
  await expect(archive).toBeDisabled()
  await expect(unarchive).toBeDisabled()
  await expect(remove).toBeDisabled()

  await dialog.locator('[data-slot="session-manager-group-head"]').getByText("ReplicaArchivedProject").click()
  await expect(dialog.getByText("已选择 1 个")).toBeVisible()
  await expect(archive).toBeDisabled()
  await expect(unarchive).toBeEnabled()
  await expect(remove).toBeEnabled()

  await remove.click()
  const confirm = page.getByRole("dialog").filter({ hasText: "批量删除" })
  await expect(confirm.getByText("把 1 个会话移到回收站？7 天后将永久删除。")).toBeVisible()
  await confirm.getByRole("button", { name: "取消" }).click()

  await page.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)
})
