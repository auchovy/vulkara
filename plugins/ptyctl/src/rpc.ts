/**
 * 设置页（GUI）与服务端共用的 RPC 契约。
 *
 * 主机地址和令牌都存在插件服务端：地址进用户配置，令牌进加密凭据。GUI 只读到是否已保存令牌，
 * 令牌原文永远不会出现在返回值或工具参数里。
 */
export * as Ptyctl from "./rpc.js"

import { Rpc } from "@vulkara/schema/rpc"
import { Schema } from "effect"

const optional = Schema.optionalKey

export const Settings = Schema.Struct({
  host: Schema.String,
  hasToken: Schema.Boolean,
})
export type Settings = typeof Settings.Type

export const SaveInput = Schema.Struct({
  host: Schema.String,
  /** 留空或省略时保留已保存的令牌。 */
  token: optional(Schema.String),
})
export type SaveInput = typeof SaveInput.Type

export const TestResult = Schema.Struct({
  ok: Schema.Boolean,
  message: Schema.String,
})
export type TestResult = typeof TestResult.Type

const Empty = Schema.toStandardSchemaV1(Schema.Struct({}))

export const Definition = Rpc.define({
  id: "vulkara.ptyctl",
  methods: {
    settings: { input: Empty, output: Schema.toStandardSchemaV1(Settings) },
    save: {
      input: Schema.toStandardSchemaV1(SaveInput),
      output: Schema.toStandardSchemaV1(Settings),
      errors: { invalid: Empty },
    },
    test: { input: Empty, output: Schema.toStandardSchemaV1(TestResult) },
  },
  events: {},
})
