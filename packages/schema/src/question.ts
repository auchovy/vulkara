export * as Question from "./question.js"

import { Schema } from "effect"
import { optional } from "./schema.js"

const Option = Schema.Struct({
  label: Schema.String.annotate({ description: "显示文本（1-5 个词，简洁）" }),
  description: Schema.String.annotate({ description: "选项说明" }),
})

const base = {
  question: Schema.String.annotate({ description: "完整的问题" }),
  header: Schema.String.annotate({ description: "很短的标签（最多 30 个字符）" }),
  options: Schema.Array(Option).annotate({ description: "可选的选项" }),
  multiple: Schema.Boolean.pipe(optional).annotate({ description: "允许选择多个选项" }),
}

export const Prompt = Schema.Struct(base).annotate({ identifier: "Question.Prompt" })
export interface Prompt extends Schema.Schema.Type<typeof Prompt> {}

export const Answer = Schema.Array(Schema.String).annotate({ identifier: "Question.Answer" })
export type Answer = typeof Answer.Type
