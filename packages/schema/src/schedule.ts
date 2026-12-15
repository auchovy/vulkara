export * as Schedule from "./schedule.js"

import { Duration, Option, Schema } from "effect"
import { ascending } from "./identifier.js"
import { DateTimeUtcFromMillis, NonNegativeInt, PositiveInt, optional, statics } from "./schema.js"
import { SessionID } from "./session-id.js"

export const ID = Schema.String.check(Schema.isStartingWith("sch_")).pipe(
  Schema.brand("Schedule.ID"),
  Schema.annotate({ identifier: "Schedule.ID" }),
  statics((schema) => ({
    create: () => schema.make("sch_" + ascending()),
  })),
)
export type ID = typeof ID.Type

const decodeDuration = Schema.decodeUnknownOption(Schema.DurationFromString)

/** Milliseconds in a duration string, or `None` when it is not one. */
export const durationMillis = (value: string) => decodeDuration(value).pipe(Option.map(Duration.toMillis))

/** A duration such as "90 seconds", "5 minutes" or "2 hours". The service validates it, since clients cannot run a custom check. */
export const DurationString = Schema.String.annotate({
  identifier: "Schedule.Duration",
  description: '时长字符串，例如 "90 seconds"、"5 minutes" 或 "2 hours"。',
})

const zone = {
  tz: Schema.String.pipe(optional).annotate({
    description: "IANA 时区。默认为配置的时区，其后是服务器的本地时区。",
  }),
}

export const In = Schema.Struct({ type: Schema.tag("in"), in: DurationString, ...zone }).annotate({
  identifier: "Schedule.When.In",
})
/** An instant with an offset, or a wall-clock time in `tz`, e.g. "2026-10-27T09:00". */
export const At = Schema.Struct({ type: Schema.tag("at"), at: Schema.String, ...zone }).annotate({
  identifier: "Schedule.When.At",
})
export const Every = Schema.Struct({ type: Schema.tag("every"), every: DurationString, ...zone }).annotate({
  identifier: "Schedule.When.Every",
})
export const Cron = Schema.Struct({ type: Schema.tag("cron"), cron: Schema.String, ...zone }).annotate({
  identifier: "Schedule.When.Cron",
})

export const When = Schema.Union([In, At, Every, Cron]).pipe(
  Schema.toTaggedUnion("type"),
  Schema.annotate({ identifier: "Schedule.When" }),
)
export type When = typeof When.Type

/** Stops a repeating schedule at whichever limit comes first. */
export const Ends = Schema.Struct({
  after: DurationString.pipe(optional),
  at: Schema.String.pipe(optional),
  times: PositiveInt.pipe(optional),
}).annotate({ identifier: "Schedule.Ends" })
export type Ends = typeof Ends.Type

export const PromptAction = Schema.Struct({ type: Schema.tag("prompt"), prompt: Schema.String }).annotate({
  identifier: "Schedule.Action.Prompt",
})

export const Action = Schema.Union([PromptAction]).pipe(
  Schema.toTaggedUnion("type"),
  Schema.annotate({ identifier: "Schedule.Action" }),
)
export type Action = typeof Action.Type

/**
 * Runs `run` in the Session's directory before firing, with no model call. With none of `is`, `matches` or `changes`
 * set, exit 0 wakes and any non-zero exit is "not yet". With `is`, `matches` or `changes`, non-zero exit is a check
 * error, and exit 0 wakes when trimmed stdout equals `is`, stdout matches `matches`, or stdout differs from the
 * previous run (`changes`).
 */
export const ShellCondition = Schema.Struct({
  type: Schema.tag("shell"),
  run: Schema.String,
  is: Schema.String.pipe(optional),
  matches: Schema.String.pipe(optional),
  changes: Schema.Boolean.pipe(optional),
}).annotate({ identifier: "Schedule.Condition.Shell" })
export type ShellCondition = typeof ShellCondition.Type

/**
 * Runs `code` in a confined Code Mode runtime before firing, with no model call and no `fetch`. Tools called statically
 * as `tools.<path>(...)` are extracted from the AST and authorized at creation; the program receives `state` (initially
 * `null`), `now` (epoch ms) and `runs` (completed checks), and returns a boolean or `{ wake, state?, message? }`.
 */
export const CodeCondition = Schema.Struct({
  type: Schema.tag("code"),
  code: Schema.String,
}).annotate({ identifier: "Schedule.Condition.Code" })
export type CodeCondition = typeof CodeCondition.Type

/** Checked before firing; the schedule wakes the Session only when the condition passes. */
export const Condition = Schema.Union([ShellCondition, CodeCondition]).pipe(
  Schema.toTaggedUnion("type"),
  Schema.annotate({ identifier: "Schedule.Condition" }),
)
export type Condition = typeof Condition.Type

export const CheckMode = Schema.Literals(["if", "until"]).annotate({ identifier: "Schedule.CheckMode" })
export type CheckMode = typeof CheckMode.Type

export const StoredCheck = Schema.Struct({
  mode: CheckMode,
  condition: Condition,
}).annotate({ identifier: "Schedule.StoredCheck" })
export type StoredCheck = typeof StoredCheck.Type

export const Status = Schema.Literals(["active", "paused", "done"]).annotate({ identifier: "Schedule.Status" })
export type Status = typeof Status.Type

export const Outcome = Schema.Literals([
  "fired",
  "late",
  "checked",
  "expired",
  "skipped",
  "disabled",
  "failed",
]).annotate({
  identifier: "Schedule.Outcome",
})
export type Outcome = typeof Outcome.Type

export const Info = Schema.Struct({
  id: ID,
  sessionID: SessionID.pipe(optional),
  name: Schema.String.pipe(optional),
  when: When,
  tz: Schema.String,
  if: Condition.pipe(optional),
  until: Condition.pipe(optional),
  action: Action,
  status: Status,
  nextDueAt: DateTimeUtcFromMillis.pipe(optional),
  endsAt: DateTimeUtcFromMillis.pipe(optional),
  remainingRuns: NonNegativeInt.pipe(optional),
  runCount: NonNegativeInt,
  lastFiredAt: DateTimeUtcFromMillis.pipe(optional),
  lastOutcome: Outcome.pipe(optional),
  lastOutput: Schema.String.pipe(optional),
  time: Schema.Struct({ created: DateTimeUtcFromMillis, updated: DateTimeUtcFromMillis }),
}).annotate({ identifier: "Schedule.Info" })
export type Info = typeof Info.Type

export const CreateInput = Schema.Struct({
  sessionID: SessionID,
  name: Schema.String.pipe(optional),
  when: When.pipe(optional),
  if: Condition.pipe(optional),
  until: Condition.pipe(optional),
  ends: Ends.pipe(optional),
  action: Action,
}).annotate({ identifier: "Schedule.CreateInput" })
export type CreateInput = typeof CreateInput.Type

/** Declares a variant field absent, so `{ in, every }` or `{ run, code }` fails instead of silently dropping one. */
const absent = Schema.optionalKey(Schema.Never)

/** The `when` callers write: exactly one of `in`, `at`, `every` or `cron`, with an optional `tz`. */
export const WhenInput = Schema.Union([
  Schema.Struct({ in: In.fields.in, at: absent, every: absent, cron: absent, ...zone }),
  Schema.Struct({ at: At.fields.at, in: absent, every: absent, cron: absent, ...zone }),
  Schema.Struct({ every: Every.fields.every, in: absent, at: absent, cron: absent, ...zone }),
  Schema.Struct({ cron: Cron.fields.cron, in: absent, at: absent, every: absent, ...zone }),
]).annotate({ identifier: "Schedule.WhenInput" })
export type WhenInput = typeof WhenInput.Type

export const ShellConditionInput = Schema.Struct({
  run: Schema.String.check(Schema.isMinLength(1)).annotate({
    description: "在会话目录中运行的 shell 命令。单独使用时，退出码为 0 即唤醒，并将 stdout 附加到消息中。",
  }),
  is: Schema.String.pipe(optional).annotate({
    description: "当退出码为 0 且去除首尾空白的 stdout 等于此值时唤醒。",
  }),
  matches: Schema.String.pipe(optional).annotate({
    description: "当退出码为 0 且 stdout 匹配此正则表达式时唤醒。",
  }),
  changes: Schema.Boolean.pipe(optional).annotate({
    description: "当退出码为 0 且 stdout 与上一次检查不同时唤醒。",
  }),
}).annotate({ identifier: "Schedule.ShellConditionInput" })

export const CodeConditionInput = Schema.Struct({
  code: Schema.String.check(Schema.isMinLength(1)).annotate({
    description: [
      "代码模式 JavaScript 检查（无 fetch；30 秒、20 次工具调用、32 KB 输出上限）。",
      '静态调用工具，例如 tools.<ns>.<tool>(...) 或 tools["ns-name"].tool(...)；每个工具在创建时授权一次，以便无人值守运行。',
      "创建时以 state = null 运行一次（if 会建立 state 基线而不唤醒；until 若为 true 则立即匹配），全局变量为 state、now（epoch 毫秒）和 runs。",
      "返回布尔值或 { wake, state?, message? }（message 会在唤醒时附加到提示中），例如：",
      'const t = await tools.slack.read_thread({ id }); return { wake: state !== null && t.count > state.count, state: { count: t.count }, message: "New reply" }',
    ].join(" "),
  }),
}).annotate({ identifier: "Schedule.CodeConditionInput" })

export const ConditionInput = Schema.Union([
  Schema.Struct({ ...ShellConditionInput.fields, code: absent }),
  Schema.Struct({
    ...CodeConditionInput.fields,
    run: absent,
    is: absent,
    matches: absent,
    changes: absent,
  }),
]).annotate({ identifier: "Schedule.ConditionInput" })
export type ConditionInput = typeof ConditionInput.Type

/** A schedule as callers describe it: when it fires, optional condition, when it stops, and the prompt it sends. */
export const Request = Schema.Struct({
  name: Schema.String.pipe(optional).annotate({ description: "定时任务的简短标签。" }),
  when: WhenInput.pipe(optional).annotate({
    description:
      '触发时机：{ in: "20 minutes" }、{ at: "2026-10-27T09:00" }、{ every: "1 hour" } 或 { cron: "0 9 * * 1-5" }。与 `until` 一起时可省略（默认为 { every: "30 seconds" }）。',
  }),
  if: ConditionInput.pipe(optional).annotate({
    description:
      "循环门控（{ run } shell 命令或 { code } 代码模式脚本）：每个时间槽检查一次，不调用模型；每次通过时都唤醒。",
  }),
  until: ConditionInput.pipe(optional).annotate({
    description:
      '一次性门控（{ run } shell 命令或 { code } 代码模式脚本）：轮询检查，不调用模型；通过时唤醒一次并停止。ends.after 默认为 "24 hours"。',
  }),
  ends: Ends.pipe(optional).annotate({
    description: '在达到第一个限制时停止重复计划：{ after: "8 hours" }、{ at }、{ times: 3 }。',
  }),
  prompt: Schema.String.check(Schema.isMinLength(1)).annotate({
    description: "定时任务唤醒时会话收到的消息。",
  }),
}).annotate({ identifier: "Schedule.Request" })
export type Request = typeof Request.Type

export const toCreateInput = (sessionID: SessionID, request: Request): CreateInput => ({
  sessionID,
  name: request.name,
  when: request.when === undefined ? undefined : toWhen(request.when),
  if: request.if === undefined ? undefined : toCondition(request.if),
  until: request.until === undefined ? undefined : toCondition(request.until),
  ends: request.ends,
  action: { type: "prompt", prompt: request.prompt },
})

const toCondition = (condition: ConditionInput): Condition => {
  if (condition.code !== undefined) return { type: "code", code: condition.code }
  return {
    type: "shell",
    run: condition.run,
    is: condition.is,
    matches: condition.matches,
    changes: condition.changes,
  }
}

const toWhen = (when: WhenInput): When => {
  if (when.in !== undefined) return { type: "in", in: when.in, tz: when.tz }
  if (when.at !== undefined) return { type: "at", at: when.at, tz: when.tz }
  if (when.every !== undefined) return { type: "every", every: when.every, tz: when.tz }
  return { type: "cron", cron: when.cron, tz: when.tz }
}
