import { createSignal } from "solid-js"

/**
 * 插件自己的路由。宿主只给插件一个地址 `/plugins/changhong.itsm/itsm`，开哪张票、从开票页退到哪里，都是插件
 * 内部的层：宿主的 URL 和它的前进/后退栈一概不参与。
 */
export type View = { readonly view: "list" } | { readonly view: "run"; readonly template: string }

/**
 * 视图栈住在插件的 setup 里，和页面组件分开：页面被宿主拆掉重建（换目的地、窗口重绘）时，插件还在开票页，
 * 不该因为 DOM 重建就掉回列表。
 *
 * 换场是同步的，不塞进 `document.startViewTransition` 的回调。那个回调在页面被隐藏过一轮之后不再执行，
 * 状态就永远停在原地 —— 点返回没反应，页面还赖在开票页上。
 */
export function createRoute() {
  const [current, setCurrent] = createSignal<View>({ view: "list" })

  const openId = () => {
    const view = current()
    return view.view === "run" ? view.template : null
  }

  return {
    openId,
    /** 只有从列表进了开票页才有地方可回；列表页上这个键要让回宿主。 */
    canBack: () => current().view !== "list",
    open(template: string) {
      if (openId() === template) return
      setCurrent({ view: "run", template })
    },
    /** 回到插件首页。已经在首页就返回 false，让宿主接这次返回。 */
    back() {
      if (current().view === "list") return false
      setCurrent({ view: "list" })
    },
  }
}

export type Route = ReturnType<typeof createRoute>
