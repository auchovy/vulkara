import { Ipc } from "@vulkara/vix/gui/main"
import { Itsm } from "../src/rpc.js"

/**
 * 窗口拿到的页面状态与动作。
 *
 * 窗口不读盘也不跑引擎：state 由主进程从服务端 RPC 推来，动作也由主进程转给服务端。
 * 这样页面、工具和引擎看到的是同一次运行。
 */
export const ItsmPage = Ipc.define({
  id: "changhong.itsm.page",
  state: Itsm.Snapshot,
  methods: {
    start: { input: Itsm.StartInput, output: Itsm.Run },
    stop: { output: Itsm.Snapshot },
    answer: { input: Itsm.AnswerInput, output: Itsm.Snapshot },
    saveFlow: { input: Itsm.FlowInput, output: Itsm.Snapshot },
    deleteFlow: { input: Itsm.FlowId, output: Itsm.Snapshot },
    saveProfile: { input: Itsm.Profile, output: Itsm.Snapshot },
    refresh: { output: Itsm.Snapshot },
  },
})
