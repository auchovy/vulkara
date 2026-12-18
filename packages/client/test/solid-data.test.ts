import { expect, test } from "bun:test"
import { getEventListeners } from "node:events"
import { createRoot } from "solid-js"
import { createData, type CreateDataInput } from "../src/solid"
import { Vulkara, type ModelInfo, type VulkaraEvent, type Project, type SessionInfo } from "../src/promise"

const session = (viewed: number): SessionInfo => ({
  id: "ses_refresh",
  projectID: "project",
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  outcome: "succeeded",
  time: { created: 0, updated: 0, idle: 2, viewed },
  location: { directory: "/project" },
})

test("uses the configured initial window and retains normal cursor page sizes", async () => {
  const requests: { limit: string | null; cursor: string | null }[] = []
  const api = Vulkara.make({
    baseUrl: "http://vulkara.local",
    fetch: async (input, init) => {
      const url = new URL((input instanceof Request ? input : new Request(input, init)).url)
      const cursor = url.searchParams.get("cursor")
      requests.push({ limit: url.searchParams.get("limit"), cursor })
      return Response.json({
        data: [{ id: cursor ? "msg_1" : "msg_2", type: "user", text: "History", time: { created: cursor ? 1 : 2 } }],
        cursor: cursor ? {} : { next: "older" },
      })
    },
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      initialMessageLimit: () => 40,
      event: { on: () => () => {}, listen: () => () => {} },
    }),
    dispose,
  }))
  try {
    await setup.data.session.message.sync("ses_refresh")
    await setup.data.session.message.sync("ses_refresh")
    expect(requests).toEqual([{ limit: "40", cursor: null }])
    await setup.data.session.message.loadMore("ses_refresh")
    expect(requests).toEqual([
      { limit: "40", cursor: null },
      { limit: "20", cursor: "older" },
    ])
    expect(setup.data.session.message.list("ses_refresh").map((message) => message.id)).toEqual(["msg_1", "msg_2"])
  } finally {
    setup.dispose()
  }
})

test("settles a transcript's first read even when the read fails", async () => {
  const api = Vulkara.make({
    baseUrl: "http://vulkara.local",
    fetch: async (input, init) => {
      const url = new URL((input instanceof Request ? input : new Request(input, init)).url)

      return url.toString().includes("ses_failed")
        ? Response.json({ message: "offline" }, { status: 503 })
        : Response.json({ data: [], cursor: {} })
    },
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      event: { on: () => () => {}, listen: () => () => {} },
    }),
    dispose,
  }))
  try {
    expect(setup.data.session.message.settled("ses_empty")).toBe(false)
    await setup.data.session.message.sync("ses_empty")
    expect(setup.data.session.message.settled("ses_empty")).toBe(true)
    await expect(setup.data.session.message.sync("ses_failed")).rejects.toThrow()
    expect(setup.data.session.message.settled("ses_failed")).toBe(true)
  } finally {
    setup.dispose()
  }
})

test("counts every subagent page in a root session's cost", async () => {
  const child = (index: number): SessionInfo => ({
    ...session(0),
    id: `ses_child_${index}`,
    parentID: "ses_root",
    cost: 1,
  })
  const requests: string[] = []
  const api = Vulkara.make({
    baseUrl: "http://vulkara.local",
    fetch: async (input, init) => {
      const url = new URL((input instanceof Request ? input : new Request(input, init)).url)
      requests.push(`${url.pathname}?${url.searchParams}`)

      if (url.pathname === "/api/session/ses_root")
        return Response.json({ data: { ...session(0), id: "ses_root", cost: 0.5 } })

      if (url.searchParams.get("cursor") === "page_2")
        return Response.json({
          data: Array.from({ length: 50 }, (_, index) => child(200 + index)),
          cursor: { next: "page_3" },
        })

      return Response.json({
        data: Array.from({ length: 200 }, (_, index) => child(index)),
        cursor: { next: "page_2" },
      })
    },
  })
  const setup = createRoot((dispose) => ({
    data: createData({ api: () => api, directory: "/project", event: { on: () => () => {}, listen: () => () => {} } }),
    dispose,
  }))

  try {
    await setup.data.session.sync("ses_root", { children: true })
    expect(setup.data.session.family("ses_root")).toHaveLength(251)
    expect(setup.data.session.cost("ses_root")).toBe(250.5)
    expect(requests.toSorted()).toEqual([
      "/api/session/ses_root?",
      "/api/session?limit=200&cursor=page_2",
      "/api/session?limit=200&order=desc&parentID=ses_root",
    ])
  } finally {
    setup.dispose()
  }
})

test("keeps the previous model in a live variant notice until the projected message arrives", async () => {
  const projected = Promise.withResolvers<void>()
  const previous = { providerID: "provider", id: "model", variant: "high" }
  const model = { providerID: "provider", id: "model" }
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const api = Vulkara.make({
    baseUrl: "http://vulkara.local",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init)
      const pathname = new URL(request.url).pathname
      if (pathname === "/api/session/ses_refresh/message") return Response.json({ data: [], cursor: {} })
      if (pathname === "/api/session/ses_refresh/message/msg_variant") {
        await projected.promise
        return Response.json({
          data: {
            id: "msg_variant",
            type: "model-switched",
            model,
            previous,
            metadata: { refetched: true },
            time: { created: 2 },
          },
        })
      }
      throw new Error(`Unexpected request: ${request.url}`)
    },
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
    }),
    dispose,
  }))

  try {
    await setup.data.session.message.sync("ses_refresh")
    const event: VulkaraEvent = {
      id: "evt_variant",
      created: 2,
      type: "session.model.selected",
      durable: { aggregateID: "ses_refresh", seq: 1, version: 1 },
      data: { sessionID: "ses_refresh", model, previous },
    }
    listeners.forEach((listener) => listener({ name: event.type, details: event }))
    expect(setup.data.session.message.get("ses_refresh", "msg_variant")).toMatchObject({
      type: "model-switched",
      model,
      previous,
    })
    projected.resolve()
    await wait(() => setup.data.session.message.get("ses_refresh", "msg_variant")?.metadata?.refetched === true)
  } finally {
    projected.resolve()
    setup.dispose()
  }
})

test("reconciles a stale running tool when execution settles", async () => {
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  let completed = false
  let requests = 0
  const api = Vulkara.make({
    baseUrl: "http://vulkara.local",
    fetch: async () => {
      requests++
      return Response.json({
        data: [
          {
            id: "msg_assistant",
            type: "assistant",
            agent: "build",
            model: { providerID: "provider", id: "model" },
            time: { created: 1, ...(completed ? { completed: 2 } : {}) },
            content: [
              {
                type: "tool",
                id: "call_execute",
                name: "execute",
                time: { created: 1, ran: 1, ...(completed ? { completed: 2 } : {}) },
                state: completed
                  ? { status: "completed", input: {}, metadata: {}, content: [] }
                  : { status: "running", input: {}, metadata: {} },
              },
            ],
          },
        ],
        cursor: {},
      })
    },
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
      connection: { status: () => "connected" },
    }),
    dispose,
  }))
  try {
    await setup.data.session.message.sync("ses_refresh")
    completed = true
    const interrupted: VulkaraEvent = {
      id: "evt_interrupted",
      created: 3,
      type: "session.execution.interrupted",
      durable: { aggregateID: "ses_refresh", seq: 1, version: 1 },
      data: { sessionID: "ses_refresh", reason: "user" },
    }
    listeners.forEach((listener) => listener({ name: interrupted.type, details: interrupted }))

    await wait(
      () =>
        setup.data.session.message.get("ses_refresh", "msg_assistant")?.content[0]?.type === "tool" &&
        setup.data.session.message.get("ses_refresh", "msg_assistant")?.content[0]?.state.status === "completed",
    )
    expect(requests).toBe(2)
    expect(setup.data.session.message.get("ses_refresh", "msg_assistant")?.content[0]).toMatchObject({
      state: { status: "completed" },
    })
  } finally {
    setup.dispose()
  }
})

test("omits inline tool-result file payloads from read and live tool results when asked", async () => {
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const screenshot = `data:image/png;base64,${"A".repeat(4096)}`
  const tool = (id: string, state: object) => ({
    type: "tool",
    id,
    name: "execute",
    time: { created: 1, ran: 1 },
    state,
  })
  const api = Vulkara.make({
    baseUrl: "http://vulkara.local",
    fetch: async () =>
      Response.json({
        data: [
          {
            id: "msg_assistant",
            type: "assistant",
            agent: "build",
            model: { providerID: "provider", id: "model" },
            time: { created: 1 },
            content: [
              tool("call_read", {
                status: "completed",
                input: {},
                content: [
                  { type: "text", text: "Took a screenshot" },
                  { type: "file", uri: screenshot, mime: "image/png", name: "page.png" },
                  { type: "file", uri: "file:///project/notes.md", mime: "text/markdown" },
                ],
              }),
              tool("call_live", { status: "running", input: {}, metadata: {} }),
            ],
          },
        ],
        cursor: {},
      }),
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      omitToolFileData: true,
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
    }),
    dispose,
  }))
  try {
    await setup.data.session.message.sync("ses_refresh")
    const success: VulkaraEvent = {
      id: "evt_success",
      created: 2,
      type: "session.tool.success",
      durable: { aggregateID: "ses_refresh", seq: 1, version: 2 },
      data: {
        sessionID: "ses_refresh",
        assistantMessageID: "msg_assistant",
        id: "call_live",
        executed: true,
        content: [{ type: "file", uri: screenshot, mime: "image/png" }],
      },
    }
    listeners.forEach((listener) => listener({ name: success.type, details: success }))

    expect(setup.data.session.message.get("ses_refresh", "msg_assistant")).toMatchObject({
      content: [
        {
          state: {
            content: [
              { type: "text", text: "Took a screenshot" },
              { type: "file", uri: "data:image/png;base64,", mime: "image/png", name: "page.png" },
              { type: "file", uri: "file:///project/notes.md", mime: "text/markdown" },
            ],
          },
        },
        {
          state: { status: "completed", content: [{ type: "file", uri: "data:image/png;base64,", mime: "image/png" }] },
        },
      ],
    })
  } finally {
    setup.dispose()
  }
})

test("keeps the context identities a Step records, bodies included", async () => {
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const assistant = (id: string, context: { key: string; chars: number; bytes: number; hash: string }[]) => ({
    id,
    type: "assistant",
    agent: "build",
    model: { providerID: "provider", id: "model" },
    metadata: { context },
    time: { created: 1 },
    content: [],
  })
  // A Step records only identities: the server keeps the bodies once per content hash, outside the transcript.
  const stored = [
    { key: "system", chars: 11, bytes: 11, hash: "h-system" },
    { key: "core/instructions", chars: 3, bytes: 7, hash: "h-instructions" },
  ]
  const api = Vulkara.make({
    baseUrl: "http://vulkara.local",
    fetch: async () =>
      Response.json({
        data: [assistant("msg_1", stored), assistant("msg_2", stored), assistant("msg_3", stored)],
        cursor: {},
      }),
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
    }),
    dispose,
  }))

  try {
    await setup.data.session.message.sync("ses_refresh")

    const context = (id: string) =>
      (setup.data.session.message.get("ses_refresh", id)?.metadata?.context ?? []) as {
        key: string
        chars: number
        bytes: number
        hash: string
      }[]

    // The row keeps what the Step reported, so the change check and the panel both read from the store.
    expect(context("msg_1")).toEqual(stored)

    // A live step arrives with its identities on the event, and lands unchanged.
    const started: VulkaraEvent = {
      id: "evt_step",
      created: 2,
      type: "session.step.started",
      durable: { aggregateID: "ses_refresh", seq: 1, version: 1 },
      data: {
        sessionID: "ses_refresh",
        assistantMessageID: "msg_live",
        agent: "build",
        model: { providerID: "provider", id: "model" },
        started: 2,
        context: stored,
      },
    }
    listeners.forEach((listener) => listener({ name: started.type, details: started }))
    expect(context("msg_live")).toEqual(stored)
  } finally {
    setup.dispose()
  }
})

test("refreshes a loaded session's execution start when it starts running", async () => {
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const api = Vulkara.make({
    baseUrl: "http://vulkara.local",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init)
      if (!request.url.endsWith("/api/session/ses_refresh")) throw new Error(`Unexpected request: ${request.url}`)
      return Response.json({ data: { ...session(2), time: { ...session(2).time, busy: 3 } } })
    },
  })
  const event: CreateDataInput["event"] = {
    on:
      <Type extends VulkaraEvent["type"]>(
        _type: Type,
        _handler: (event: Extract<VulkaraEvent, { type: Type }>) => void,
      ) =>
      () => {},
    listen(handler) {
      listeners.add(handler)
      return () => listeners.delete(handler)
    },
  }
  const setup = createRoot((dispose) => ({
    data: createData({ api: () => api, directory: "/project", event, connection: { status: () => "connected" } }),
    dispose,
  }))

  try {
    setup.data.session.remember(session(2))
    const started: VulkaraEvent = {
      id: "evt_started",
      created: 3,
      type: "session.execution.started",
      durable: { aggregateID: "ses_refresh", seq: 1, version: 1 },
      data: { sessionID: "ses_refresh" },
    }
    listeners.forEach((listener) => listener({ name: started.type, details: started }))
    expect(setup.data.session.status("ses_refresh")).toBe("running")
    await wait(() => setup.data.session.get("ses_refresh")?.time.busy === 3)
  } finally {
    setup.dispose()
  }
})

test("revalidates after an event overtakes an active session read", async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  let requests = 0
  const api = Vulkara.make({
    baseUrl: "http://vulkara.local",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init)
      if (!request.url.endsWith("/api/session/ses_refresh")) throw new Error(`Unexpected request: ${request.url}`)
      requests++
      if (requests === 1) {
        await gate
        return Response.json({ data: session(1) })
      }
      return Response.json({ data: session(2) })
    },
  })
  const event: CreateDataInput["event"] = {
    on:
      <Type extends VulkaraEvent["type"]>(
        _type: Type,
        _handler: (event: Extract<VulkaraEvent, { type: Type }>) => void,
      ) =>
      () => {},
    listen(handler) {
      listeners.add(handler)
      return () => listeners.delete(handler)
    },
  }
  const setup = createRoot((dispose) => ({
    data: createData({ api: () => api, directory: "/project", event, connection: { status: () => "connected" } }),
    dispose,
  }))

  try {
    setup.data.session.remember(session(1))
    setup.data.session.invalidate("ses_refresh")
    const initial = setup.data.session.sync("ses_refresh")
    await wait(() => requests === 1)

    const viewed: VulkaraEvent = {
      id: "evt_viewed",
      created: 2,
      type: "session.viewed",
      durable: { aggregateID: "ses_refresh", seq: 1, version: 1 },
      data: { sessionID: "ses_refresh", idle: 2 },
    }
    listeners.forEach((listener) => listener({ name: viewed.type, details: viewed }))
    await Bun.sleep(20)
    release()
    await initial

    await wait(() => requests === 2 && setup.data.session.get("ses_refresh")?.time.viewed === 2)
  } finally {
    setup.dispose()
  }
})

test("preserves a live session rename across concurrent session and family reads", async () => {
  const family = Promise.withResolvers<void>()
  const renamed = Promise.withResolvers<void>()
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  let requests = 0
  const stale = { ...session(0), title: undefined }
  const api = Vulkara.make({
    baseUrl: "http://vulkara.local",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init)
      if (!request.url.endsWith(`/api/session/${stale.id}`)) return Response.json({ data: [], cursor: {} })
      requests++
      await (requests === 1 ? family.promise : renamed.promise)
      return Response.json({ data: stale })
    },
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
    }),
    dispose,
  }))

  try {
    const initial = setup.data.session.sync(stale.id, { children: true })
    await wait(() => requests === 1)
    const event: VulkaraEvent = {
      id: "evt_renamed",
      created: 1,
      type: "session.renamed",
      durable: { aggregateID: stale.id, seq: 1, version: 1 },
      data: { sessionID: stale.id, title: "Generated title" },
    }
    listeners.forEach((listener) => listener({ name: event.type, details: event }))
    await wait(() => requests === 2)
    renamed.resolve()
    await wait(() => setup.data.session.get(stale.id) !== undefined)
    family.resolve()
    await initial
    await Bun.sleep(0)

    expect(setup.data.session.get(stale.id)?.title).toBe("Generated title")
  } finally {
    family.resolve()
    renamed.resolve()
    setup.dispose()
  }
})

test("updates authoritative cached project metadata from live events", async () => {
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const original: Project = {
    id: "project_renamed",
    canonical: "/projects/original",
    name: "Original custom name",
    time: { created: 1, updated: 1 },
    sandboxes: [],
  }
  const unrelated: Project = {
    id: "project_unrelated",
    canonical: "/projects/unrelated",
    name: "Unrelated project",
    time: { created: 1, updated: 1 },
    sandboxes: [],
  }
  let requests = 0
  const api = Vulkara.make({
    baseUrl: "http://vulkara.local",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init)
      if (!request.url.endsWith("/api/project")) throw new Error(`Unexpected request: ${request.url}`)
      requests++
      return Response.json([original, unrelated])
    },
  })
  const event: CreateDataInput["event"] = {
    on: () => () => {},
    listen(handler) {
      listeners.add(handler)
      return () => listeners.delete(handler)
    },
  }
  const setup = createRoot((dispose) => ({
    data: createData({ api: () => api, directory: "/projects/original", event }),
    dispose,
  }))

  try {
    await setup.data.project.sync()
    expect(setup.data.project.get(original.id)).toEqual(original)

    const updated: VulkaraEvent = {
      id: "evt_project_renamed",
      created: 2,
      type: "project.updated",
      data: {
        ...original,
        canonical: "/projects/renamed",
        name: "Updated custom name",
        time: { ...original.time, updated: 2 },
      },
    }
    listeners.forEach((listener) => listener({ name: updated.type, details: updated }))

    expect(setup.data.project.get(original.id)?.canonical).toBe("/projects/renamed")
    expect(setup.data.project.get(original.id)?.name).toBe("Updated custom name")
    expect(setup.data.project.get(unrelated.id)).toEqual(unrelated)
    expect(requests).toBe(1)

    const reset: VulkaraEvent = {
      id: "evt_project_name_reset",
      created: 3,
      type: "project.updated",
      data: {
        id: original.id,
        canonical: "/projects/renamed-again",
        time: { ...original.time, updated: 3 },
        sandboxes: [],
      },
    }
    listeners.forEach((listener) => listener({ name: reset.type, details: reset }))

    expect(setup.data.project.get(original.id)?.canonical).toBe("/projects/renamed-again")
    expect(setup.data.project.get(original.id)?.name).toBeUndefined()
    expect(setup.data.project.get(unrelated.id)).toEqual(unrelated)
    expect(requests).toBe(1)
  } finally {
    setup.dispose()
  }
})

test("adopts cached directory-project sessions when their repository is resolved", async () => {
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const refreshed: SessionInfo = {
    ...session(0),
    id: "ses_uncached",
    projectID: "repository",
    location: { directory: "/unknown-alias" },
    subpath: "app",
  }
  const api = Vulkara.make({
    baseUrl: "http://vulkara.local",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init)
      if (!request.url.endsWith("/api/session/ses_uncached")) throw new Error(`Unexpected request: ${request.url}`)
      return Response.json({ data: refreshed })
    },
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/repo",
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
    }),
    dispose,
  }))

  try {
    const sessions: SessionInfo[] = [
      { ...session(0), id: "ses_root", projectID: "directory-root", location: { directory: "/repo" } },
      { ...session(0), id: "ses_nested", projectID: "directory-nested", location: { directory: "/repo/app" } },
      {
        ...session(0),
        id: "ses_alias",
        projectID: "directory-nested",
        location: { directory: "/repo/alias/../app" },
      },
      { ...session(0), id: "ses_symlink", projectID: "directory-nested", location: { directory: "/shortcut" } },
      { ...refreshed, projectID: "directory-uncached" },
      { ...session(0), id: "ses_global", projectID: "global", location: { directory: "/repo/legacy" } },
      { ...session(0), id: "ses_escaped", projectID: "global", location: { directory: "/repo/../other" } },
      { ...session(0), id: "ses_other", projectID: "other-repository", location: { directory: "/repo/vendor" } },
      { ...session(0), id: "ses_sibling", projectID: "global", location: { directory: "/repo-other" } },
      {
        ...session(0),
        id: "ses_remote",
        projectID: "directory-root",
        location: { directory: "/repo" },
      },
    ]
    sessions.forEach((item) => setup.data.session.remember(item))
    for (const project of [
      { id: "directory-root", canonical: "/repo" },
      { id: "directory-nested", canonical: "/repo/app" },
    ]) {
      const updated: VulkaraEvent = {
        id: `evt_${project.id}`,
        created: 0,
        type: "project.updated",
        data: { ...project, time: { created: 0, updated: 0 }, sandboxes: [] },
      }
      listeners.forEach((listener) => listener({ name: updated.type, details: updated }))
    }

    const resolved: VulkaraEvent = {
      id: "evt_repository_resolved",
      created: 1,
      type: "worktree.resolved",
      durable: { aggregateID: "repository", seq: 0, version: 1 },
      data: {
        projectID: "repository",
        directory: "/repo",
        previous: "global",
        adopted: ["directory-root", "directory-nested", "directory-uncached"],
      },
    }
    listeners.forEach((listener) => listener({ name: resolved.type, details: resolved }))

    expect(setup.data.session.get("ses_root")?.projectID).toBe("repository")
    expect(setup.data.session.get("ses_root")?.subpath).toBeUndefined()
    expect(setup.data.session.get("ses_nested")).toMatchObject({ projectID: "repository", subpath: "app" })
    expect(setup.data.session.get("ses_alias")).toMatchObject({ projectID: "repository", subpath: "app" })
    expect(setup.data.session.get("ses_symlink")).toMatchObject({ projectID: "repository", subpath: "app" })
    expect(setup.data.session.get("ses_global")).toMatchObject({ projectID: "repository", subpath: "legacy" })
    expect(setup.data.session.get("ses_escaped")?.projectID).toBe("global")
    expect(setup.data.session.get("ses_other")?.projectID).toBe("other-repository")
    expect(setup.data.session.get("ses_sibling")?.projectID).toBe("global")
    expect(setup.data.session.get("ses_remote")?.projectID).toBe("repository")
    await wait(() => setup.data.session.get("ses_uncached")?.projectID === "repository")
    expect(setup.data.session.get("ses_uncached")?.subpath).toBe("app")
  } finally {
    setup.dispose()
  }
})

test("refreshes global credential events across every loaded location", async () => {
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const requests: URL[] = []
  const api = Vulkara.make({
    baseUrl: "http://vulkara.local",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init)
      const url = new URL(request.url)
      requests.push(url)
      const directory = url.searchParams.get("location[directory]") ?? "/project"
      return Response.json({
        location: {
          directory,
          project: { id: "project", directory, canonical: directory },
        },
        data: [],
      })
    },
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
      connection: { status: () => "connected" },
    }),
    dispose,
  }))
  const locations = [{ directory: "/project" }, { directory: "/other" }]

  try {
    await Promise.all(
      locations.flatMap((location) => [
        setup.data.location.integration.sync(location),
        setup.data.location.model.sync(location),
        setup.data.location.provider.sync(location),
        setup.data.location.reference.sync(location),
      ]),
    )
    const references = locations.map((location) => setup.data.location.reference.list(location))
    requests.length = 0

    const updated: VulkaraEvent = {
      id: "evt_credential.updated",
      created: 1,
      type: "credential.updated",
      data: {},
    }
    listeners.forEach((listener) => listener({ name: updated.type, details: updated }))
    await wait(() => requests.length === 2)
    expect(requests.map((url) => [url.pathname, url.searchParams.get("location[directory]")])).toEqual([
      ["/api/integration", "/project"],
      ["/api/integration", "/other"],
    ])
    requests.length = 0

    for (const credentialID of ["credential", null]) {
      const switched: VulkaraEvent = {
        id: `evt_credential.switched.${credentialID}`,
        created: 2,
        type: "credential.switched",
        data: { credentialID, integrationID: "integration" },
      }
      listeners.forEach((listener) => listener({ name: switched.type, details: switched }))
      await wait(() => requests.length === 4)
      expect(requests.map((url) => [url.pathname, url.searchParams.get("location[directory]")])).toEqual(
        expect.arrayContaining([
          ["/api/model", "/project"],
          ["/api/provider", "/project"],
          ["/api/model", "/other"],
          ["/api/provider", "/other"],
        ]),
      )
      locations.forEach((location, index) =>
        expect(setup.data.location.reference.list(location)).toBe(references[index]),
      )
      requests.length = 0
    }
  } finally {
    setup.dispose()
  }
})

for (const resource of ["provider", "model"] as const) {
  test(`refreshes ${resource} values only at the location named by ${resource}.updated`, async () => {
    const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
    const requests: URL[] = []
    const current = { name: "Before" }
    const api = Vulkara.make({
      baseUrl: "http://vulkara.local",
      fetch: async (input, init) => {
        const request = input instanceof Request ? input : new Request(input, init)
        const url = new URL(request.url)
        requests.push(url)
        const directory = url.searchParams.get("location[directory]") ?? "/project"
        if (url.pathname !== "/api/provider" && url.pathname !== "/api/model")
          throw new Error(`Unexpected request: ${request.url}`)
        return Response.json({
          location: { directory, project: { id: directory, directory, canonical: directory } },
          data:
            url.pathname === "/api/provider"
              ? [{ id: "company", name: current.name, activation: "enabled", package: "aisdk:@ai-sdk/openai" }]
              : [modelInfo(current.name)],
        })
      },
    })
    const setup = createRoot((dispose) => ({
      data: createData({
        api: () => api,
        directory: "/project",
        event: {
          on: () => () => {},
          listen(handler) {
            listeners.add(handler)
            return () => listeners.delete(handler)
          },
        },
        connection: { status: () => "connected" },
      }),
      dispose,
    }))
    const project = { directory: "/project" }
    const other = { directory: "/other" }
    const unaffected = resource === "provider" ? "model" : "provider"

    try {
      await Promise.all(
        [project, other].flatMap((location) => [
          setup.data.location.provider.sync(location),
          setup.data.location.model.sync(location),
        ]),
      )
      const untouchedResource = setup.data.location[unaffected].list(project)
      const untouchedLocation = setup.data.location[resource].list(other)
      requests.length = 0
      current.name = "After"
      const event: VulkaraEvent = {
        id: `evt_${resource}_updated`,
        created: 1,
        type: `${resource}.updated`,
        location: project,
        data: {},
      }
      listeners.forEach((listener) => listener({ name: event.type, details: event }))

      await wait(() => setup.data.location[resource].list(project)?.[0]?.name === "After")
      expect(requests.map((url) => [url.pathname, url.searchParams.get("location[directory]")])).toEqual([
        [`/api/${resource}`, "/project"],
      ])
      expect(setup.data.location[unaffected].list(project)).toBe(untouchedResource)
      expect(setup.data.location[resource].list(other)).toBe(untouchedLocation)
      expect(setup.data.location[unaffected].list(project)?.[0]?.name).toBe("Before")
      expect(setup.data.location[resource].list(other)?.[0]?.name).toBe("Before")
    } finally {
      setup.dispose()
    }
  })
}

test("ignores catalog updates for unloaded locations while refreshing loaded locations", async () => {
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const requests: Array<[string, string | null]> = []
  const current = { version: "v1" }
  const api = Vulkara.make({
    baseUrl: "http://vulkara.local",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init)
      const url = new URL(request.url)
      const directory = url.searchParams.get("location[directory]") ?? "/project"
      requests.push([url.pathname, directory])
      const location = { directory, project: { id: directory, directory, canonical: directory } }
      if (url.pathname === "/api/vcs")
        return Response.json({ location, data: { branch: { current: "main", default: "main" } } })
      if (url.pathname === "/api/provider")
        return Response.json({
          location,
          data: [{ id: "company", name: current.version, activation: "enabled", package: "aisdk:@ai-sdk/openai" }],
        })
      if (url.pathname === "/api/model") return Response.json({ location, data: [modelInfo(current.version)] })
      if (url.pathname === "/api/command")
        return Response.json({
          location,
          data: [{ name: current.version, source: "command", template: "run", hints: [] }],
        })
      if (url.pathname === "/api/agent")
        return Response.json({
          location,
          data: [
            {
              id: current.version,
              name: current.version,
              mode: "primary",
              hidden: false,
              request: { headers: {}, body: {} },
              permissions: [],
            },
          ],
        })
      throw new Error(`Unexpected request: ${request.url}`)
    },
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
      connection: { status: () => "connected" },
    }),
    dispose,
  }))
  const emit = (details: VulkaraEvent) => listeners.forEach((listener) => listener({ name: details.type, details }))
  const loaded = { directory: "/project" }
  const vcsOnly = { directory: "/vcs-only" }
  const unloaded = { directory: "/unloaded" }

  try {
    await Promise.all([
      setup.data.location.provider.sync(loaded),
      setup.data.location.model.sync(loaded),
      setup.data.location.command.sync(loaded),
      setup.data.location.agent.sync(loaded),
      setup.data.location.vcs.sync(vcsOnly),
    ])
    requests.length = 0
    current.version = "v2"

    for (const location of [vcsOnly, unloaded]) {
      for (const type of ["provider.updated", "model.updated", "command.updated", "agent.updated"] as const) {
        emit({ id: `evt_${type}_${location.directory}`, created: 1, type, location, data: {} })
      }
    }
    await Bun.sleep(20)
    expect(requests).toEqual([])

    for (const type of ["provider.updated", "model.updated", "command.updated", "agent.updated"] as const) {
      emit({ id: `evt_${type}_loaded`, created: 2, type, location: loaded, data: {} })
    }
    await wait(
      () =>
        setup.data.location.provider.list(loaded)?.[0]?.name === "v2" &&
        setup.data.location.model.list(loaded)?.[0]?.name === "v2" &&
        setup.data.location.command.list(loaded)?.[0]?.name === "v2" &&
        setup.data.location.agent.list(loaded)?.[0]?.id === "v2",
    )
    expect(requests).toEqual([
      ["/api/provider", "/project"],
      ["/api/model", "/project"],
      ["/api/command", "/project"],
      ["/api/agent", "/project"],
    ])
  } finally {
    setup.dispose()
  }
})

test("revalidates model discovery when an update overtakes an in-flight model list", async () => {
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  let requests = 0
  const api = Vulkara.make({
    baseUrl: "http://vulkara.local",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init)
      if (new URL(request.url).pathname !== "/api/model") throw new Error(`Unexpected request: ${request.url}`)
      const initial = ++requests === 1
      if (initial) {
        started.resolve()
        await release.promise
      }
      return Response.json({
        location: { directory: "/project" },
        data: [modelInfo(initial ? "Before discovery" : "Discovered model")],
      })
    },
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
      connection: { status: () => "connected" },
    }),
    dispose,
  }))

  try {
    const initial = setup.data.location.model.sync()
    await started.promise
    const event: VulkaraEvent = {
      id: "evt_models_discovered",
      created: 1,
      type: "model.updated",
      location: { directory: "/project" },
      data: {},
    }
    listeners.forEach((listener) => listener({ name: event.type, details: event }))
    release.resolve()
    await initial
    await wait(() => setup.data.location.model.list()?.[0]?.name === "Discovered model")
    expect(requests).toBe(2)
  } finally {
    release.resolve()
    setup.dispose()
  }
})

test("refreshes references for the location an update names", async () => {
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const requests: URL[] = []
  const api = Vulkara.make({
    baseUrl: "http://vulkara.local",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init)
      const url = new URL(request.url)
      requests.push(url)
      const directory = url.searchParams.get("location[directory]") ?? "/project"
      return Response.json({
        location: {
          directory,
          project: { id: "project", directory, canonical: directory },
        },
        data: [],
      })
    },
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
      connection: { status: () => "connected" },
    }),
    dispose,
  }))
  const other = { directory: "/other" }

  try {
    await Promise.all([setup.data.location.reference.sync(), setup.data.location.reference.sync(other)])
    requests.length = 0

    const updated: VulkaraEvent = {
      id: "evt_reference.updated",
      created: 1,
      type: "reference.updated",
      location: other,
      data: {},
    }
    listeners.forEach((listener) => listener({ name: updated.type, details: updated }))
    await wait(() => requests.length === 1)
    expect([requests[0]!.pathname, requests[0]!.searchParams.get("location[directory]")]).toEqual([
      "/api/reference",
      "/other",
    ])
  } finally {
    setup.dispose()
  }
})

test("reloads VCS info when the branch changes", async () => {
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const location = { directory: "/worktree", project: { id: "project", directory: "/worktree", canonical: "/main" } }
  // A location's first read can land before its VCS provider loads, and so has no branches.
  const responses = [{ branch: {} }, { provider: "git", branch: { current: "feature", default: "dev" } }]
  const api = Vulkara.make({
    baseUrl: "http://vulkara.local",
    fetch: async () => Response.json({ location, data: responses.shift() }),
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: location.directory,
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
      connection: { status: () => "connected" },
    }),
    dispose,
  }))

  try {
    await setup.data.location.vcs.sync()
    expect(setup.data.location.vcs.info()).toEqual({ branch: {} })

    const updated: VulkaraEvent = {
      id: "evt_vcs.branch.updated",
      created: 1,
      type: "vcs.branch.updated",
      location: { directory: location.directory },
      data: { branch: "feature" },
    }
    listeners.forEach((listener) => listener({ name: updated.type, details: updated }))
    await wait(() => setup.data.location.vcs.info()?.provider === "git")
    expect(setup.data.location.vcs.info()).toEqual({ provider: "git", branch: { current: "feature", default: "dev" } })
  } finally {
    setup.dispose()
  }
})

test("preserves sibling catalogs through location preload, branch, shell, and websearch updates", async () => {
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const location = { directory: "/project", project: { id: "project", directory: "/project", canonical: "/project" } }
  const requests: string[] = []
  let branch = "main"
  const api = Vulkara.make({
    baseUrl: "http://vulkara.local",
    fetch: async (input, init) => {
      const pathname = new URL((input instanceof Request ? input : new Request(input, init)).url).pathname
      requests.push(pathname)
      if (pathname === "/api/session/active") return Response.json({})
      if (pathname === "/api/project") return Response.json([])
      if (pathname === "/api/location") return Response.json(location)
      if (pathname === "/api/vcs")
        return Response.json({ location, data: { branch: { current: branch, default: "main" } } })
      if (pathname === "/api/reference")
        return Response.json({
          location,
          data: [{ name: "docs", path: "/docs", source: { type: "local", path: "/docs" } }],
        })
      if (pathname === "/api/websearch/provider")
        return Response.json({ location, data: [{ id: "search", name: "Search" }] })
      throw new Error(`Unexpected request: ${pathname}`)
    },
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: location.directory,
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
    }),
    dispose,
  }))
  const emit = (details: VulkaraEvent) => listeners.forEach((listener) => listener({ name: details.type, details }))
  const shell = {
    id: "sh_first",
    status: "running" as const,
    command: "echo hello",
    cwd: location.directory,
    shell: "/bin/sh",
    file: "/shell-output",
    metadata: {},
    time: { started: 1 },
  }

  try {
    // A live event may arrive before any location reads have populated this key.
    emit({ type: "shell.created", location, data: { info: shell } })
    expect(setup.data.shell.get(shell.id)).toMatchObject(shell)
    const first = setup.data.shell.get(shell.id)
    await Promise.all([setup.data.location.reference.sync(), setup.data.location.vcs.sync()])
    const references = setup.data.location.reference.list()
    expect(references?.map((reference) => [reference.name, reference.path])).toEqual([["docs", "/docs"]])
    expect(setup.data.shell.get(shell.id)).toBe(first)

    branch = "feature"
    emit({ type: "vcs.branch.updated", location, data: { branch: "feature" } })
    await wait(() => setup.data.location.vcs.info()?.branch.current === "feature")
    expect(setup.data.location.vcs.info()?.branch).toEqual({ current: "feature", default: "main" })
    expect(setup.data.location.reference.list()).toBe(references)
    emit({ type: "shell.created", location, data: { info: { ...shell, id: "sh_second" } } })
    expect(setup.data.shell.list().map((shell) => shell.id)).toEqual(["sh_first", "sh_second"])
    expect(setup.data.location.reference.list()).toBe(references)
    emit({ type: "shell.deleted", location, data: { id: "sh_second" } })
    expect(setup.data.shell.list().map((shell) => shell.id)).toEqual(["sh_first"])
    expect(setup.data.shell.get(shell.id)).toBe(first)
    expect(setup.data.location.reference.list()).toBe(references)

    await setup.data.location.websearch.refresh()
    expect(setup.data.location.websearch.list()).toEqual([{ id: "search", name: "Search" }])
    expect(setup.data.location.reference.list()).toBe(references)
    emit({ type: "server.connected", data: {} })
    await wait(() => setup.data.location.info() !== undefined)
    expect(setup.data.location.info()).toMatchObject(location)
    expect(setup.data.location.reference.list()).toBe(references)
    expect(setup.data.shell.get(shell.id)).toBe(first)
    expect(setup.data.location.vcs.info()?.branch).toEqual({ current: "feature", default: "main" })
    expect(requests.toSorted()).toEqual([
      "/api/location",
      "/api/project",
      "/api/reference",
      "/api/session/active",
      // The branch update reloads VCS info.
      "/api/vcs",
      "/api/vcs",
      "/api/websearch/provider",
    ])
  } finally {
    setup.dispose()
  }
})

test("reports optimistic sessions as creating until the request settles", async () => {
  const release = Promise.withResolvers<void>()
  const api = Vulkara.make({
    baseUrl: "http://vulkara.local",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init)
      if (!request.url.endsWith("/api/session")) throw new Error(`Unexpected request: ${request.url}`)
      await release.promise
      return Response.json({ data: session(0) })
    },
  })
  const event: CreateDataInput["event"] = {
    on: () => () => {},
    listen: () => () => {},
  }
  const setup = createRoot((dispose) => ({
    data: createData({ api: () => api, directory: "/project", event, connection: { status: () => "connected" } }),
    dispose,
  }))

  try {
    const created = setup.data.session.create({ id: "ses_refresh", location: { directory: "/project" } })
    expect(setup.data.session.creating(created.id)).toBe(true)
    release.resolve()
    await created.request
    expect(setup.data.session.creating(created.id)).toBe(false)
  } finally {
    setup.dispose()
  }
})

test("loads bounded message pages", async () => {
  const requests: URL[] = []
  const api = Vulkara.make({
    baseUrl: "http://vulkara.local",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init)
      const url = new URL(request.url)
      requests.push(url)
      return Response.json({ data: [], cursor: requests.length === 1 ? { next: "next" } : {} })
    },
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      event: { on: () => () => {}, listen: () => () => {} },
    }),
    dispose,
  }))

  try {
    await setup.data.session.message.sync("ses_refresh")
    await setup.data.session.message.loadMore("ses_refresh")

    expect(requests).toHaveLength(2)
    expect(Object.fromEntries(requests[0].searchParams)).toEqual({ limit: "20", order: "desc", summary: "true" })
    expect(Object.fromEntries(requests[1].searchParams)).toEqual({ cursor: "next", limit: "20", summary: "true" })
  } finally {
    setup.dispose()
  }
})

test("pages history to the prompt that opens the turn it landed in", async () => {
  const rows = [
    { id: "msg_1", type: "user" as const, text: "one", time: { created: 1 } },
    { id: "msg_2", type: "assistant" as const, text: "two", time: { created: 2 } },
    { id: "msg_3", type: "assistant" as const, text: "three", time: { created: 3 } },
    { id: "msg_4", type: "assistant" as const, text: "four", time: { created: 4 } },
  ]
  const cursors: string[] = []
  const api = Vulkara.make({
    baseUrl: "http://vulkara.local",
    fetch: async (input, init) => {
      const url = new URL((input instanceof Request ? input : new Request(input, init)).url)
      const cursor = url.searchParams.get("cursor")

      cursors.push(cursor ?? "newest")

      if (!cursor) return Response.json({ data: [rows[3]], cursor: { next: "before-4" } })
      if (cursor === "before-4") return Response.json({ data: [rows[2]], cursor: { next: "before-3" } })
      if (cursor === "before-3") return Response.json({ data: [rows[1], rows[0]], cursor: { next: "before-1" } })

      return Response.json({ data: [], cursor: {} })
    },
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      event: { on: () => () => {}, listen: () => () => {} },
    }),
    dispose,
  }))

  try {
    await setup.data.session.message.sync("ses_turn")
    expect(setup.data.session.message.list("ses_turn").map((message) => message.id)).toEqual(["msg_4"])

    await setup.data.session.message.loadMore("ses_turn")

    // The first page opened mid-turn, so the read continues until the row that opens it is the head of the window.
    expect(setup.data.session.message.list("ses_turn").map((message) => message.id)).toEqual([
      "msg_1",
      "msg_2",
      "msg_3",
      "msg_4",
    ])
    expect(cursors).toEqual(["newest", "before-4", "before-3"])
    expect(setup.data.session.message.more("ses_turn")).toBe(true)
  } finally {
    setup.dispose()
  }
})

test("stops a scroll page at the oldest prompt once it has read enough rows", async () => {
  // A prompt opens every six rows, so a page of twenty rows always ends mid-turn.
  const rows = Array.from({ length: 400 }, (_, index) => ({
    id: `msg_${index + 1}`,
    type: (index + 1) % 6 === 1 ? ("user" as const) : ("assistant" as const),
    text: `row ${index + 1}`,
    time: { created: index + 1 },
  }))
  const encode = (id: string) =>
    Buffer.from(JSON.stringify({ id, order: "desc", direction: "next" })).toString("base64url")
  const decode = (cursor: string) =>
    JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { id: string }
  const cursors: string[] = []
  const api = Vulkara.make({
    baseUrl: "http://vulkara.local",
    fetch: async (input, init) => {
      const url = new URL((input instanceof Request ? input : new Request(input, init)).url)
      const cursor = url.searchParams.get("cursor")
      if (cursor) cursors.push(cursor)
      // Mirrors the server's list: a "next" cursor reads the rows older than the anchor, excluding it.
      const at = cursor ? rows.findIndex((row) => row.id === decode(cursor).id) : rows.length
      const older = rows.slice(0, at).toReversed()
      const page = older.slice(0, Number(url.searchParams.get("limit") ?? 20))
      return Response.json({
        data: page,
        cursor: older.length > page.length ? { next: encode(page.at(-1)!.id) } : {},
      })
    },
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      initialMessageLimit: () => 20,
      event: { on: () => () => {}, listen: () => () => {} },
    }),
    dispose,
  }))

  try {
    await setup.data.session.message.sync("ses_target")
    // The scroll asks for 120 rows: six pages, then the window stops on the prompt that opens the oldest turn kept.
    await setup.data.session.message.loadMore("ses_target", { turnRows: 120 })

    const list = setup.data.session.message.list("ses_target").map((message) => message.id)
    expect(cursors).toHaveLength(6)
    // The batch held rows 380..261; the oldest prompt in it opens at 265, so the four rows below it stay unread.
    expect(list).toHaveLength(116 + 20)
    expect(list[0]).toBe("msg_265")
    expect(setup.data.session.message.get("ses_target", "msg_265")?.type).toBe("user")
    expect(setup.data.session.message.get("ses_target", "msg_261")).toBeUndefined()
    expect(setup.data.session.message.more("ses_target")).toBe(true)

    // The next read resumes above the trimmed head rather than skipping the rows the trim dropped.
    await setup.data.session.message.loadMore("ses_target", { turnRows: 120 })
    expect(decode(cursors[6])).toMatchObject({ id: "msg_265", direction: "next" })
  } finally {
    setup.dispose()
  }
})

test("caps a bounded backfill and resumes from the row it kept", async () => {
  const rows = Array.from({ length: 100 }, (_, index) => ({
    id: `msg_${index + 1}`,
    type: "assistant" as const,
    text: `row ${index + 1}`,
    time: { created: index + 1 },
  }))
  const encode = (id: string) =>
    Buffer.from(JSON.stringify({ id, order: "desc", direction: "next" })).toString("base64url")
  const decode = (cursor: string) =>
    JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { id: string }
  const cursors: string[] = []
  const api = Vulkara.make({
    baseUrl: "http://vulkara.local",
    fetch: async (input, init) => {
      const url = new URL((input instanceof Request ? input : new Request(input, init)).url)
      const cursor = url.searchParams.get("cursor")
      if (cursor) cursors.push(cursor)
      const at = cursor ? rows.findIndex((row) => row.id === decode(cursor).id) : rows.length
      const older = rows.slice(0, at).toReversed()
      const page = older.slice(0, Number(url.searchParams.get("limit") ?? 20))
      return Response.json({
        data: page,
        cursor: older.length > page.length ? { next: encode(page.at(-1)!.id) } : {},
      })
    },
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      initialMessageLimit: () => 20,
      event: { on: () => () => {}, listen: () => () => {} },
    }),
    dispose,
  }))

  try {
    await setup.data.session.message.sync("ses_cap")
    await setup.data.session.message.loadMore("ses_cap", { maxRows: 30 })

    expect(cursors).toHaveLength(2)
    const list = setup.data.session.message.list("ses_cap").map((message) => message.id)
    expect(list).toHaveLength(50)
    expect(list[0]).toBe("msg_51")
    expect(setup.data.session.message.get("ses_cap", "msg_41")).toBeUndefined()

    await setup.data.session.message.loadMore("ses_cap", { maxRows: 30 })
    expect(decode(cursors[2])).toMatchObject({ id: "msg_51", direction: "next" })
  } finally {
    setup.dispose()
  }
})

test.each(["success", "failure", "cancel", "cancel-retry", "cancel-page", "join-cancel", "join-failure"])(
  "bulk history (%s)",
  async (mode) => {
    const messages = [1, 2, 3].map((index) => ({
      id: `msg_${index}`,
      type: "user",
      text: `Message ${index}`,
      time: { created: index },
    }))
    const release = Promise.withResolvers<void>()
    const controller = new AbortController()
    const requests: URL[] = []
    const publications: string[][] = []
    const api = Vulkara.make({
      baseUrl: "http://vulkara.local",
      fetch: async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input))
        requests.push(url)
        const cursor = url.searchParams.get("cursor")
        if (!cursor) return Response.json({ data: [messages[2]], cursor: { next: "recent" } })
        if (cursor === "recent") {
          if (mode.startsWith("join")) await release.promise
          if (mode === "join-failure") return Response.json({ message: "offline" }, { status: 503 })
          return Response.json({ data: [messages[2], messages[1]], cursor: { next: "oldest" } })
        }
        if (cursor === "oldest") return Response.json({ data: [messages[0]], cursor: { next: "empty" } })
        expect(init?.signal).toBe(requests.length === 4 ? controller.signal : undefined)
        await release.promise
        if (mode === "failure") return Response.json({ message: "offline" }, { status: 503 })
        return Response.json({ data: [], cursor: {} })
      },
    })
    const setup = createRoot((dispose) => {
      const data = createData({
        api: () => api,
        directory: "/project",
        event: { on: () => () => {}, listen: () => () => {} },
      })
      return { data, dispose }
    })

    try {
      await setup.data.session.message.sync("ses_refresh")
      const newest = setup.data.session.message.get("ses_refresh", "msg_3")
      const load = setup.data.session.message.loadMore(
        "ses_refresh",
        mode.startsWith("join")
          ? undefined
          : {
              all: true,
              signal: controller.signal,
              beforePublish: () => {
                publications.push(setup.data.session.message.list("ses_refresh").map((message) => message.id))
                expect(setup.data.session.message.get("ses_refresh", "msg_3")).toBe(newest)
              },
            },
      )
      const joined = setup.data.session.message.loadMore("ses_refresh", { all: true, signal: controller.signal })
      const settled = Promise.allSettled([load, joined])
      if (mode.startsWith("join")) {
        await wait(() => requests.length === 2)
        expect(getEventListeners(controller.signal, "abort")).toHaveLength(1)
        controller.abort()
        let cancelled = false
        void joined.then(() => {
          cancelled = true
        })
        await wait(() => cancelled)
        expect(setup.data.session.message.loading("ses_refresh")).toBe(true)
        expect(getEventListeners(controller.signal, "abort")).toHaveLength(0)
        release.resolve()
        expect((await settled).map((result) => result.status)).toEqual(
          mode === "join-failure" ? ["rejected", "fulfilled"] : ["fulfilled", "fulfilled"],
        )
        expect(requests.at(-1)?.searchParams.get("limit")).toBe("20")
        expect(requests).toHaveLength(2)
        expect(setup.data.session.message.more("ses_refresh")).toBe(true)
        expect(setup.data.session.message.list("ses_refresh").map((message) => message.id)).toEqual(
          mode === "join-failure" ? ["msg_3"] : ["msg_2", "msg_3"],
        )
        return
      }
      await wait(() => requests.length === 4)
      expect(setup.data.session.message.loading("ses_refresh")).toBe(true)
      expect(setup.data.session.message.list("ses_refresh").map((message) => message.id)).toEqual(["msg_3"])
      expect(requests.slice(1).map((url) => url.searchParams.get("limit"))).toEqual(["200", "200", "200"])
      if (mode.startsWith("cancel")) controller.abort()
      const retry =
        mode === "cancel-retry" || mode === "cancel-page"
          ? setup.data.session.message.loadMore("ses_refresh", mode === "cancel-retry" ? { all: true } : undefined)
          : undefined
      release.resolve()
      expect((await settled).map((result) => result.status)).toEqual(
        mode === "failure" ? ["rejected", "rejected"] : ["fulfilled", "fulfilled"],
      )
      await retry
      const success = mode === "success" || mode === "cancel-retry"
      expect(setup.data.session.message.loading("ses_refresh")).toBe(false)
      expect(setup.data.session.message.more("ses_refresh")).toBe(!success)
      expect(setup.data.session.message.list("ses_refresh").map((message) => message.id)).toEqual(
        success ? ["msg_1", "msg_2", "msg_3"] : mode === "cancel-page" ? ["msg_2", "msg_3"] : ["msg_3"],
      )
      expect(setup.data.session.message.get("ses_refresh", "msg_3")).toBe(newest)
      expect(requests).toHaveLength(mode === "cancel-retry" ? 7 : mode === "cancel-page" ? 5 : 4)
      if (mode === "cancel-page") expect(requests.at(-1)?.searchParams.get("limit")).toBe("20")
      expect(publications).toEqual(mode === "success" ? [["msg_3"]] : [])
      expect(getEventListeners(controller.signal, "abort")).toHaveLength(0)
    } finally {
      release.resolve()
      setup.dispose()
    }
  },
)

test.each([
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.execution.started",
  "session.deleted",
] as const)("preserves %s activity when an older snapshot arrives", async (type) => {
  const release = Promise.withResolvers<void>()
  const requested = Promise.withResolvers<void>()
  const setup = activityFixture(async () => {
    requested.resolve()
    await release.promise
    return Response.json({
      data: {
        ...(type === "session.execution.started" ? {} : { ses_refresh: { type: "running" } }),
        ses_hydrated: { type: "running" },
      },
    })
  })

  try {
    if (type !== "session.execution.started") setup.data.session.setStatus("ses_refresh", "running")
    setup.emit({ type: "server.connected", data: {} })
    await requested.promise
    setup.emit({
      id: "evt_activity",
      created: 2,
      type,
      durable: { aggregateID: "ses_refresh", seq: 2, version: 1 },
      data: {
        sessionID: "ses_refresh",
        reason: "user",
        ...(type === "session.execution.failed"
          ? { error: { type: "provider.no-route", message: "Model unavailable: opencode/gpt-5.2" } }
          : {}),
      },
    })
    expect(setup.data.session.status("ses_refresh")).toBe(type === "session.execution.started" ? "running" : "idle")
    if (type === "session.execution.failed") {
      expect(setup.data.session.message.list("ses_refresh").at(-1)).toEqual({
        id: "msg_activity",
        type: "idle",
        outcome: "failed",
        error: { type: "provider.no-route", message: "Model unavailable: opencode/gpt-5.2" },
        time: { created: 2 },
      })
    }
    release.resolve()
    await wait(() => setup.data.session.status("ses_hydrated") === "running")
    expect(setup.data.session.status("ses_refresh")).toBe(type === "session.execution.started" ? "running" : "idle")
  } finally {
    release.resolve()
    setup.dispose()
  }
})

test("adds running sessions created while disconnected to their family", async () => {
  const root = { ...session(0), id: "ses_root" }
  const child = { ...session(0), id: "ses_child", parentID: "ses_root" }
  const setup = activityFixture(() => Response.json({ data: { ses_child: { type: "running" } } }), [child])

  try {
    setup.data.session.remember(root)
    setup.emit({ type: "server.connected", data: {} })
    await wait(() => setup.data.session.family("ses_root").includes("ses_child"))
    expect(setup.data.session.status("ses_child")).toBe("running")
  } finally {
    setup.dispose()
  }
})

test("ignores activity snapshots from an older connection", async () => {
  const reads: ReturnType<typeof Promise.withResolvers<Response>>[] = []
  const setup = activityFixture(() => {
    const read = Promise.withResolvers<Response>()
    reads.push(read)
    return read.promise
  })

  try {
    setup.emit({ type: "server.connected", data: {} })
    await wait(() => reads.length === 1)
    setup.emit({ type: "server.connected", data: {} })
    await wait(() => reads.length === 2)
    reads[1]?.resolve(Response.json({ data: { ses_new: { type: "running" } } }))
    await wait(() => setup.data.session.status("ses_new") === "running")
    reads[0]?.resolve(Response.json({ data: { ses_old: { type: "running" } } }))
    await Bun.sleep(20)
    expect(setup.data.session.status("ses_new")).toBe("running")
    expect(setup.data.session.status("ses_old")).toBe("idle")
  } finally {
    reads.forEach((read) => read.resolve(Response.json({ data: {} })))
    setup.dispose()
  }
})

test("projects background user shell metadata from durable shell data", () => {
  const setup = activityFixture(() => Response.json({ data: {} }))
  try {
    setup.emit({
      id: "evt_user_shell",
      created: 1,
      type: "session.shell.started",
      durable: { aggregateID: "ses_refresh", seq: 1, version: 1 },
      data: {
        sessionID: "ses_refresh",
        shell: {
          id: "sh_user",
          status: "running",
          command: "pwd",
          cwd: "/project",
          shell: "/bin/sh",
          file: "/project/shell.out",
          metadata: { sessionID: "ses_refresh", background: true },
          time: { started: 1 },
        },
      },
    })
    expect(setup.data.session.message.list("ses_refresh")).toMatchObject([
      { type: "shell", shellID: "sh_user", status: "running", metadata: { background: true } },
    ])
  } finally {
    setup.dispose()
  }
})

function modelInfo(name: string): ModelInfo {
  return {
    id: "chat",
    modelID: "chat",
    providerID: "company",
    name,
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    variants: [],
    time: { released: 0 },
    cost: [],
    status: "active",
    enabled: true,
    limit: { context: 8192, output: 1024 },
  }
}

function activityFixture(read: () => Response | Promise<Response>, sessions: SessionInfo[] = []) {
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const api = Vulkara.make({
    baseUrl: "http://vulkara.local",
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init)
      const path = new URL(request.url).pathname
      if (path === "/api/session/active") return read()
      const known = sessions.find((item) => path === `/api/session/${item.id}`)
      if (known) return Response.json({ data: known })
      if (path === "/api/project") return Response.json([])
      if (path === "/api/location") return Response.json({ directory: "/project" })
      return Response.json({ location: { directory: "/project" }, data: { branch: "main" } })
    },
  })
  return createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
    }),
    emit: (details: VulkaraEvent) => listeners.forEach((listener) => listener({ name: details.type, details })),
    dispose,
  }))
}

test("restores a remembered row in session order instead of by message id", async () => {
  const rows = Array.from({ length: 80 }, (_, index) => ({
    id: `msg_${String(index + 1).padStart(3, "0")}`,
    type: "user",
    text: `row ${index + 1}`,
    time: { created: index + 1 },
  }))
  const api = Vulkara.make({
    baseUrl: "http://vulkara.local",
    fetch: async (input, init) => {
      const url = new URL((input instanceof Request ? input : new Request(input, init)).url)
      if (url.pathname === "/api/session/ses_refresh/message/msg_zzz")
        return Response.json({ data: { id: "msg_zzz", type: "user", text: "restored", time: { created: 0 } } })
      if (url.pathname === "/api/session/ses_refresh/message") {
        if (url.searchParams.get("cursor"))
          return Response.json({
            data: [{ id: "msg_000", type: "user", text: "oldest", time: { created: 0 } }],
            cursor: {},
          })
        return Response.json({ data: [...rows].reverse(), cursor: {} })
      }
      return Response.json({ data: [], cursor: {} })
    },
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      initialMessageLimit: () => 80,
      event: { on: () => () => {}, listen: () => () => {} },
    }),
    dispose,
  }))
  try {
    await setup.data.session.message.sync("ses_refresh")
    expect(await setup.data.session.message.loadAround("ses_refresh", "msg_zzz")).toBe("loaded")
    // The anchor's id is newer than every loaded row, but it opens the transcript: never sort by id.
    const ids = setup.data.session.message.list("ses_refresh").map((message) => message.id)
    expect(ids).toEqual(["msg_000", "msg_zzz", ...rows.map((row) => row.id)])
    expect(new Set(ids).size).toBe(ids.length)
  } finally {
    setup.dispose()
  }
})

async function wait(check: () => boolean) {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > 2_000) throw new Error("Timed out waiting for condition")
    await Bun.sleep(10)
  }
}

function transcriptFixture(fetch: (request: Request) => Promise<Response>) {
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const api = Vulkara.make({
    baseUrl: "http://vulkara.local",
    fetch: (input, init) => fetch(input instanceof Request ? input : new Request(input, init)),
  })
  return createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
    }),
    emit: (event: VulkaraEvent) => listeners.forEach((listener) => listener({ name: event.type, details: event })),
    dispose,
  }))
}

const later = (id: string, created: number) => ({ id, type: "user", text: "Later", time: { created } })

test("keeps a delivered row out of the window tail when its enqueue echo was lost", async () => {
  const page: unknown[] = []
  const setup = transcriptFixture(async (request) => {
    if (request.url.endsWith("/prompt"))
      return Response.json({
        data: {
          id: "msg_first",
          sessionID: "ses_order",
          type: "user",
          delivery: "steer",
          time: { created: 2 },
          payload: { text: "First" },
        },
      })
    return Response.json({ data: page, cursor: {} })
  })
  try {
    await setup.data.session.prompt({ sessionID: "ses_order", id: "msg_first", text: "First" })
    // The enqueue echo is lost, so only delivery settles the row's place.
    setup.emit({
      id: "evt_delivered",
      type: "session.inbox.delivered",
      created: 2,
      durable: { aggregateID: "ses_order", seq: 1, version: 1 },
      data: { sessionID: "ses_order", inboxID: "msg_first" },
    })
    // The transcript has moved past the window that would hold that row.
    // Newest first, as the transcript read returns it.
    page.push(later("msg_later_2", 4), later("msg_later_1", 3))
    await setup.data.session.message.sync("ses_order")
    expect(setup.data.session.message.list("ses_order").map((message) => message.id)).toEqual([
      "msg_later_1",
      "msg_later_2",
    ])
  } finally {
    setup.dispose()
  }
})

test("fills a page under a hole where it belongs instead of at the head of the transcript", async () => {
  const rows = Array.from({ length: 10 }, (_, index) => ({
    id: `msg_t${index + 1}`,
    type: "user" as const,
    text: `row ${index + 1}`,
    time: { created: index + 1 },
  }))
  const encode = (id: string, order: "asc" | "desc", direction: "previous" | "next") =>
    Buffer.from(JSON.stringify({ id, order, direction })).toString("base64url")
  // Mirrors the server's list: a "previous" cursor flips the requested order and reads the page before the anchor.
  const readPage = (cursor: string | null) => {
    const decoded = cursor
      ? (JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as {
          id: string
          order: "asc" | "desc"
          direction: "previous" | "next"
        })
      : undefined
    const order =
      decoded && decoded.direction === "previous"
        ? decoded.order === "asc"
          ? "desc"
          : "asc"
        : (decoded?.order ?? "desc")
    const anchor = decoded ? rows.findIndex((row) => row.id === decoded.id) : rows.length
    const boundary = order === "asc" ? rows.slice(anchor + 1) : rows.slice(0, anchor)
    const ordered = order === "desc" ? boundary.toReversed() : boundary
    const page = ordered.slice(0, 20)
    return { data: decoded?.direction === "previous" ? page.toReversed() : page, cursor: {} }
  }
  const cursors: string[] = []
  const api = Vulkara.make({
    baseUrl: "http://vulkara.local",
    fetch: async (input, init) => {
      const url = new URL((input instanceof Request ? input : new Request(input, init)).url)
      const anchorID = url.pathname.match(/^\/api\/session\/ses_hole\/message\/(msg_t\d+)$/)?.[1]
      if (anchorID) return Response.json({ data: rows.find((row) => row.id === anchorID) })
      if (url.pathname === "/api/session/ses_hole/message") {
        const cursor = url.searchParams.get("cursor")
        if (cursor) cursors.push(cursor)
        const page = readPage(cursor)
        if (cursor) return Response.json(page)
        // A first read keeps only the newest four rows.
        return Response.json({
          data: rows.slice(-4).toReversed(),
          cursor: { next: encode("msg_t7", "desc", "next") },
        })
      }
      return Response.json({ data: [], cursor: {} })
    },
  })
  const setup = createRoot((dispose) => {
    const data = createData({
      api: () => api,
      directory: "/project",
      initialMessageLimit: () => 4,
      event: { on: () => () => {}, listen: () => () => {} },
    })
    return { data, dispose }
  })
  try {
    const data = setup.data
    await data.session.message.sync("ses_hole")
    // The remembered row is far behind the newest window, so the restore page leaves a hole above t7.
    await data.session.message.loadAround("ses_hole", "msg_t3")
    expect(data.session.message.list("ses_hole").map((message) => message.id)).toEqual([
      "msg_t1",
      "msg_t2",
      "msg_t3",
      "msg_t7",
      "msg_t8",
      "msg_t9",
      "msg_t10",
    ])
    // The gap names the rows between the restored page and the newest window, so scrolling toward it can
    // page them in instead of skipping them.
    expect(data.session.message.gap("ses_hole")).toEqual({ after: "msg_t3", before: "msg_t7" })
    // The restore moves the head behind the newest window: paging resumes above the restored row, not from the
    // cursor that still followed the newest window's tail. Asking from the tail would answer with rows inside the
    // hole, which land below the reader and never reach the top of the transcript.
    await data.session.message.loadMore("ses_hole")
    expect(JSON.parse(Buffer.from(cursors.at(-1) ?? "", "base64url").toString("utf8"))).toMatchObject({
      id: "msg_t1",
      direction: "next",
    })
    expect(data.session.message.more("ses_hole")).toBe(false)
    expect(data.session.message.list("ses_hole").map((message) => message.id)).toEqual([
      "msg_t1",
      "msg_t2",
      "msg_t3",
      "msg_t7",
      "msg_t8",
      "msg_t9",
      "msg_t10",
    ])
    // A later restore into the hole still lands beside its known neighbours instead of at the head.
    await data.session.message.loadAround("ses_hole", "msg_t5")
    expect(data.session.message.list("ses_hole").map((message) => message.id)).toEqual([
      "msg_t1",
      "msg_t2",
      "msg_t3",
      "msg_t4",
      "msg_t5",
      "msg_t7",
      "msg_t8",
      "msg_t9",
      "msg_t10",
    ])
  } finally {
    setup.dispose()
  }
})

test("pages a restored hole in order toward the newest window", async () => {
  const rows = Array.from({ length: 12 }, (_, index) => ({
    id: `msg_n${index + 1}`,
    type: "user" as const,
    text: `row ${index + 1}`,
    time: { created: index + 1 },
  }))
  const api = Vulkara.make({
    baseUrl: "http://vulkara.local",
    fetch: async (input, init) => {
      const url = new URL((input instanceof Request ? input : new Request(input, init)).url)
      const anchorID = url.pathname.match(/^\/api\/session\/ses_gap\/message\/(msg_n\d+)$/)?.[1]

      if (anchorID) return Response.json({ data: rows.find((row) => row.id === anchorID) })
      if (url.pathname === "/api/session/ses_gap/message") {
        const cursor = url.searchParams.get("cursor")

        if (!cursor) return Response.json({ data: rows.slice(-4).toReversed(), cursor: {} })

        const decoded = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as {
          order: "asc" | "desc"
          direction: "previous" | "next"
        }
        const order =
          decoded.direction === "previous"
            ? decoded.order === "asc"
              ? "desc"
              : "asc"
            : decoded.order
        const anchor = rows.findIndex((row) => row.id === decoded.id)
        const boundary = order === "asc" ? rows.slice(anchor + 1) : rows.slice(0, anchor)
        const ordered = order === "desc" ? boundary.toReversed() : boundary
        // A short page keeps the hole open across two reads.
        const page = ordered.slice(0, 3)

        return Response.json({ data: decoded.direction === "previous" ? page.toReversed() : page, cursor: {} })
      }
      return Response.json({ data: [], cursor: {} })
    },
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      initialMessageLimit: () => 4,
      event: { on: () => () => {}, listen: () => () => {} },
    }),
    dispose,
  }))
  try {
    const data = setup.data
    await data.session.message.sync("ses_gap")
    await data.session.message.loadAround("ses_gap", "msg_n3")

    // The anchor page stops at n3 and the newest window starts at n9: n4..n8 are unloaded and named as a hole.
    expect(data.session.message.list("ses_gap").map((message) => message.id)).toEqual([
      "msg_n1",
      "msg_n2",
      "msg_n3",
      "msg_n9",
      "msg_n10",
      "msg_n11",
      "msg_n12",
    ])
    expect(data.session.message.gap("ses_gap")).toEqual({ after: "msg_n3", before: "msg_n9" })

    // Each read lands right after the hole's older edge, so the rows render in session order, never at the head.
    expect(await data.session.message.loadNewer("ses_gap")).toBe("loaded")
    expect(data.session.message.list("ses_gap").map((message) => message.id)).toEqual([
      "msg_n1",
      "msg_n2",
      "msg_n3",
      "msg_n4",
      "msg_n5",
      "msg_n6",
      "msg_n9",
      "msg_n10",
      "msg_n11",
      "msg_n12",
    ])
    expect(data.session.message.gap("ses_gap")).toEqual({ after: "msg_n6", before: "msg_n9" })

    // Switching back to the session restores the same row: a page that lands on rows the transcript already
    // holds says nothing about the hole an earlier page opened, so the hole survives the reactivation.
    await data.session.message.loadAround("ses_gap", "msg_n3")
    expect(data.session.message.gap("ses_gap")).toEqual({ after: "msg_n6", before: "msg_n9" })

    // The read that reaches the newest window closes the hole: a scroll past it can no longer skip rows.
    expect(await data.session.message.loadNewer("ses_gap")).toBe("done")
    expect(data.session.message.list("ses_gap").map((message) => message.id)).toEqual(rows.map((row) => row.id))
    expect(data.session.message.gap("ses_gap")).toBeUndefined()
    expect(await data.session.message.loadNewer("ses_gap")).toBe("none")
  } finally {
    setup.dispose()
  }
})

test("opens the newest window at its first prompt so a restored seam is a question", async () => {
  const types = [
    "user",
    "assistant",
    "user",
    "assistant",
    "assistant",
    "user",
    "assistant",
    "assistant",
    "assistant",
    "assistant",
    "user",
    "assistant",
  ] as const
  const rows = types.map((type, index) => ({
    id: `msg_s${index + 1}`,
    type,
    text: `row ${index + 1}`,
    time: { created: index + 1 },
  }))
  const api = Vulkara.make({
    baseUrl: "http://vulkara.local",
    fetch: async (input, init) => {
      const url = new URL((input instanceof Request ? input : new Request(input, init)).url)
      const anchorID = url.pathname.match(/^\/api\/session\/ses_seam\/message\/(msg_s\d+)$/)?.[1]

      if (anchorID) return Response.json({ data: rows.find((row) => row.id === anchorID) })
      if (url.pathname !== "/api/session/ses_seam/message") return Response.json({ data: [], cursor: {} })

      const cursor = url.searchParams.get("cursor")

      if (!cursor) return Response.json({ data: rows.slice(-4).toReversed(), cursor: {} })
      const decoded = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as {
        id: string
        order: "asc" | "desc"
        direction: "previous" | "next"
      }
      const order =
        decoded.direction === "previous"
          ? decoded.order === "asc"
            ? "desc"
            : "asc"
          : decoded.order
      const anchor = rows.findIndex((row) => row.id === decoded.id)
      const boundary = order === "asc" ? rows.slice(anchor + 1) : rows.slice(0, anchor)
      const ordered = order === "desc" ? boundary.toReversed() : boundary
      const page = ordered.slice(0, 3)

      return Response.json({ data: decoded.direction === "previous" ? page.toReversed() : page, cursor: {} })
    },
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      initialMessageLimit: () => 4,
      event: { on: () => () => {}, listen: () => () => {} },
    }),
    dispose,
  }))
  try {
    const data = setup.data
    await data.session.message.sync("ses_seam")
    await data.session.message.loadAround("ses_seam", "msg_s3")

    // The newest window opens mid-reply (s9, s10): the prompt it answers sits inside the hole. The transcript stops
    // at that window's first prompt instead, so the seam the reader scrolls into is a question rather than the tail
    // of an answer whose prompt is missing.
    expect(data.session.message.list("ses_seam").map((message) => message.id)).toEqual([
      "msg_s1",
      "msg_s2",
      "msg_s3",
      "msg_s11",
      "msg_s12",
    ])
    expect(data.session.message.gap("ses_seam")).toEqual({ after: "msg_s3", before: "msg_s11" })

    // The tail trimmed off the newest window is part of the hole now, so the fill reads it back in session order.
    expect(await data.session.message.loadNewer("ses_seam")).toBe("loaded")
    expect(await data.session.message.loadNewer("ses_seam")).toBe("loaded")
    expect(await data.session.message.loadNewer("ses_seam")).toBe("done")
    expect(data.session.message.list("ses_seam").map((message) => message.id)).toEqual(rows.map((row) => row.id))
    expect(data.session.message.gap("ses_seam")).toBeUndefined()
  } finally {
    setup.dispose()
  }
})

test("projects a live step title into assistant metadata without disturbing text", async () => {
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const api = Vulkara.make({
    baseUrl: "http://vulkara.local",
    fetch: async () =>
      Response.json({
        data: [
          {
            id: "msg_assistant",
            type: "assistant",
            agent: "build",
            model: { providerID: "provider", id: "model" },
            metadata: { keep: true },
            time: { created: 1 },
            content: [],
          },
        ],
        cursor: {},
      }),
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
    }),
    dispose,
  }))
  const emit = (event: VulkaraEvent) => listeners.forEach((listener) => listener({ name: event.type, details: event }))

  try {
    await setup.data.session.message.sync("ses_refresh")
    emit({
      id: "evt_text_started",
      created: 2,
      type: "session.text.started",
      durable: { aggregateID: "ses_refresh", seq: 1, version: 1 },
      data: { sessionID: "ses_refresh", assistantMessageID: "msg_assistant", ordinal: 0 },
    })
    emit({
      id: "evt_text_title",
      created: 3,
      type: "session.text.delta",
      data: {
        sessionID: "ses_refresh",
        assistantMessageID: "msg_assistant",
        ordinal: 0,
        delta: "",
        stepTitle: "正在读取",
      },
    })

    expect(setup.data.session.message.get("ses_refresh", "msg_assistant")).toMatchObject({
      metadata: { keep: true, stepTitle: "正在读取" },
      content: [{ type: "text", text: "" }],
    })

    const metadata = setup.data.session.message.get("ses_refresh", "msg_assistant")?.metadata
    emit({
      id: "evt_text_body",
      created: 4,
      type: "session.text.delta",
      data: {
        sessionID: "ses_refresh",
        assistantMessageID: "msg_assistant",
        ordinal: 0,
        delta: "正文",
        stepTitle: "正在读取",
      },
    })
    expect(setup.data.session.message.get("ses_refresh", "msg_assistant")?.metadata).toBe(metadata)
    expect(setup.data.session.message.get("ses_refresh", "msg_assistant")?.content[0]).toMatchObject({
      type: "text",
      text: "正文",
    })

    emit({
      id: "evt_text_ended",
      created: 5,
      type: "session.text.ended",
      durable: { aggregateID: "ses_refresh", seq: 2, version: 1 },
      data: {
        sessionID: "ses_refresh",
        assistantMessageID: "msg_assistant",
        ordinal: 0,
        text: "正文完成",
        stepTitle: "读取配置",
      },
    })
    expect(setup.data.session.message.get("ses_refresh", "msg_assistant")).toMatchObject({
      metadata: { keep: true, stepTitle: "读取配置" },
      content: [{ type: "text", text: "正文完成" }],
    })

    emit({
      id: "evt_step_titled",
      created: 6,
      type: "session.step.titled",
      durable: { aggregateID: "ses_refresh", seq: 3, version: 1 },
      data: {
        sessionID: "ses_refresh",
        assistantMessageID: "msg_assistant",
        title: "生成的标题",
      },
    })
    expect(setup.data.session.message.get("ses_refresh", "msg_assistant")).toMatchObject({
      metadata: { keep: true, stepTitle: "生成的标题" },
      content: [{ type: "text", text: "正文完成" }],
    })
  } finally {
    setup.dispose()
  }
})

test("records a step title carried by step.started", async () => {
  const listeners = new Set<Parameters<CreateDataInput["event"]["listen"]>[0]>()
  const api = Vulkara.make({
    baseUrl: "http://vulkara.local",
    fetch: async () => Response.json({ data: [], cursor: {} }),
  })
  const setup = createRoot((dispose) => ({
    data: createData({
      api: () => api,
      directory: "/project",
      event: {
        on: () => () => {},
        listen(handler) {
          listeners.add(handler)
          return () => listeners.delete(handler)
        },
      },
    }),
    dispose,
  }))
  const emit = (event: VulkaraEvent) => listeners.forEach((listener) => listener({ name: event.type, details: event }))

  try {
    await setup.data.session.message.sync("ses_started_title")
    emit({
      id: "evt_step_started",
      created: 2,
      type: "session.step.started",
      durable: { aggregateID: "ses_started_title", seq: 1, version: 1 },
      data: {
        sessionID: "ses_started_title",
        assistantMessageID: "msg_started_title",
        agent: "build",
        model: { providerID: "provider", id: "model" },
        title: "排查并发流式热点",
        started: 2,
      },
    })

    expect(setup.data.session.message.get("ses_started_title", "msg_started_title")).toMatchObject({
      metadata: { stepTitle: "排查并发流式热点" },
      content: [],
    })
  } finally {
    setup.dispose()
  }
})
