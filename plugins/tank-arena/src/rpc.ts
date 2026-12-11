/**
 * 竞技场页面（GUI）与服务端共用的 RPC 契约。
 *
 * 每个角色由一个真正的 Agent 会话创建：服务端建会话、投提示词，模型把 `script.js` 写进角色目录；
 * 页面只读快照、发起创建。每条命令都推 `changed`：页面不轮询，进度跟着事件走。
 */
export * as TankArena from "./rpc.js"

import { Rpc } from "@vulkara/schema/rpc"
import { Schema } from "effect"

const optional = Schema.optionalKey

/** 一个已经写好的角色。`source` 是 `script.js` 的正文，直接交给游戏编译。 */
export const Character = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  color: Schema.String,
  providerID: Schema.String,
  modelID: Schema.String,
  /** `提供商/模型`，页面上显示，也用来做默认名字。 */
  modelLabel: Schema.String,
  /** 创建它的 Agent 会话，页面用它跳到会话里继续看或修改。 */
  sessionID: Schema.String,
  source: Schema.String,
  createdAt: Schema.Number,
})
export type Character = typeof Character.Type

/** 失败的原因分类，页面按它取文案；`detail` 是原文，不翻译。 */
export const Failure = Schema.Struct({
  kind: Schema.Literals([
    "empty",
    "duplicate",
    "full",
    /** 模型不在可用列表里。 */
    "model",
    /** 调用失败：提供商报错、额度、鉴权。`detail` 是原文。 */
    "provider",
    "timeout",
    "format",
    "syntax",
    "runtime",
    "unknown",
  ]),
  detail: optional(Schema.String),
})
export type Failure = typeof Failure.Type

/** 一次还在路上的创建。失败后留在列表里，等人重试或移除。 */
export const Job = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  providerID: Schema.String,
  modelID: Schema.String,
  modelLabel: Schema.String,
  state: Schema.Literals(["running", "failed"]),
  /** 创建它的 Agent 会话；页面用它打开会话看进度。 */
  sessionID: Schema.String,
  failure: optional(Failure),
  startedAt: Schema.Number,
})
export type Job = typeof Job.Type

export const Snapshot = Schema.Struct({
  time: Schema.Number,
  characters: Schema.Array(Character),
  jobs: Schema.Array(Job),
  /** 名额上限，页面用它算「4 / 8」。 */
  max: Schema.Number,
})
export type Snapshot = typeof Snapshot.Type

export const ModelChoice = Schema.Struct({
  providerID: Schema.String,
  modelID: Schema.String,
  name: Schema.String,
})
export type ModelChoice = typeof ModelChoice.Type

export const CreateInput = Schema.Struct({
  name: Schema.String,
  providerID: Schema.String,
  modelID: Schema.String,
})
export type CreateInput = typeof CreateInput.Type

export const CreateOutput = Schema.Struct({
  id: optional(Schema.String),
  /** 新建的角色会话；页面立刻打开它，让用户看着脚本被写出来。 */
  sessionID: optional(Schema.String),
  failure: optional(Failure),
})
export type CreateOutput = typeof CreateOutput.Type

const empty = Schema.toStandardSchemaV1(Schema.Struct({}))
const IdInput = Schema.toStandardSchemaV1(Schema.Struct({ id: Schema.String }))

export const Definition = Rpc.define({
  id: "tank-arena",
  methods: {
    snapshot: { input: empty, output: Schema.toStandardSchemaV1(Snapshot) },
    models: { input: empty, output: Schema.toStandardSchemaV1(Schema.Array(ModelChoice)) },
    create: {
      input: Schema.toStandardSchemaV1(CreateInput),
      output: Schema.toStandardSchemaV1(CreateOutput),
    },
    /** 删角色；`id` 是失败的任务时删掉那张卡片。 */
    remove: { input: IdInput, output: empty },
    /** 用同一个模型重新生成一个失败的任务。 */
    retry: { input: IdInput, output: empty },
  },
  events: {
    changed: { schema: Schema.toStandardSchemaV1(Snapshot) },
  },
})
