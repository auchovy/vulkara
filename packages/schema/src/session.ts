export * as Session from "./session.js"

import { DateTime, Effect, Result, Schema, SchemaGetter, SchemaParser } from "effect"
import { Base64Url } from "effect/encoding"
import { Agent } from "./agent.js"
import { Location } from "./location.js"
import { Model } from "./model.js"
import { Project } from "./project.js"
import { AbsolutePath, DateTimeUtcFromMillis, optional, RelativePath, statics } from "./schema.js"
import { SessionMetadata } from "./session-metadata.js"
import { SessionEvent } from "./session-event.js"
import { SessionID } from "./session-id.js"
import { Money } from "./money.js"
import { Permission } from "./permission.js"
import { TokenUsage } from "./token-usage.js"
import { Revert } from "./session-revert.js"
import { SessionFork } from "./session-fork.js"
import { SessionTranscript } from "./session-transcript.js"

export const ID = SessionID
export type ID = SessionID

export const Metadata = SessionMetadata
export type Metadata = SessionMetadata

export const Prompt = SessionEvent.Prompt
export type Prompt = typeof Prompt.Type

export const Event = SessionEvent

export { Revert }
export const ForkBoundary = SessionFork.Boundary
export type ForkBoundary = SessionFork.Boundary

/**
 * Turn and step counts, durations and prompt-token measurements recorded as the Session runs, stored on
 * the Session so the composer status line renders from the Session alone instead of folding the transcript.
 */
export const Stats = SessionTranscript.Stats
export interface Stats extends SessionTranscript.Stats {}

export interface Info extends Schema.Schema.Type<typeof Info> {}
export const Info = Schema.Struct({
  id: ID,
  parentID: ID.pipe(optional),
  /** Spawned by the `subagent` tool as a child agent. Ordinary child sessions leave this absent. */
  subagent: Schema.Boolean.pipe(optional),
  fork: Schema.Struct({
    sessionID: ID,
    boundary: ForkBoundary,
  }).pipe(optional),
  projectID: Project.ID,
  agent: Agent.ID.pipe(optional),
  model: Model.Ref.pipe(optional),
  cost: Money.USD,
  tokens: TokenUsage.Info,
  /** Absent until the Session's first stats refresh; refreshed at every execution settle, revert and fork. */
  stats: Stats.pipe(optional),
  /** Outcome of the last completed execution, recorded at `time.idle`. Absent until a run reaches a terminal transition. */
  outcome: Schema.Literals(["succeeded", "failed", "interrupted"]).pipe(optional),
  time: Schema.Struct({
    created: DateTimeUtcFromMillis,
    updated: DateTimeUtcFromMillis,
    /** Start of the most recent execution. While it runs, `idle` still holds the previous execution's end. Resuming after a restart starts a new execution. */
    busy: DateTimeUtcFromMillis.pipe(optional),
    /** End of the most recent completed execution. */
    idle: DateTimeUtcFromMillis.pipe(optional),
    viewed: DateTimeUtcFromMillis.pipe(optional),
    archived: DateTimeUtcFromMillis.pipe(optional),
    /** When the session was moved to the trash. Absent when it is not trashed. */
    trashed: DateTimeUtcFromMillis.pipe(optional),
    /** When the session was pinned, as the client reported it. Absent when not pinned. */
    pinned: DateTimeUtcFromMillis.pipe(optional),
  }),
  title: Schema.String.pipe(optional),
  location: Location.Ref,
  subpath: RelativePath.pipe(optional),
  metadata: Metadata.pipe(optional),
  /** Evaluated after the agent's rules; the last matching rule wins. */
  permissions: Permission.Ruleset.pipe(optional),
  /** Session-level instructions added to every request's system prompt, above the baseline. */
  prompt: SessionEvent.Prompt.pipe(optional),
  revert: Revert.pipe(optional),
}).annotate({ identifier: "Session.Info" })

/**
 * A run starts at `busy` and ends at the `idle` that follows it, so `busy` outlives the run that wrote it. Presence
 * alone therefore does not mean running: only a start newer than the last end is live.
 *
 * A crash that never writes `idle` leaves that `busy` behind and reads as running until the next run ends. That is the
 * cost of inferring from persisted state; live execution state comes from the server's active-session list instead.
 */
export function sessionStatus(time: Info["time"]): "idle" | "running" {
  if (time.busy === undefined) return "idle"
  if (time.idle === undefined) return "running"

  return DateTime.isGreaterThan(time.busy, time.idle) ? "running" : "idle"
}

export const ListAnchor = Schema.Struct({
  id: ID,
  time: Schema.Finite,
  direction: Schema.Literals(["previous", "next"]),
}).annotate({ identifier: "Session.ListAnchor" })
export interface ListAnchor extends Schema.Schema.Type<typeof ListAnchor> {}

// These fields are also the session.list HTTP query parameters. Raw Schema.optional keeps that
// endpoint's OpenAPI parameters unchanged.
const ListFilterFields = {
  order: Schema.Literals(["asc", "desc"]).pipe(Schema.optional).annotate({
    description: "Session order for the first page. Use desc for newest first or asc for oldest first.",
  }),
  search: Schema.String.pipe(Schema.optional),
  parentID: Schema.Union([
    ID,
    Schema.Null.pipe(
      Schema.encodeTo(Schema.Literal("null"), {
        decode: SchemaGetter.transform(() => null),
        encode: SchemaGetter.transform(() => "null" as const),
      }),
    ),
  ])
    .annotate({ description: "Filter by parent session. Use null to return only root sessions." })
    .pipe(Schema.optional),
  archived: Schema.Literals(["true", "false"])
    .pipe(
      Schema.decodeTo(Schema.Boolean, {
        decode: SchemaGetter.transform((value) => value === "true"),
        encode: SchemaGetter.transform((value): "true" | "false" => (value ? "true" : "false")),
      }),
    )
    .annotate({
      description:
        "Filter by archive state. Use true to return only archived sessions or false to exclude them. Omit to include both.",
    })
    .pipe(Schema.optional),
  trashed: Schema.Literals(["true", "false"])
    .pipe(
      Schema.decodeTo(Schema.Boolean, {
        decode: SchemaGetter.transform((value) => value === "true"),
        encode: SchemaGetter.transform((value): "true" | "false" => (value ? "true" : "false")),
      }),
    )
    .annotate({
      description:
        "Filter by trash state. Use true to return only sessions waiting in the trash. Omit to leave trashed sessions out.",
    })
    .pipe(Schema.optional),
  subagent: Schema.Literals(["true", "false"])
    .pipe(
      Schema.decodeTo(Schema.Boolean, {
        decode: SchemaGetter.transform((value) => value === "true"),
        encode: SchemaGetter.transform((value): "true" | "false" => (value ? "true" : "false")),
      }),
    )
    .annotate({
      description:
        "Filter by child-agent state. Use true to return only sessions spawned by the subagent tool, or false to exclude them. Omit to include both.",
    })
    .pipe(Schema.optional),
  // PMT [270102]: btw 隔离会话的可见性由服务端过滤，避免客户端先截断再过滤破坏分页与条数。
  btw: Schema.Literals(["true", "false"])
    .pipe(
      Schema.decodeTo(Schema.Boolean, {
        decode: SchemaGetter.transform((value) => value === "true"),
        encode: SchemaGetter.transform((value): "true" | "false" => (value ? "true" : "false")),
      }),
    )
    .annotate({
      description:
        "Filter by btw mini-window isolation state. Use true to return only isolated btw sessions, or false to exclude them. Omit to include both.",
    })
    .pipe(Schema.optional),
}

export const ListFilter = Schema.Struct({
  ...ListFilterFields,
  directory: AbsolutePath.pipe(Schema.optional),
  project: Project.ID.pipe(Schema.optional),
  subpath: RelativePath.pipe(Schema.optional),
}).annotate({ identifier: "Session.ListFilter" })
export interface ListFilter extends Schema.Schema.Type<typeof ListFilter> {}

const ListCursorInput = Schema.Union([
  Schema.Struct({ ...ListFilterFields, directory: AbsolutePath, anchor: ListAnchor }),
  Schema.Struct({
    ...ListFilterFields,
    project: Project.ID,
    subpath: RelativePath.pipe(Schema.optional),
    anchor: ListAnchor,
  }),
  Schema.Struct({ ...ListFilterFields, anchor: ListAnchor }),
])
const ListCursorJson = Schema.fromJsonString(ListCursorInput)
const encodeListCursor = Schema.encodeSync(ListCursorJson)
const decodeListCursor = Schema.decodeUnknownEffect(ListCursorJson)

export const ListCursor = Schema.String.pipe(
  Schema.brand("SessionsCursor"),
  Schema.annotate({
    identifier: "SessionsCursor",
    description: "Opaque pagination cursor returned as cursor.previous or cursor.next in the previous response.",
  }),
  statics((schema) => {
    // Read the default constructor without caching it on the schema, so `make` can be replaced.
    const make = SchemaParser.make(schema)
    return {
      make: (input: typeof ListCursorInput.Type) => make(Base64Url.encode(encodeListCursor(input))),
      parse: (input: string) =>
        Effect.suspend(() => {
          const result = Base64Url.decodeString(input)
          return Result.isFailure(result)
            ? Effect.fail("Invalid cursor" as const)
            : decodeListCursor(result.success).pipe(Effect.mapError(() => "Invalid cursor" as const))
        }),
    }
  }),
)
export type ListCursor = typeof ListCursor.Type
