import { describe, expect, test } from "bun:test"
import type { SessionInfo } from "@vulkara/client/promise"
import { errorMessage, orderBySessionPlace, projectForSession, toggleHomeProjectSelection } from "./helpers"
import { ServerConnection } from "@/runtime/server/registry"

const serverKey = ServerConnection.Key.make

const session = (input: Partial<SessionInfo> & Pick<SessionInfo, "id"> & { directory: string }) =>
  ({
    projectID: "project",
    title: "",
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    parentID: undefined,
    time: { created: 0, updated: 0, archived: undefined },
    ...input,
    location: { directory: input.directory },
    directory: undefined,
  }) as SessionInfo

type Project = {
  id: string
  worktree: string
  sandboxes: string[]
  worktrees?: { directory: string; strategy?: string }[]
}

const enriched: { name: string; project: Project }[] = [
  {
    name: "matching project id",
    project: {
      id: "project",
      worktree: "/repo",
      sandboxes: ["/workspaces/feature"],
      worktrees: [{ directory: "/repo" }, { directory: "/workspaces/feature", strategy: "git" }],
    },
  },
  { name: "stale project id", project: { id: "updated", worktree: "/repo", sandboxes: ["/workspaces/feature"] } },
]

describe("layout workspace helpers", () => {
  test.each(enriched)("keeps the enriched project for a nested workspace session ($name)", ({ project }) => {
    expect(
      projectForSession(session({ id: "feature", directory: "/workspaces/feature/packages/app" }), [project]),
    ).toBe(project)
  })

  test("scopes home project selection by server", () => {
    expect(
      toggleHomeProjectSelection(undefined, serverKey("https://debian.example"), "/home/luke/repos/amazon"),
    ).toEqual({
      server: serverKey("https://debian.example"),
      directory: "/home/luke/repos/amazon",
    })
    expect(
      toggleHomeProjectSelection(
        { server: serverKey("https://windows.example"), directory: "/home/luke/repos/amazon" },
        serverKey("https://debian.example"),
        "/home/luke/repos/amazon",
      ),
    ).toEqual({ server: serverKey("https://debian.example"), directory: "/home/luke/repos/amazon" })
    expect(
      toggleHomeProjectSelection(
        { server: serverKey("https://debian.example"), directory: "/home/luke/repos/amazon" },
        serverKey("https://debian.example"),
        "/home/luke/repos/amazon",
      ),
    ).toEqual({ server: serverKey("https://debian.example") })
  })

  test("extracts api error message and fallback", () => {
    expect(errorMessage({ data: { message: "boom" } }, "fallback")).toBe("boom")
    expect(errorMessage(new Error("broken"), "fallback")).toBe("broken")
    expect(errorMessage("unknown", "fallback")).toBe("fallback")
  })

  test("orders a project's sessions by when each one last saw activity", () => {
    const rows = [
      session({ id: "done-old", directory: "/repo", outcome: "succeeded", time: { created: 0, updated: 40, idle: 50 } }),
      session({ id: "failed", directory: "/repo", outcome: "failed", time: { created: 0, updated: 30, idle: 35 } }),
      session({ id: "fresh", directory: "/repo", time: { created: 200, updated: 200 } }),
      session({ id: "done-new", directory: "/repo", outcome: "succeeded", time: { created: 0, updated: 60, idle: 70 } }),
      session({
        id: "done-then-prompted",
        directory: "/repo",
        outcome: "succeeded",
        time: { created: 0, updated: 90, idle: 80 },
      }),
    ]

    // 新发消息把会话的 updated 推到最前，即使它的 idle 还停在更早的时刻，会话也要排到第一位。
    // PMT ISSUE [261228]: 用户新发消息置顶会话来重排列表。
    expect(orderBySessionPlace(rows, (row) => row).map((row) => row.id)).toEqual([
      "fresh",
      "done-then-prompted",
      "done-new",
      "done-old",
      "failed",
    ])
  })

  test("moves a settled session to the top as soon as the user prompts it again", () => {
    const settled = { created: 1, updated: 60, idle: 100 }
    const other = session({ id: "other", directory: "/repo", time: { created: 5, updated: 90 } })

    // 运行期间 updated 前进，会话已经在第一位，不再因为 idle 还停在旧位置就掉到下面。
    // PMT ISSUE [261228]: 用户新发消息置顶会话来重排列表。
    const running = session({
      id: "done",
      directory: "/repo",
      outcome: "succeeded",
      time: { ...settled, updated: 150, busy: 140 },
    })

    const prompted = session({
      id: "done",
      directory: "/repo",
      outcome: "succeeded",
      time: { ...settled, updated: 150 },
    })

    const before = session({ id: "done", directory: "/repo", outcome: "succeeded", time: settled })

    expect(orderBySessionPlace([other, running], (row) => row).map((row) => row.id)).toEqual(["done", "other"])
    expect(orderBySessionPlace([other, prompted], (row) => row).map((row) => row.id)).toEqual(["done", "other"])
    expect(orderBySessionPlace([other, before], (row) => row).map((row) => row.id)).toEqual(["other", "done"])
  })

  test("keeps a session at the top when the run the user started is stopped", () => {
    const rows = [
      session({ id: "other", directory: "/repo", time: { created: 0, updated: 100 } }),
      session({
        id: "stopped",
        directory: "/repo",
        outcome: "interrupted",
        time: { created: 1, updated: 150, busy: 140, idle: 160 },
      }),
    ]

    expect(orderBySessionPlace(rows, (row) => row).map((row) => row.id)).toEqual(["stopped", "other"])
  })
})
