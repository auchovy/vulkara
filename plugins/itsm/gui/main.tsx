import { Command, MainSurface, Plugin, Style } from "@vulkara/vkx/gui"
import { Vulkara } from "@vulkara/client"
import { Itsm } from "../src/rpc.js"
import { catalog } from "./i18n.js"
import { ItsmPage } from "./ipc.js"
import { Page } from "./page.js"
import { createPageMemory } from "./memory.js"
import { createRoute } from "./route.js"
import { css } from "./styles.js"

/** 服务端还没连上时窗口看到的样子：三块都是空的，不是错误。 */
const Empty: Itsm.Snapshot = { time: 0, templates: [], profiles: [], runs: [], flows: [], live: null }

/**
 * 一级导航行的图标：16 栅格的单色夹板，由插件自己提供，宿主不查它的图标目录。
 * 夹子必须实心——描边版在 16px 会和板身顶边糊成一条横杠，整个图标退化成一块圆角矩形。
 * 包围盒含描边是 2.935 1.785 → 13.065 14.215，中心 (8,8)。
 */
const GLYPH = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.33" stroke-linecap="round" stroke-linejoin="round"><rect x="3.4" y="3.55" width="9.2" height="10" rx="2.1"/><path d="M5.3 8H10.7M5.3 10.8H9.1"/></g><rect x="6.1" y="2.45" width="3.8" height="2.5" rx="1.1" fill="currentColor"/></svg>`

/**
 * 主进程半：把服务端的 RPC 事件折叠成每个窗口都能读的一份快照。
 *
 * 引擎在插件服务端跑（`bun:sqlite` 读验证码、本机 Chrome），窗口不能直接碰它；
 * 所以窗格的方法都转给服务端，服务端的 `changed` 事件再由这里推给窗口。
 */
const main: Plugin.MainSetup = (ctx) => {
  let snapshot: Itsm.Snapshot = Empty
  let alive = true
  let wake: (() => void) | undefined
  let started = false

  const provider = ctx.provide(ItsmPage, {
    state: () => {
      ensureListening()
      return snapshot
    },
    start: (input) => connected().start(input),
    stop: () => connected().stop({}),
    answer: (input) => connected().answer(input),
    saveFlow: (input) => connected().saveFlow(input),
    deleteFlow: (input) => connected().deleteFlow(input),
    saveProfile: (input) => connected().saveProfile(input),
    refresh: async () => {
      const next = await connected().snapshot({})
      publish(next)
      return next
    },
  })

  function publish(next: Itsm.Snapshot) {
    snapshot = next
    provider.changed()
  }

  /** 页面一订阅就开播；没有页面时不必占用一条事件连接。 */
  function ensureListening() {
    if (started) return
    started = true
    void listen()
  }

  function connected() {
    const endpoint = ctx.serverEndpoints.get("sidecar")
    if (endpoint === undefined) throw new Error(ctx.t("itsm.common.offline"))
    return Vulkara.make({ baseUrl: endpoint.url, headers: endpoint.headers }).rpc(Itsm.Definition)
  }

  function rpc() {
    const endpoint = ctx.serverEndpoints.get("sidecar")
    if (endpoint === undefined) return undefined
    return Vulkara.make({ baseUrl: endpoint.url, headers: endpoint.headers }).rpc(Itsm.Definition)
  }

  async function listen() {
    while (alive) {
      const found = rpc()
      if (found === undefined) {
        await pause(1000)
        continue
      }
      try {
        publish(await found.snapshot({}))
        for await (const event of found.events.subscribe("changed")) {
          if (!alive) return
          publish(event.data)
        }
      } catch (cause) {
        // 断线时保留上一份快照；第一份都还没到，就让人看见服务没连上。
        if (snapshot.templates.length === 0 && snapshot.runs.length === 0) {
          publish({ ...Empty, time: Date.now(), error: describe(cause) })
        }
      }
      if (!alive) return
      await pause(1500)
    }
  }

  function pause(ms: number) {
    return new Promise<void>((resolve) => {
      wake = resolve
      setTimeout(resolve, ms)
    })
  }

  ctx.onCleanup(() => {
    alive = false
    wake?.()
    provider.dispose()
  })
}

/** 窗口半：一级导航页 `/plugins/changhong.itsm/itsm`。 */
const setup: Plugin.Setup = (ctx) => {
  ctx.add(Style, css)
  const page = ctx.main(ItsmPage)
  // 开票页是插件内部的一层，返回也归插件：宿主的返回键在插件页面上先问这里。
  const route = createRoute()
  const memory = createPageMemory()

  ctx.add(Command, {
    id: "back",
    get title() {
      return ctx.t("itsm.common.back")
    },
    get group() {
      return ctx.t("itsm.page.title")
    },
    bind: "mod+[",
    // 只在开票页上抢这个键：宿主的返回按钮也绑着它，而一个键只认一条命令。首页上选择器不成立，键就还回宿主。
    scope: '.itsm-page[data-view="write"]',
    run: () => route.back(),
  })

  ctx.add(MainSurface, {
    id: "itsm",
    get title() {
      return ctx.t("itsm.page.title")
    },
    icon: GLYPH,
    order: 20,
    // 页面自带顶部工具条，所以让它顶到窗口上沿：宿主的导航列顶栏保留，工作区那条顶栏收起。
    fullBleed: true,
    badge: () => (page.state()?.live ? 1 : 0),
    render: () => <Page ctx={ctx} page={page} route={route} memory={memory} />,
  })
}

function describe(cause: unknown) {
  if (cause instanceof Error) return cause.message
  if (
    typeof cause === "object" &&
    cause !== null &&
    "message" in cause &&
    typeof cause.message === "string"
  ) {
    return cause.message
  }
  return String(cause)
}

export default Plugin.define({ main, setup, i18n: catalog })
