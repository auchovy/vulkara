export * as Dbro from "./rpc.js"

import { Rpc } from "@vulkara/schema/rpc"
import { Schema } from "effect"
import { VALUES } from "./dialect.js"

const optional = Schema.optionalKey
const Dialect = Schema.Literals(VALUES)
const Name = Schema.String.check(Schema.isMinLength(1)).check(Schema.isMaxLength(64))

export const SourceView = Schema.Struct({
  name: Schema.String,
  dialect: Dialect,
  host: Schema.String,
  port: Schema.Int,
  user: Schema.String,
  database: optional(Schema.String),
  secure: optional(Schema.Boolean),
  hasPassword: Schema.Boolean,
  default: Schema.Boolean,
})
export type SourceView = typeof SourceView.Type

export const Snapshot = Schema.Struct({
  sources: Schema.Array(SourceView),
  defaultSource: optional(Schema.String),
  timeout: Schema.Int,
  maxRows: Schema.Int,
})
export type Snapshot = typeof Snapshot.Type

export const SourceInput = Schema.Struct({
  name: Name,
  dialect: Dialect,
  host: Schema.String.check(Schema.isMinLength(1)).check(Schema.isMaxLength(255)),
  port: optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).check(Schema.isLessThanOrEqualTo(65_535)),
  ),
  user: optional(Schema.String.check(Schema.isMaxLength(128))),
  /** 留空或省略时保留已保存的口令；`clearPassword` 为真时删除。 */
  password: optional(Schema.String.check(Schema.isMaxLength(1024))),
  clearPassword: optional(Schema.Boolean),
  database: optional(Schema.String.check(Schema.isMaxLength(128))),
  secure: optional(Schema.Boolean),
  /** 为真时设为默认；为假且该数据源当前是默认时取消默认；省略时保持不变。 */
  makeDefault: optional(Schema.Boolean),
})
export type SourceInput = typeof SourceInput.Type

export const NameInput = Schema.Struct({ name: Name })
export type NameInput = typeof NameInput.Type

export const SetDefaultInput = Schema.Struct({ name: optional(Name) })
export type SetDefaultInput = typeof SetDefaultInput.Type

export const OptionsInput = Schema.Struct({
  timeout: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).check(Schema.isLessThanOrEqualTo(120)),
  maxRows: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).check(Schema.isLessThanOrEqualTo(10_000)),
})
export type OptionsInput = typeof OptionsInput.Type

export const TestResult = Schema.Struct({
  ok: Schema.Boolean,
  message: Schema.String,
})
export type TestResult = typeof TestResult.Type

const Empty = Schema.toStandardSchemaV1(Schema.Struct({}))

export const Definition = Rpc.define({
  id: "vulkara.dbro",
  methods: {
    snapshot: { input: Empty, output: Schema.toStandardSchemaV1(Snapshot) },
    saveSource: {
      input: Schema.toStandardSchemaV1(SourceInput),
      output: Schema.toStandardSchemaV1(Snapshot),
      errors: { invalid: Empty },
    },
    deleteSource: {
      input: Schema.toStandardSchemaV1(NameInput),
      output: Schema.toStandardSchemaV1(Snapshot),
      errors: { invalid: Empty },
    },
    setDefault: {
      input: Schema.toStandardSchemaV1(SetDefaultInput),
      output: Schema.toStandardSchemaV1(Snapshot),
      errors: { invalid: Empty },
    },
    saveOptions: {
      input: Schema.toStandardSchemaV1(OptionsInput),
      output: Schema.toStandardSchemaV1(Snapshot),
      errors: { invalid: Empty },
    },
    testSource: {
      input: Schema.toStandardSchemaV1(SourceInput),
      output: Schema.toStandardSchemaV1(TestResult),
    },
  },
  events: {},
})
