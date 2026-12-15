export * as ScheduleTools from "./schedule.js"

import { ToolFailure } from "@vulkara/ai/effect"
import type { Context } from "@vulkara/vkx/effect/plugin"
import { optional } from "@vulkara/schema/schema"
import type { Session } from "@vulkara/schema/session"
import { DateTime, Effect, Option, Schema } from "effect"
import { Config } from "../../config.js"
import { ConfigEntryObserver } from "../../config/plugin/entry-observer.js"
import PROMPT_SCHEDULE from "../../plugin/command/schedule.txt"
import { Schedule } from "../../schedule.js"

/** A schedule as the model reads it, with times in the schedule's own zone. */
export const View = Schema.Struct({
  id: Schedule.ID,
  name: Schema.String.pipe(optional),
  when: Schedule.When,
  tz: Schema.String,
  if: Schedule.Condition.pipe(optional),
  until: Schedule.Condition.pipe(optional),
  prompt: Schema.String,
  status: Schedule.Status,
  nextDueAt: Schema.String.pipe(optional),
  endsAt: Schema.String.pipe(optional),
  remainingRuns: Schema.Number.pipe(optional),
  runCount: Schema.Number,
  lastFiredAt: Schema.String.pipe(optional),
  lastOutcome: Schedule.Outcome.pipe(optional),
  lastOutput: Schema.String.pipe(optional),
})
export type View = typeof View.Type

const ListOutput = Schema.Struct({
  now: Schema.String.annotate({ description: "当前时间（UTC）。" }),
  schedules: Schema.Array(View),
})

export const IDInput = Schema.Struct({
  id: Schedule.ID.annotate({ description: "来自 schedule_list 的定时任务 id。" }),
})

const RemoveOutput = Schema.Struct({ id: Schedule.ID, removed: Schema.Boolean })

export const Plugin = {
  id: "vulkara.tool.schedule",
  effect: Effect.fn("ScheduleTools.Plugin")(function* (ctx: Context) {
    const config = yield* Config.Service
    const schedules = yield* Schedule.Service
    // Internal plugins are not re-run on config changes, so reload the tools and the command instead.
    const loaded = yield* ConfigEntryObserver.observe(
      config,
      ctx.event,
      Effect.andThen(ctx.tool.reload(), ctx.command.reload()),
    )
    const enabled = () => Config.latest(loaded.entries, "experimental")?.schedules === true

    // A request keeps the tools it started with after config reloads, so each call rechecks the flag.
    const allowed = (sessionID: Session.ID) =>
      schedules
        .enabled(sessionID)
        .pipe(Effect.flatMap((on) => (on ? Effect.void : Effect.fail(new Schedule.DisabledError()))))
    // Tools act only on the calling Session's schedules.
    const owned = (id: Schedule.ID, sessionID: Session.ID) =>
      allowed(sessionID).pipe(
        Effect.andThen(schedules.get(id)),
        Effect.filterOrFail(
          (info) => info.sessionID === sessionID,
          () => new Schedule.NotFoundError({ scheduleID: id }),
        ),
      )
    const failure = (error: { readonly message: string }) => new ToolFailure({ message: error.message, error })

    yield* ctx.tool
      .transform((editor) => {
        if (!enabled()) return
        editor.add({
          name: "schedule_create",
          icon: "tool-schedule_create",
          description:
            "安排一个稍后唤醒本会话的提示：延迟一次、指定时间、按间隔、按 cron，或由 `if` / `until` 的 shell（`{ run }`）或代码模式（`{ code }`）检查决定是否触发。返回定时任务及其下次运行时间（如果 `until` 已立即满足，则状态为 `done`）。",
          input: Schedule.Request,
          output: View,
          options: { namespace: "vulkara", codemode: true },
          execute: (input, context) =>
            schedules.create(Schedule.toCreateInput(context.sessionID, input)).pipe(
              Effect.map((info) => {
                const view = toView(info)
                const prefix =
                  view.status === "done" && view.until !== undefined ? "已立即匹配" : "已安排"
                return { output: view, content: `${prefix}: ${summary(view)}` }
              }),
              Effect.mapError(failure),
            ),
        })
        editor.add({
          name: "schedule_list",
          icon: "tool-schedule_list",
          description: "列出本会话的定时任务及其状态和下次运行时间，以及当前时间。",
          input: Schema.Struct({}),
          output: ListOutput,
          options: { namespace: "vulkara", codemode: true },
          execute: (_, context) =>
            Effect.gen(function* () {
              yield* allowed(context.sessionID)
              const now = DateTime.formatIso(yield* DateTime.now)
              const list = (yield* schedules.list({ sessionID: context.sessionID })).map(toView)
              return {
                output: { now, schedules: list },
                content: [`当前时间：${now}`, ...(list.length === 0 ? ["没有定时任务。"] : list.map(summary))].join("\n"),
              }
            }).pipe(Effect.mapError(failure)),
        })
        editor.add({
          name: "schedule_pause",
          icon: "tool-schedule_pause",
          description: "暂停定时任务。它保留设置，恢复前不会触发。",
          input: IDInput,
          output: View,
          options: { namespace: "vulkara", codemode: true },
          execute: (input, context) =>
            owned(input.id, context.sessionID).pipe(
              Effect.andThen(schedules.pause(input.id)),
              Effect.map((info) => ({ output: toView(info), content: `已暂停：${summary(toView(info))}` })),
              Effect.mapError(failure),
            ),
        })
        editor.add({
          name: "schedule_resume",
          icon: "tool-schedule_resume",
          description:
            "恢复已暂停的定时任务。暂停期间到期的一次性任务会立即触发一次；重复任务会在下一个时间槽恢复。",
          input: IDInput,
          output: View,
          options: { namespace: "vulkara", codemode: true },
          execute: (input, context) =>
            owned(input.id, context.sessionID).pipe(
              Effect.andThen(schedules.resume(input.id)),
              Effect.map((info) => ({ output: toView(info), content: `已恢复：${summary(toView(info))}` })),
              Effect.mapError(failure),
            ),
        })
        editor.add({
          name: "schedule_delete",
          icon: "tool-schedule_delete",
          description: "永久删除定时任务。",
          input: IDInput,
          output: RemoveOutput,
          options: { namespace: "vulkara", codemode: true },
          execute: (input, context) =>
            owned(input.id, context.sessionID).pipe(
              Effect.andThen(schedules.remove(input.id)),
              Effect.as({ output: { id: input.id, removed: true }, content: `已删除定时任务 ${input.id}。` }),
              Effect.mapError(failure),
            ),
        })
      })
      .pipe(Effect.orDie)

    yield* ctx.command.transform((editor) => {
      if (!enabled()) return
      editor.add({
        name: "schedule",
        description: "安排稍后执行的提示，或列出、暂停和删除本会话的定时任务",
        execute: (input) =>
          ctx.session
            .prompt({
              ...input.prompt,
              sessionID: input.sessionID,
              text: PROMPT_SCHEDULE.replaceAll("$ARGUMENTS", () => input.prompt.text.trim()),
              delivery: input.delivery,
            })
            .pipe(Effect.asVoid),
      })
    })
  }),
}

function formatCondition(condition: Schedule.Condition): string {
  switch (condition.type) {
    case "shell":
      return JSON.stringify(condition.run)
    case "code": {
      const first = condition.code
        .split("\n")
        .map((line) => line.trim())
        .find((line) => line.length > 0)
      return `代码 ${JSON.stringify(first ? first.slice(0, 60) : "")}`
    }
  }
}

/** One line per schedule, for models that read tool content rather than output (Code Mode off). */
function summary(view: View) {
  const when = view.when
  const trigger =
    when.type === "in"
      ? `${when.in} 后`
      : when.type === "at"
        ? `于 ${when.at}`
        : when.type === "every"
          ? `每 ${when.every}`
          : `cron "${when.cron}"`
  const gate =
    view.until !== undefined
      ? `直到 ${formatCondition(view.until)}`
      : view.if !== undefined
        ? `如果 ${formatCondition(view.if)}`
        : undefined
  const prompt = view.prompt.length > 80 ? `${view.prompt.slice(0, 79)}…` : view.prompt
  return [
    `${view.id}${view.name ? ` "${view.name}"` : ""}: ${trigger} (${view.tz})`,
    gate,
    view.status,
    view.nextDueAt && `下次 ${view.nextDueAt}`,
    `提示：${JSON.stringify(prompt)}`,
    view.lastOutput && `输出：${JSON.stringify(view.lastOutput)}`,
  ]
    .filter(Boolean)
    .join(", ")
}

function toView(info: Schedule.Info): View {
  const local = (time: DateTime.Utc | undefined) => {
    if (time === undefined) return undefined
    return Option.match(DateTime.zoneMakeNamed(info.tz), {
      onNone: () => DateTime.formatIso(time),
      onSome: (zone) => DateTime.formatIsoOffset(DateTime.setZone(time, zone)),
    })
  }
  return {
    id: info.id,
    name: info.name,
    when: info.when,
    tz: info.tz,
    if: info.if,
    until: info.until,
    prompt: info.action.prompt,
    status: info.status,
    nextDueAt: local(info.nextDueAt),
    endsAt: local(info.endsAt),
    remainingRuns: info.remainingRuns,
    runCount: info.runCount,
    lastFiredAt: local(info.lastFiredAt),
    lastOutcome: info.lastOutcome,
    lastOutput: info.lastOutput,
  }
}
