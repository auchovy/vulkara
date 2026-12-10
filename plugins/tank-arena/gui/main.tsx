import { MainSurface, Plugin, Style } from "@vulkara/vix/gui"
import { catalog } from "./i18n.js"
import { Page } from "./page.js"
import { css } from "./styles.js"

/**
 * 一级导航行的图标：16 栅格的单色坦克，由插件自己提供。
 * 炮塔用实心块，车体用描边——全描边在 16px 会和炮塔糊成一团。
 */
const GLYPH = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.33" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="7.4" width="11" height="5.2" rx="2.4"/><path d="M4.8 10H8.8"/></g><rect x="6.2" y="4.4" width="3.6" height="3" rx="1" fill="currentColor"/><path d="M9.8 5.9h2.6" stroke="currentColor" stroke-width="1.33" stroke-linecap="round"/></svg>`

const setup: Plugin.Setup = (ctx) => {
  ctx.add(Style, css)
  ctx.add(MainSurface, {
    id: "arena",
    get title() {
      return ctx.t("arena.title")
    },
    icon: GLYPH,
    order: 20,
    // 游戏要满屏：导航列收起，窗口顶栏让位，页面自己顶到窗口上沿。
    fullBleed: true,
    immersive: true,
    render: () => <Page ctx={ctx} />,
  })
}

export default Plugin.define({ setup, i18n: catalog })
