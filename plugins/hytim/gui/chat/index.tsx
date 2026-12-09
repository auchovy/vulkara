import { MainSurface, MenuItem, Panel, Style } from "@vulkara/vix/gui"
import type { Context, PanelTab } from "@vulkara/vix/gui"
import { Schema } from "effect"
import { createSignal } from "solid-js"
import { ChatIpc } from "./contract.js"
import { text } from "./i18n.js"
import { ChatPage } from "./page.js"
import { css } from "./styles.js"
import { RAIL_DEFAULT } from "./util.js"

/** 左栏宽度：拖动分隔线改，窗口记住上次的值。 */
const Layout = Schema.Struct({ listWidth: Schema.Number })

/** 右栏标签 id；宿主侧键是 `${ctx.id}:${PANEL_TAB}`。 */
const PANEL_TAB = "chat"

/**
 * 侧栏行和会话面板标签共用的图标：16 栅格的单色气泡，由插件自己提供。
 * 气泡左下带尾巴、里面点两只眼睛，是应用标那张脸的线稿还原；宿主的 `bubble-5` 尾巴在右下、
 * 没有眼睛，两者在 16px 不混。
 * 盒体 3–13、尾巴探到 13，含描边（半宽 0.665）包围盒 2.335–13.665，中心 (8, 8)。
 * 眼睛半径压到 0.9：再大在 16px 会和气泡边糊成一块，整枚退化成实心圆角块。
 */
const GLYPH = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.33" stroke-linecap="round" stroke-linejoin="round"><path d="M5.2 3H10.8A2.2 2.2 0 0 1 13 5.2V8.8A2.2 2.2 0 0 1 10.8 11H8L6 13L5.6 11H5.2A2.2 2.2 0 0 1 3 8.8V5.2A2.2 2.2 0 0 1 5.2 3Z"/></g><circle cx="6.3" cy="7" r=".9" fill="currentColor"/><circle cx="9.7" cy="7" r=".9" fill="currentColor"/></svg>`

/**
 * 聊天主界面：注册为一级导航页 `/plugins/<plugin>/chat`。
 *
 * 未读数由主进程推送的 state 提供，因此角标不需要页面挂载也能显示；
 * 页面自己在可见时轮询刷新，关掉页面就停止读盘。
 */
export function registerChat(ctx: Context) {
  ctx.add(Style, css)
  const client = ctx.main(ChatIpc)
  const layout = ctx.storage.store("layout", { schema: Layout, initial: { listWidth: RAIL_DEFAULT } })
  // 拖动中的宽度只留在内存里，松手才写盘，免得每一帧都写一次存储。
  const [dragWidth, setDragWidth] = createSignal<number>()
  const listWidth = () => dragWidth() ?? layout.value?.listWidth ?? RAIL_DEFAULT

  // 整页视图（登录、空态、错误）铺的是纸张底色；窗口顶栏必须跟着换色，
  // 否则顶栏是左栏的深灰、页面是纸色，看起来像两套界面拼在一起。
  const [fullPage, setFullPage] = createSignal(false)

  ctx.add(MainSurface, {
    id: "chat",
    get title() {
      return text(ctx, "hytim.chat.nav")
    },
    icon: GLYPH,
    order: 10,
    badge: () => client.state()?.unread ?? 0,
    // 顶栏整条与左栏同色：聊天区是一张浮在左栏底色上的圆角卡片，顶栏不再按栏分段。
    titlebar: () => {
      const dark = ctx.appearance.mode() === "dark"
      // 整页视图没有左栏，顶栏换成页面的纸张色，读起来才是同一张纸。
      const paper = dark ? "#1a1e23" : "#ffffff"
      const chrome = dark ? "#0d1013" : "#f3f5f7"

      return { background: fullPage() ? paper : chrome, foreground: dark ? "#e3e8ed" : "#1b2430" }
    },
    render: () => (
      <ChatPage
        ctx={ctx}
        client={client}
        listWidth={listWidth}
        onListWidth={(width) => setDragWidth(width)}
        onListWidthEnd={() => {
          const width = dragWidth()
          setDragWidth(undefined)
          if (width !== undefined) layout.set({ listWidth: width })
        }}
        onFullPage={(value) => setFullPage(value)}
      />
    ),
  })

  /*
   * 同一份聊天界面的窄版：放在会话右侧边栏里，可以一直开着，一边跟 AI 对话一边看虹云通。
   * 侧栏摆不下左栏会话列表，所以 `compact` 只画当前会话，切换靠标题旁的下拉。
   */
  const panelKey = `${ctx.id}:${PANEL_TAB}`
  const panelTab: PanelTab = {
    id: PANEL_TAB,
    get title() {
      return text(ctx, "hytim.chat.nav")
    },
    closable: "compact",
  }

  ctx.add(Panel, {
    id: PANEL_TAB,
    region: "side",
    width: "narrow",
    list: (input) => (input.open.includes(PANEL_TAB) ? [panelTab] : []),
    render: () => (
      <ChatPage
        ctx={ctx}
        client={client}
        compact
        listWidth={() => RAIL_DEFAULT}
        onListWidth={() => undefined}
        onListWidthEnd={() => undefined}
        onFullPage={() => undefined}
      />
    ),
  })

  ctx.add(MenuItem, (): MenuItem | undefined => {
    const session = ctx.sessions.current()
    if (session === undefined) return undefined
    const state = ctx.layout.state(panelKey, session)
    return {
      menu: "session.panel",
      id: PANEL_TAB,
      title: text(ctx, "hytim.chat.nav"),
      icon: GLYPH,
      order: 90,
      opened: state === "open" || state === "active" || state === "visible",
      run: () => ctx.layout.toggle(panelKey, session),
    }
  })
}
