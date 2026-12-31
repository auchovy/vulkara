export * as SessionTransfer from "./transfer.js"

import { SessionTransfer } from "@vulkara/schema/session-transfer"
import { Tool } from "@vulkara/schema/tool"
import { Skill } from "@vulkara/schema/skill"
import { and, asc, eq, gt } from "drizzle-orm"
import { Clock, Context, DateTime, Effect, Layer, Schema } from "effect"
import { map } from "effect/Array"
import path from "path"
import { makeGlobalNode } from "@vulkara/util/effect/app-node"
import { App } from "../app.js"
import { Bus } from "../bus.js"
import { Database } from "../database/database.js"
import { DatabaseBatch } from "../database/batch.js"
import { Instance } from "../instance/service.js"
import { Location } from "../location.js"
import { Project } from "../project.js"
import { AbsolutePath, RelativePath } from "../schema.js"
import { Session } from "../session.js"
import { Slug } from "../util/slug.js"
import { SessionBlob } from "./blob.js"
import { SessionExecution } from "./execution.js"
import { SessionEvent } from "./event.js"
import { SessionMessage } from "./message.js"
import { SessionProjector } from "./projector.js"
import { SessionMessageTable, SessionTable, SessionTurnDiffTable } from "./sql.js"

export const Data = SessionTransfer.Data
export type Data = SessionTransfer.Data

export class ImportConflictError extends Schema.TaggedError<ImportConflictError>()(
  "SessionTransfer.ImportConflictError",
  { sessionID: Session.ID },
) {}

export interface Interface {
  readonly export: (input: {
    sessionID: Session.ID
    sanitize?: boolean
  }) => Effect.Effect<Data, Session.NotFoundError | Session.MessageDecodeError>
  /**
   * `reject` refuses a Session ID the destination already has. `replace` overwrites an existing Session with the
   * incoming transcript, keeping the destination's location and preserving the discarded tail as a fork.
   */
  readonly import: (input: {
    data: Data
    location: Location.Ref
    mode?: "reject" | "replace"
  }) => Effect.Effect<Session.Info, ImportConflictError | Session.NotFoundError | Session.BusyError>
}

export class Service extends Context.Service<Service, Interface>()("@vulkara/SessionTransfer") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const app = yield* App.Metadata
    const bus = yield* Bus.Service
    const { db } = yield* Database.Service
    const execution = yield* SessionExecution.Service
    const instances = yield* Instance.Service
    const projects = yield* Project.Service
    const sessions = yield* Session.Service
    const encodeMessage = Schema.encodeSync(SessionMessage.Info)
    const rows = (sessionID: Session.ID, messages: readonly SessionMessage.Info[], first = 1) =>
      messages.map((message, index) => {
        const encoded = encodeMessage(message)
        const { id: _, type, ...data } = encoded
        return {
          id: message.id,
          session_id: sessionID,
          type,
          seq: first + index,
          time_created: DateTime.toEpochMillis(message.time.created),
          data,
        }
      })

    // Replaces a destination transcript the share diverged from. The destination keeps its location and identity;
    // everything after the common message prefix follows the sharer. Its discarded tail survives as a fork, so
    // "the sharer wins" never quietly deletes local work.
    const replace = Effect.fn("SessionTransfer.replace")(function* (data: Data) {
      const sessionID = data.info.id
      const existing = yield* sessions.get(sessionID)
      if (yield* execution.isActive(sessionID)) return yield* new Session.BusyError({ sessionID })
      const current = yield* db
        .select({ id: SessionMessageTable.id, seq: SessionMessageTable.seq })
        .from(SessionMessageTable)
        .where(eq(SessionMessageTable.session_id, sessionID))
        .orderBy(asc(SessionMessageTable.seq))
        .all()
        .pipe(Effect.orDie)
      const incoming = data.messages.filter(isSettled)
      let prefix = 0
      while (prefix < current.length && prefix < incoming.length && current[prefix]!.id === incoming[prefix]!.id) {
        prefix++
      }
      if (prefix < current.length) yield* sessions.fork({ sessionID }).pipe(Effect.orDie)
      // PMT [261231]: 保留前缀可能含 seq 空洞，后续新行与删除边界都应基于最后一条保留行的真实 seq 而不是前缀条数。
      const boundarySeq = prefix === 0 ? 0 : current[prefix - 1]!.seq
      const messages = rows(sessionID, incoming.slice(prefix), boundarySeq + 1)
      // Only inline media the share carries becomes blobs, exactly as a fresh import does.
      const split = messages.map((message) => SessionBlob.split(message.data))
      const media = split.some((row) => row.moved) && (yield* SessionBlob.enabledFor(instances, existing))
      const importedAt = yield* Clock.currentTimeMillis
      const latest = yield* Bus.latestSequence(db, sessionID)
      yield* db
        .transaction(() =>
          Effect.gen(function* () {
            yield* db
              .delete(SessionMessageTable)
              .where(and(eq(SessionMessageTable.session_id, sessionID), gt(SessionMessageTable.seq, boundarySeq)))
              .run()
              .pipe(Effect.orDie)
            // Turn diffs are a cache keyed by the message that opened the turn; replaced rows must not keep old ones.
            yield* db
              .delete(SessionTurnDiffTable)
              .where(eq(SessionTurnDiffTable.session_id, sessionID))
              .run()
              .pipe(Effect.orDie)
            yield* SessionBlob.releaseFrom(db, sessionID, boundarySeq + 1)
            if (messages.length > 0) {
              if (media) yield* Effect.forEach(split, (row) => SessionBlob.save(db, row.blobs), { discard: true })
              const stored = media
                ? messages.map((message, index) => ({ ...message, data: split[index]!.data }))
                : messages
              for (const batch of DatabaseBatch.insertBatches(SessionMessageTable, stored))
                yield* db.insert(SessionMessageTable).values(batch).run().pipe(Effect.orDie)
              if (media)
                yield* Effect.forEach(
                  stored,
                  (message, index) =>
                    SessionBlob.recordHashes(
                      db,
                      { sessionID, messageID: message.id, seq: message.seq },
                      new Set(split[index]!.blobs.map((blob) => blob.hash)),
                    ),
                  { discard: true },
                )
            }
            yield* db
              .update(SessionTable)
              .set({
                title: data.info.title,
                agent: data.info.agent,
                model: data.info.model,
                metadata: data.info.metadata,
                permission: data.info.permissions,
                prompt: data.info.prompt,
                cost: data.info.cost,
                tokens_input: data.info.tokens.input,
                tokens_output: data.info.tokens.output,
                tokens_reasoning: data.info.tokens.reasoning,
                tokens_cache_read: data.info.tokens.cache.read,
                tokens_cache_write: data.info.tokens.cache.write,
                stat_turns: data.info.stats?.turns ?? null,
                stat_steps: data.info.stats?.steps ?? null,
                stat_model_time: data.info.stats?.modelTime ?? null,
                stat_tool_time: data.info.stats?.toolTime ?? null,
                stat_output_tokens: data.info.stats?.outputTokens ?? null,
                stat_context_tokens: data.info.stats?.contextTokens ?? null,
                time_updated: importedAt,
                time_busy:
                  data.info.time.idle && data.info.time.busy
                    ? Math.min(DateTime.toEpochMillis(data.info.time.idle), DateTime.toEpochMillis(data.info.time.busy))
                    : null,
                time_idle: data.info.time.idle ? DateTime.toEpochMillis(data.info.time.idle) : null,
                time_viewed:
                  data.info.time.idle && data.info.time.viewed
                    ? Math.min(
                        DateTime.toEpochMillis(data.info.time.idle),
                        DateTime.toEpochMillis(data.info.time.viewed),
                      )
                    : null,
                idle_outcome: data.info.time.idle ? (data.info.outcome ?? null) : null,
                time_archived: data.info.time.archived ? DateTime.toEpochMillis(data.info.time.archived) : null,
                time_pinned: data.info.time.pinned ? DateTime.toEpochMillis(data.info.time.pinned) : null,
                time_compacting: null,
                // Revert state points at the sharer's files and at history this side no longer has.
                revert: null,
              })
              .where(eq(SessionTable.id, sessionID))
              .run()
              .pipe(Effect.orDie)
            yield* Bus.reserveSequence(db, sessionID, Math.max(latest, boundarySeq) + messages.length)
          }),
        )
        .pipe(Effect.orDie)
      return yield* sessions.get(sessionID)
    })

    return Service.of({
      export: Effect.fn("SessionTransfer.export")(function* (input) {
        const data = {
          info: yield* sessions.get(input.sessionID),
          messages: (yield* sessions.messages({ sessionID: input.sessionID, order: "asc" })).filter(isSettled),
        }
        return input.sanitize ? sanitize(data) : data
      }),
      import: Effect.fn("SessionTransfer.import")(function* (input) {
        const sessionID = input.data.info.id
        const recorded = yield* db
          .select({ id: SessionTable.id })
          .from(SessionTable)
          .where(eq(SessionTable.id, sessionID))
          .get()
          .pipe(Effect.orDie)
        if (recorded) {
          if (input.mode !== "replace") return yield* new ImportConflictError({ sessionID })
          return yield* replace(input.data)
        }
        if (input.data.info.parentID) yield* sessions.get(input.data.info.parentID)
        const project = yield* projects.ensureOwner(input.location.directory)
        const importedAt = yield* Clock.currentTimeMillis
        const subpath = RelativePath.make(
          path.relative(project.directory, input.location.directory).replaceAll("\\", "/"),
        )
        const messages = rows(sessionID, input.data.messages.filter(isSettled))
        // Only inline media the import carries becomes blobs, and only its blobs get refs: refs it carried in
        // could otherwise keep or expose blobs it never held. The destination's config is loaded only when needed.
        const split = messages.map((message) => SessionBlob.split(message.data))
        const media =
          split.some((row) => row.moved) &&
          (yield* SessionBlob.enabledFor(instances, {
            ...input.data.info,
            projectID: project.id,
            location: input.location,
            subpath,
          }))
        yield* bus
          .publish(
            SessionEvent.Created,
            {
              sessionID,
              parentID: input.data.info.parentID,
              subagent: input.data.info.subagent,
              slug: Slug.create(),
              version: app.version,
              projectID: project.id,
              location: input.location,
              subpath,
              title: input.data.info.title,
              agent: input.data.info.agent,
              model: input.data.info.model,
              metadata: input.data.info.metadata,
              permissions: input.data.info.permissions,
              prompt: input.data.info.prompt,
            },
            {
              location: input.location,
              commit: (seq) =>
                Effect.gen(function* () {
                  if (messages.length > 0) {
                    if (media) yield* Effect.forEach(split, (row) => SessionBlob.save(db, row.blobs), { discard: true })
                    const stored = media
                      ? messages.map((message, i) => ({ ...message, data: split[i]!.data }))
                      : messages
                    for (const batch of DatabaseBatch.insertBatches(SessionMessageTable, stored))
                      yield* db.insert(SessionMessageTable).values(batch).run().pipe(Effect.orDie)
                    if (media)
                      yield* Effect.forEach(
                        stored,
                        (message, i) =>
                          SessionBlob.recordHashes(
                            db,
                            { sessionID, messageID: message.id, seq: message.seq },
                            new Set(split[i]!.blobs.map((blob) => blob.hash)),
                          ),
                        { discard: true },
                      )
                    yield* Bus.reserveSequence(db, sessionID, seq + messages.length)
                  }
                  yield* db
                    .update(SessionTable)
                    .set({
                      cost: input.data.info.cost,
                      tokens_input: input.data.info.tokens.input,
                      tokens_output: input.data.info.tokens.output,
                      tokens_reasoning: input.data.info.tokens.reasoning,
                      tokens_cache_read: input.data.info.tokens.cache.read,
                      tokens_cache_write: input.data.info.tokens.cache.write,
                      time_created: DateTime.toEpochMillis(input.data.info.time.created),
                      time_updated: importedAt,
                      time_busy:
                        input.data.info.time.idle && input.data.info.time.busy
                          ? Math.min(
                              DateTime.toEpochMillis(input.data.info.time.idle),
                              DateTime.toEpochMillis(input.data.info.time.busy),
                            )
                          : null,
                      time_idle: input.data.info.time.idle ? DateTime.toEpochMillis(input.data.info.time.idle) : null,
                      time_viewed:
                        input.data.info.time.idle && input.data.info.time.viewed
                          ? Math.min(
                              DateTime.toEpochMillis(input.data.info.time.idle),
                              DateTime.toEpochMillis(input.data.info.time.viewed),
                            )
                          : null,
                      idle_outcome: input.data.info.time.idle ? (input.data.info.outcome ?? null) : null,
                      time_archived: input.data.info.time.archived
                        ? DateTime.toEpochMillis(input.data.info.time.archived)
                        : null,
                      time_pinned: input.data.info.time.pinned
                        ? DateTime.toEpochMillis(input.data.info.time.pinned)
                        : null,
                    })
                    .where(eq(SessionTable.id, sessionID))
                    .run()
                    .pipe(Effect.orDie)
                }),
            },
          )
          .pipe(
            Effect.catchDefect((defect) =>
              defect instanceof SessionProjector.SessionAlreadyProjected
                ? Effect.fail(new ImportConflictError({ sessionID }))
                : Effect.die(defect),
            ),
          )
        return yield* sessions.get(sessionID).pipe(Effect.orDie)
      }),
    })
  }),
)

export const node = makeGlobalNode({
  service: Service,
  layer,
  deps: [App.node, Bus.node, Database.node, Instance.node, Project.node, Session.node, SessionExecution.node],
})

function isSettled(message: SessionMessage.Info) {
  if (message.type === "assistant") return message.time.completed !== undefined
  if (message.type === "shell" || message.type === "compaction") return message.status !== "running"
  return true
}

function redact(kind: string, id: string, value: string) {
  return value.trim() ? `[redacted:${kind}:${id}]` : value
}

function metadata(kind: string, id: string, value: Readonly<Record<string, unknown>> | undefined) {
  if (!value) return value
  return Object.keys(value).length > 0 ? { redacted: `${kind}:${id}` } : value
}

function sanitize(data: Data): Data {
  return {
    info: {
      ...data.info,
      title: data.info.title === undefined ? undefined : redact("session-title", data.info.id, data.info.title),
      metadata:
        data.info.metadata && Object.keys(data.info.metadata).length > 0
          ? { redacted: `session-metadata:${data.info.id}` }
          : data.info.metadata,
      location: {
        ...data.info.location,
        directory: AbsolutePath.make(`/${redact("session-directory", data.info.id, data.info.location.directory)}`),
      },
      revert: data.info.revert
        ? {
            ...data.info.revert,
            files: data.info.revert.files?.map((file, index) => ({
              ...file,
              file: redact("revert-file", String(index), file.file),
              patch: redact("revert-patch", String(index), file.patch),
            })),
          }
        : undefined,
    },
    messages: data.messages.map(sanitizeMessage),
  }
}

function sanitizeMessage(message: SessionMessage.Info): SessionMessage.Info {
  const meta = metadata("message-metadata", message.id, message.metadata)
  if (message.type === "user")
    return {
      ...message,
      metadata: meta,
      text: redact("text", message.id, message.text),
      files: message.files?.map((file, index) => ({
        ...file,
        data: "",
        source: { type: "inline" },
        name: file.name === undefined ? undefined : redact("file-name", String(index), file.name),
        description:
          file.description === undefined ? undefined : redact("file-description", String(index), file.description),
        mention: file.mention
          ? { ...file.mention, text: redact("file-mention", String(index), file.mention.text) }
          : undefined,
      })),
      agents: message.agents?.map((agent, index) => ({
        ...agent,
        name: redact("agent-name", String(index), agent.name),
        mention: agent.mention
          ? { ...agent.mention, text: redact("agent-mention", String(index), agent.mention.text) }
          : undefined,
      })),
      skills: message.skills?.map((skill, index) => ({
        ...skill,
        name: Skill.Name.make(redact("skill-name", String(index), skill.name)),
        text: skill.text === undefined ? undefined : redact("skill", String(index), skill.text),
        mention: skill.mention
          ? { ...skill.mention, text: redact("skill-mention", String(index), skill.mention.text) }
          : undefined,
      })),
    }
  if (message.type === "synthetic")
    return {
      ...message,
      metadata: meta,
      text: redact("synthetic", message.id, message.text),
      description:
        message.description === undefined
          ? undefined
          : redact("synthetic-description", message.id, message.description),
    }
  if (message.type === "system") return { ...message, metadata: meta, text: redact("system", message.id, message.text) }
  if (message.type === "skill") return { ...message, metadata: meta, text: redact("skill", message.id, message.text) }
  if (message.type === "shell")
    return {
      ...message,
      metadata: meta,
      command: redact("shell-command", message.id, message.command),
      output: message.output
        ? { ...message.output, output: redact("shell-output", message.id, message.output.output) }
        : undefined,
    }
  if (message.type === "assistant")
    return {
      ...message,
      metadata: meta,
      content: message.content.map((content) => {
        if (content.type === "text")
          return {
            ...content,
            text: redact("text", message.id, content.text),
            native: content.native ? { redacted: `text-native:${message.id}` } : undefined,
          }
        if (content.type === "reasoning")
          return {
            ...content,
            text: redact("reasoning", message.id, content.text),
            native: content.native ? { redacted: `reasoning-native:${message.id}` } : undefined,
          }
        return {
          ...content,
          native: content.native ? { redacted: `tool-native:${message.id}` } : undefined,
          state: sanitizeToolState(message.id, content.state),
        }
      }),
    }
  if (message.type === "compaction") {
    if (message.status === "failed")
      return {
        ...message,
        metadata: meta,
      }
    return {
      ...message,
      metadata: meta,
      summary: redact("compaction-summary", message.id, message.summary),
      ...(message.status === "completed" ? { native: metadata("compaction-native", message.id, message.native) } : {}),
    }
  }
  return { ...message, metadata: meta }
}

function sanitizeToolState(id: string, state: SessionMessage.ToolState): SessionMessage.ToolState {
  if (state.status === "streaming") return { ...state, input: redact("tool-input", id, state.input) }
  if (state.status === "running")
    return { ...state, input: { redacted: `tool-input:${id}` }, metadata: { redacted: `tool-metadata:${id}` } }
  const meta = state.metadata === undefined ? undefined : { redacted: `tool-metadata:${id}` }
  if (state.status === "completed")
    return {
      ...state,
      input: { redacted: `tool-input:${id}` },
      content: map(state.content, (item) => sanitizeToolContent(id, item)),
      metadata: meta,
    }
  return {
    ...state,
    input: { redacted: `tool-input:${id}` },
    content: state.content ? map(state.content, (item) => sanitizeToolContent(id, item)) : undefined,
    metadata: meta,
  }
}

function sanitizeToolContent(id: string, content: Tool.Content): Tool.Content {
  if (content.type === "text") return { ...content, text: redact("tool-output", id, content.text) }
  return {
    ...content,
    uri: redact("tool-file-uri", id, content.uri),
    name: content.name === undefined ? undefined : redact("tool-file-name", id, content.name),
  }
}
