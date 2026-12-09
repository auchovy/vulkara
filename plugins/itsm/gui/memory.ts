import { createSignal } from "solid-js"
import type { Itsm } from "../src/rpc.js"

/**
 * 页面自己那点状态：草稿、展开的面板、哪条流程举着删除确认。宿主换一次目的地就会把插件页面拆掉重建，这些
 * 东西得留在插件里，重建后原样接着用，而不是掉回空白的首页。
 *
 * 只管用户看得见、重建后应该还在的；忙碌、报错这类瞬时状态仍留在组件里 —— 重建后本来就该是干净的。
 */
export function createPageMemory() {
  return {
    draft: createSignal(""),
    editing: createSignal(false),
    history: createSignal(false),
    detailId: createSignal<string | null>(null),
    /** 运行条上方只留一块位置：步骤表或存流程；缺参数时由 ask 顶替，不再另开弹窗。 */
    panel: createSignal<"queue" | "save" | null>(null),
    /** 最后一次看到的那次运行。跑完之后 live 会被清掉，卡片还要把结果留在原地，不能一闪就没。 */
    settled: createSignal<Itsm.Run | null>(null),
    form: createSignal({ name: "", staffId: "", department: "", login: "", keywords: "" }),
    answerDraft: createSignal(""),
    flowName: createSignal(""),
    /** 从「我的流程」点进来的那张票：发起时把存下来的参数直接交给引擎，不再解析。 */
    seed: createSignal<Itsm.Flow | null>(null),
    /** 删除是两段式：第一次点只把图标换成确认，再点一次才真删。 */
    armed: createSignal<string | null>(null),
    /** 已经存过的那次运行，别让「存成固定流程」再挂回来。 */
    savedRun: createSignal(""),
    /** 上一次记下的运行 id：换一次运行就把步骤表收起来，页面重建不算换运行。 */
    seenRun: { id: "" },
  }
}

export type PageMemory = ReturnType<typeof createPageMemory>
