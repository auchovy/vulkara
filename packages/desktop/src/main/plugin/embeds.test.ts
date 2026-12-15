import { describe, expect, test } from "bun:test"
import { EventEmitter } from "node:events"
import type { BrowserWindow, ImageView, Screen, WebContentsView } from "electron"
import type { BridgeLayout } from "@vulkara/vkx/gui/host"
import { createEmbedRegistry } from "./embeds-registry"
import type { Instance } from "./lifecycle"

function fakeScreen() {
  const events = new EventEmitter()

  // SAFETY: the registry only calls getDisplayMatching, on, and off on the screen.
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- see SAFETY above
  const screen = {
    getDisplayMatching: () => ({ scaleFactor: 1 }),
    on: events.on.bind(events),
    off: events.off.bind(events),
  } as unknown as Screen

  return { screen, events }
}

type Child = WebContentsView | ImageView

function fakeWindow(id = 1) {
  const events = new EventEmitter()
  const children: Array<Child> = []
  let destroyed = false

  const window = {
    id,
    contentView: {
      addChildView(view: Child) {
        children.push(view)
      },
      removeChildView(view: Child) {
        const index = children.indexOf(view)

        if (index >= 0) children.splice(index, 1)
      },
    },
    webContents: { getZoomFactor: () => 1 },
    isDestroyed: () => destroyed,
    getContentSize: () => [800, 600],
    getBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }),
    on: events.on.bind(events),
    off: events.off.bind(events),
    once: events.once.bind(events),
  }

  return {
    // SAFETY: the registry only touches the members listed above.
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- see SAFETY above
    window: window as unknown as BrowserWindow,
    events,
    children,
    destroy() {
      destroyed = true
      // 真实窗口销毁时 contentView 会随窗口一起消失。
      children.length = 0
      events.emit("closed")
    },
    listenerCount: (event: string) => events.listenerCount(event),
  }
}

function fakeView() {
  let visible = false
  let destroyed = false
  let captures = 0
  const closed: Array<{ waitForBeforeUnload: boolean }> = []

  const view = {
    setVisible(next: boolean) {
      visible = next
    },
    getVisible: () => visible,
    setBounds: () => {},
    webContents: {
      isDestroyed: () => destroyed,
      close(options: { waitForBeforeUnload: boolean }) {
        closed.push(options)
        destroyed = true
      },
      getZoomFactor: () => 1,
      async capturePage() {
        captures++

        return { isEmpty: () => false }
      },
    },
  }

  return {
    // SAFETY: the registry only touches the members listed above.
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- see SAFETY above
    view: view as unknown as WebContentsView,
    closed,
    captures: () => captures,
  }
}

function fakeCorner() {
  let visible = false

  const corner = {
    setBackgroundBlur: () => {},
    setVisible(next: boolean) {
      visible = next
    },
    setBounds: () => {},
    setImage: () => {},
    visible: () => visible,
  }

  // SAFETY: the registry only calls the ImageView methods present on this object.
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- see SAFETY above
  return corner as unknown as ImageView
}

function setup() {
  const screen = fakeScreen()

  const registry = createEmbedRegistry({
    screen: screen.screen,
    createCorner: () => fakeCorner(),
    createImages: () => [],
  })

  return { screen, registry }
}

// SAFETY: embeds only compare the owner identity and never read its fields.
// oxlint-disable-next-line anti-slop/no-chained-type-assertions -- see SAFETY above
const ownerA = {} as Instance

// SAFETY: embeds only compare the owner identity and never read its fields.
// oxlint-disable-next-line anti-slop/no-chained-type-assertions -- see SAFETY above
const ownerB = {} as Instance

describe("plugin embeds lifecycle", () => {
  test("dispose removes the views, closes webContents, and detaches window listeners exactly once", async () => {
    const { screen, registry } = setup()
    const win = fakeWindow()
    const view = fakeView()
    const embed = registry.create(ownerA, view.view, win.window)

    expect(win.children).toHaveLength(3)
    expect(win.children[0]).toBe(view.view)
    expect(screen.events.listenerCount("display-metrics-changed")).toBe(1)
    expect(win.listenerCount("resize")).toBe(1)
    expect(win.listenerCount("move")).toBe(1)
    expect(win.listenerCount("closed")).toBe(1)

    // 展示、布局与画布捕获在释放前正常工作。
    registry.layout(win.window.id, embed.id, {
      visible: true,
      bounds: { x: 0, y: 0, width: 400, height: 300 },
    } satisfies BridgeLayout)
    embed.show(true)
    expect(await embed.capture()).toBeDefined()
    expect(view.captures()).toBe(1)

    embed.dispose()
    expect(win.children).toEqual([])
    expect(view.closed).toEqual([{ waitForBeforeUnload: false }])
    expect(screen.events.listenerCount("display-metrics-changed")).toBe(0)
    expect(win.listenerCount("resize")).toBe(0)
    expect(win.listenerCount("move")).toBe(0)
    expect(win.listenerCount("closed")).toBe(0)

    // 三条释放路径重复执行都必须是幂等的。
    embed.dispose()
    registry.releaseOwner(ownerA)
    registry.releaseWindow(win.window.id)
    expect(view.closed).toHaveLength(1)
    expect(await embed.capture()).toBeUndefined()
    expect(view.captures()).toBe(1)
  })

  test("keeps window listeners while another embed remains and reattaches after all release", () => {
    const { screen, registry } = setup()
    const win = fakeWindow()
    const first = fakeView()
    const second = fakeView()
    const one = registry.create(ownerA, first.view, win.window)
    registry.create(ownerB, second.view, win.window)

    expect(screen.events.listenerCount("display-metrics-changed")).toBe(1)
    expect(win.listenerCount("resize")).toBe(1)

    one.dispose()
    expect(first.closed).toHaveLength(1)
    expect(second.closed).toHaveLength(0)
    expect(win.children).toHaveLength(3)
    expect(win.listenerCount("resize")).toBe(1)
    expect(screen.events.listenerCount("display-metrics-changed")).toBe(1)

    registry.releaseOwner(ownerB)
    expect(second.closed).toHaveLength(1)
    expect(win.children).toEqual([])
    expect(win.listenerCount("resize")).toBe(0)
    expect(screen.events.listenerCount("display-metrics-changed")).toBe(0)

    // 全部释放后新创建的嵌入视图要重新绑定监听，不能沿用已经移除的监听状态。
    const third = fakeView()
    registry.create(ownerA, third.view, win.window)
    expect(win.listenerCount("resize")).toBe(1)
    expect(screen.events.listenerCount("display-metrics-changed")).toBe(1)
    registry.releaseWindow(win.window.id)
    expect(third.closed).toHaveLength(1)
  })

  test("releases only the matching owner and cleans up when the window closes", () => {
    const { screen, registry } = setup()
    const firstWindow = fakeWindow(1)
    const secondWindow = fakeWindow(2)
    const first = fakeView()
    const second = fakeView()
    registry.create(ownerA, first.view, firstWindow.window)
    registry.create(ownerA, second.view, secondWindow.window)

    registry.releaseOwner(ownerA)
    expect(first.closed).toHaveLength(1)
    expect(second.closed).toHaveLength(1)
    expect(screen.events.listenerCount("display-metrics-changed")).toBe(0)

    const third = fakeView()
    registry.create(ownerB, third.view, secondWindow.window)
    expect(secondWindow.listenerCount("resize")).toBe(1)
    expect(screen.events.listenerCount("display-metrics-changed")).toBe(1)

    // 窗口关闭事件本身就会释放嵌入，宿主随后调用 releaseWindow 也不应重复关闭页面。
    secondWindow.destroy()
    expect(third.closed).toHaveLength(1)
    expect(secondWindow.children).toEqual([])
    expect(secondWindow.listenerCount("resize")).toBe(0)
    expect(screen.events.listenerCount("display-metrics-changed")).toBe(0)
    registry.releaseWindow(secondWindow.window.id)
    expect(third.closed).toHaveLength(1)
  })
})
