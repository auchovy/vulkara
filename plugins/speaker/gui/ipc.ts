import { Ipc } from "@vulkara/vkx/gui/main"
import { Schema } from "effect"

/** 语音桥接服务的运行状态，主进程在每次变化后推给所有窗口。 */
export const SpeakerStatus = Schema.Struct({
  phase: Schema.Literals(["starting", "ready", "failed"]),
  /** WebSocket 端点，如 `ws://127.0.0.1:51234`；仅在 `ready` 时有值。 */
  url: Schema.optional(Schema.String),
  /** 启动失败的原因，展示在提示里。 */
  error: Schema.optional(Schema.String),
})
export type SpeakerStatus = typeof SpeakerStatus.Type

/** 一次模型调用（或一句话的汇总）的用量记录，主进程追加写入 `~/.vulkara/speaker-usage.log`。 */
export const UsageEntry = Schema.Struct({
  ts: Schema.Number,
  /** `probe` 启动测速、`finalize` 发送前修正与把关、`utterance` 一句话汇总；`polish` 仅为兼容旧日志。 */
  kind: Schema.String,
  /** `small` / `default` / `total`。 */
  model: Schema.String,
  ok: Schema.Boolean,
  input_tokens: Schema.Number,
  output_tokens: Schema.Number,
  ms: Schema.Number,
  text_in: Schema.String,
  text_out: Schema.String,
  calls: Schema.optional(Schema.Number),
  polish_calls: Schema.optional(Schema.Number),
  finalize_calls: Schema.optional(Schema.Number),
})
export type UsageEntry = typeof UsageEntry.Type

/**
 * 窗口拿到的语音桥接入口。
 *
 * Python 常驻服务与 SenseVoice 模型加载都归主进程管，窗口只认一个 WS 地址：
 * 录音前调用 `ensure` 拿到就绪端点，失败时重试 `restart`。
 */
export const SpeakerBridge = Ipc.define({
  id: "speaker.bridge",
  state: SpeakerStatus,
  methods: {
    ensure: { output: SpeakerStatus },
    restart: { output: SpeakerStatus },
    log: { input: UsageEntry, output: UsageEntry },
  },
})
