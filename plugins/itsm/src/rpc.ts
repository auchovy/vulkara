/**
 * 页面（GUI 主进程）与服务端共用的 RPC 契约。
 *
 * 引擎必须跑在插件服务端：它要 `bun:sqlite` 读虹云通的验证码消息，还要拉起本机 Chrome。
 * 页面只读快照、开始一次填报、保存档案，所有状态都由服务端推 `changed`。
 */
export * as Itsm from "./rpc.js"

import { Rpc } from "@vulkara/schema/rpc"
import { Schema } from "effect"

const optional = Schema.optionalKey

export const Step = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  status: Schema.Literals(["running", "done", "failed", "skipped"]),
  ms: optional(Schema.Number),
  detail: optional(Schema.Unknown),
})
export type Step = typeof Step.Type

export const Stage = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  steps: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
})
export type Stage = typeof Stage.Type

/** 一个流程模板能给页面看的部分：它分几个阶段、每个阶段有哪些步骤。 */
export const Template = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  version: Schema.Number,
  stages: Schema.Array(Stage),
})
export type Template = typeof Template.Type

/** 个人档案的扁平视图：页面按这个形状显示与保存，服务端负责还原成 YAML 的嵌套结构。 */
export const Profile = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  staffId: Schema.String,
  department: Schema.String,
  login: Schema.String,
  defaults: Schema.Struct({
    projectType: Schema.String,
    downtime: Schema.String,
    scope: Schema.String,
    businessTypes: Schema.Array(Schema.String),
    reason: Schema.String,
    supervisor: Schema.String,
  }),
  keywords: Schema.Array(Schema.String),
  ignore: Schema.Array(Schema.String),
  prefer: Schema.Array(Schema.String),
})
export type Profile = typeof Profile.Type

export const Needs = Schema.Struct({
  step: Schema.String,
  code: Schema.String,
  message: Schema.String,
})
export type Needs = typeof Needs.Type

/** 引擎缺参数时停下来问的那一个问题。kind 决定答案怎么回到模板的值上。 */
export const Ask = Schema.Struct({
  step: Schema.String,
  name: Schema.String,
  label: Schema.String,
  kind: Schema.Literals(["text", "keywords"]),
  placeholder: optional(Schema.String),
})
export type Ask = typeof Ask.Type

/** 用户填过的一轮参数。运行时贴着步骤 id 回放，保存成固化流程时原样存下来。 */
export const AnswerInput = Schema.Struct({ value: Schema.String })
export type AnswerInput = typeof AnswerInput.Type

export const Answer = Schema.Struct({
  step: Schema.String,
  name: Schema.String,
  kind: Schema.Literals(["text", "keywords"]),
  value: Schema.String,
})
export type Answer = typeof Answer.Type

export const Run = Schema.Struct({
  id: Schema.String,
  template: Schema.String,
  profile: Schema.String,
  title: optional(Schema.String),
  status: Schema.Literals(["running", "needs_input", "done", "needs_human", "failed", "cancelled"]),
  startedAt: Schema.String,
  finishedAt: optional(Schema.String),
  elapsed: optional(Schema.Number),
  order: optional(Schema.String),
  via: optional(Schema.String),
  /** 这次真正用于筛选堡垒机资源的关键词；固化流程卡片上显示它。 */
  keywords: Schema.Array(Schema.String),
  /** 从哪个固化流程发起的；页面据此不再重复问「要不要存成固化流程」。 */
  flow: optional(Schema.String),
  steps: Schema.Array(Step),
  /** 这次停下来问过、用户填过的参数。空数组表示引擎没缺过东西。 */
  answers: Schema.Array(Answer),
  ask: optional(Ask),
  needs: optional(Needs),
  error: optional(Schema.String),
})
export type Run = typeof Run.Type

/** 用户把某次运行存成的固化流程：模板 + 标题 + 资源 + 填过的参数，下次一键复用。 */
export const Flow = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  template: Schema.String,
  profile: Schema.String,
  title: Schema.String,
  keywords: Schema.Array(Schema.String),
  answers: Schema.Array(Answer),
  createdAt: Schema.String,
  lastRunAt: optional(Schema.String),
  uses: Schema.Number,
})
export type Flow = typeof Flow.Type

export const FlowId = Schema.Struct({ id: Schema.String })
export type FlowId = typeof FlowId.Type

export const FlowInput = Schema.Struct({
  id: optional(Schema.String),
  name: Schema.String,
  template: Schema.String,
  profile: Schema.String,
  title: Schema.String,
  keywords: Schema.Array(Schema.String),
  answers: Schema.Array(Answer),
})
export type FlowInput = typeof FlowInput.Type

export const Snapshot = Schema.Struct({
  /** 每次发布都变，窗口据此刷新。 */
  time: Schema.Number,
  templates: Schema.Array(Template),
  profiles: Schema.Array(Profile),
  runs: Schema.Array(Run),
  flows: Schema.Array(Flow),
  live: Schema.NullOr(Run),
  error: optional(Schema.String),
})
export type Snapshot = typeof Snapshot.Type

export const StartInput = Schema.Struct({
  template: Schema.String,
  profile: Schema.String,
  title: Schema.String,
  keywords: Schema.Array(Schema.String),
  /** 固化流程带过来的已填参数；引擎遇到空值时先在这里找，找不到才问人。 */
  answers: optional(Schema.Array(Answer)),
  /** 从哪个固化流程发起，用来累计使用次数。 */
  flow: optional(Schema.String),
})
export type StartInput = typeof StartInput.Type

export const Definition = Rpc.define({
  id: "changhong.itsm",
  methods: {
    snapshot: {
      input: Schema.toStandardSchemaV1(Schema.Struct({})),
      output: Schema.toStandardSchemaV1(Snapshot),
    },
    start: {
      input: Schema.toStandardSchemaV1(StartInput),
      output: Schema.toStandardSchemaV1(Run),
    },
    saveProfile: {
      input: Schema.toStandardSchemaV1(Profile),
      output: Schema.toStandardSchemaV1(Snapshot),
    },
    stop: {
      input: Schema.toStandardSchemaV1(Schema.Struct({})),
      output: Schema.toStandardSchemaV1(Snapshot),
    },
    answer: {
      input: Schema.toStandardSchemaV1(AnswerInput),
      output: Schema.toStandardSchemaV1(Snapshot),
    },
    saveFlow: {
      input: Schema.toStandardSchemaV1(FlowInput),
      output: Schema.toStandardSchemaV1(Snapshot),
    },
    deleteFlow: {
      input: Schema.toStandardSchemaV1(FlowId),
      output: Schema.toStandardSchemaV1(Snapshot),
    },
  },
  events: {
    changed: { schema: Schema.toStandardSchemaV1(Snapshot) },
  },
})
