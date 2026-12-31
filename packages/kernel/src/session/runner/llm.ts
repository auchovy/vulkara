export * as SessionRunnerLLM from "./llm.js"

import { Message } from "@vulkara/ai/effect"
// PMT ISSUE [261227]: 尾部 MAX_STEPS 注入必须经过上下文模块的字节预算裁决，不再无条件追加。
import { Budget } from "@vulkara/context"
import { and, desc, eq, inArray, sql } from "drizzle-orm"
// PMT ISSUE [261228]: narrow the guard revision from session metadata via Predicate.
import { Cause, Effect, Exit, FiberMap, Layer, Predicate } from "effect"
import { Database } from "../../database/database.js"
import { Bus } from "../../bus.js"
import { LocationLifecycle } from "../../location-lifecycle.js"
import { InstructionState } from "../instruction-state.js"
import { L6Settlement } from "../l6-settlement.js"
import { SessionCompaction } from "../compaction.js"
import { SessionContext } from "../context.js"
import { SessionContextSnapshot } from "../context-snapshot.js"
import { SessionEvent } from "../event.js"
import { SessionInbox } from "../inbox.js"
import { SessionBackground } from "../background.js"
import { Job } from "../../job.js"
import { MemoryService } from "../../memory/service.js"
import { SessionHistory } from "../history.js"
import { SessionModelRequest } from "../model-request.js"
import { SessionContextText } from "../context-text.js"
import { SessionModelTransport } from "../model-transport.js"
import { SessionMessage } from "../message.js"
import { SessionSchema } from "../schema.js"
import { SessionStore } from "../store.js"
// PMT ISSUE [261228]: read session metadata for the per-session exploration guard switch.
import { SessionMessageTable, SessionTable } from "../sql.js"
import { SessionTitle } from "../title.js"
import { toSessionError } from "../to-session-error.js"
import { DrainResult, Service, type Interface } from "./index.js"
import { Snapshot } from "../../snapshot.js"
import { makeLocationNode } from "@vulkara/util/effect/app-node"
import { llmClient } from "../../effect/app-node-platform.js"
import { StepFailedError } from "../error.js"
import { SessionRunnerRetry } from "./retry.js"
import { SessionStep } from "./step.js"
// PMT ISSUE [261227]: 用进度账本状态机替换按只读工具计数的探索守卫。
import { ExplorationGuard } from "./exploration-guard.js"
import { Tool } from "../../tool.js"
import { effectiveName } from "../../tool/runtime.js"
import { ToolOutput } from "../../tool-output.js"
import { Plugin } from "../../plugin.js"
import { PluginHooks } from "../../plugin/hooks.js"
import { SessionTurnSuppliers } from "../turn-suppliers.js"

const CONTINUE_AFTER_INCOMPLETE_STREAM =
  "The previous response was interrupted. Continue from where you left off without repeating completed content."

const CONTINUE_AFTER_OUTPUT_LIMIT =
  "Your last response hit the output token limit (stop reason: length). Do not apologize, recap, or repeat yourself. Break the remaining work into smaller pieces."

type DrainInput = Parameters<Interface["drain"]>[0]

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const lifecycle = yield* LocationLifecycle.Service
    const store = yield* SessionStore.Service
    const context = yield* SessionContext.Service
    const modelTransport = yield* SessionModelTransport.Service
    const db = (yield* Database.Service).db
    const memoryService = yield* MemoryService.Service
    const compaction = yield* SessionCompaction.Service
    const plugins = yield* Plugin.Service
    const hooks = yield* PluginHooks.Service
    const jobs = yield* Job.Service
    const title = yield* SessionTitle.Service
    const steps = yield* SessionStep.make
    const registry = yield* Tool.Service
    // Title generation starts once input is visible and must not delay model execution.
    const titles = yield* FiberMap.make<SessionSchema.ID, void, never>()

    // Each drain is one turn and starts its own trace, whatever fiber woke it.
    const drain = Effect.fn("SessionRunner.drain", { root: true })(function* (input: DrainInput) {
      const sessionID = input.sessionID
      let force = input.force
      let continuing = input.continuation !== undefined
      let step = input.continuation?.step ?? 1
      let entering = true
      let stepped = input.stepped ?? false
      // PMT ISSUE [261227]: each drain keeps its own progress ledger so a turn cannot spin without results.
      // PMT ISSUE [261228]: mutable so toggling the session switch resets the ledger before it can fire again.
      let guard = ExplorationGuard.create()
      // PMT ISSUE [261228]: tracks the toggle revision so every switch flip resets counters, even an off-then-on flip within one step.
      let guardRevision: number | undefined
      const promotable = input.promotable ?? "input"
      if (!force && !continuing && !stepped) {
        const pending = yield* SessionInbox.nextPromotable(db, sessionID, "input")
        if (!pending) return DrainResult.Complete()
        const control = pending.type === "compaction" || pending.type === "move"
        if (promotable === "steer" && pending.delivery === "kinbox" && !control) return DrainResult.Complete()
      }
      yield* plugins.awaitActivation
      yield* settleStaleCompactions(sessionID)
      yield* settleStaleToolCalls(sessionID)

      const advanceToStep = Effect.fn("SessionRunner.advanceToStep")(() =>
        Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            while (true) {
              if (lifecycle.isClosed()) {
                yield* restore(modelTransport.close(sessionID))
                return DrainResult.Reloaded({
                  force,
                  continuation: continuing ? { step } : undefined,
                  stepped: !continuing && stepped ? true : undefined,
                })
              }
              // Location entry and idle boundaries allow queued controls, not necessarily queued prompts.
              const pending = yield* SessionInbox.serialized(
                sessionID,
                Effect.gen(function* () {
                  const next = yield* SessionInbox.nextPromotable(
                    db,
                    sessionID,
                    entering || !continuing ? "input" : "steer",
                  )
                  if (next?.type === "compaction")
                    yield* bus.publishAll([
                      [SessionEvent.InboxDelivered, { sessionID, inboxID: next.id }],
                      [SessionEvent.Compaction.Started, { sessionID, reason: "manual", inputID: next.id }],
                    ])
                  if (next?.type === "move")
                    yield* restore(
                      Effect.gen(function* () {
                        yield* modelTransport.close(sessionID)
                        yield* bus.publishAll([
                          [SessionEvent.InboxDelivered, { sessionID, inboxID: next.id }],
                          [SessionEvent.Moved, { sessionID, ...next.payload }],
                        ])
                      }),
                    )
                  return next
                }),
              )
              if (!continuing && pending?.delivery !== "steer") {
                entering = true
                step = 1
              }
              if (pending?.type === "move")
                return DrainResult.Moved({
                  continuation: continuing ? { step } : undefined,
                  stepped: !continuing && stepped ? true : undefined,
                })
              if (pending?.type === "compaction") {
                const compacted = yield* restore(
                  Effect.gen(function* () {
                    yield* plugins.awaitActivation
                    const selected = yield* context.select(sessionID)
                    const model = yield* context.resolveModel(selected.session)
                    // Preview updates without admitting them after the already-delivered compaction marker.
                    const history = yield* SessionHistory.preview(db, sessionID, selected.instructions, model.ref)
                    return yield* compaction.compact({
                      reason: "manual",
                      inputID: pending.id,
                      context: {
                        session: selected.session,
                        agent: selected.agent,
                        tools: selected.tools,
                        model,
                        initial: history.initial,
                        project: selected.project,
                        messages: history.messages,
                        // The manual compaction is a real request; it must be measured the way the runner sends it.
                      },
                    })
                  }).pipe(
                    Effect.catch((error) =>
                      bus.publish(SessionEvent.Compaction.Failed, {
                        sessionID,
                        reason: "manual",
                        inputID: pending.id,
                        error: toSessionError(error),
                      }),
                    ),
                  ),
                ).pipe(Effect.exit)
                if (Exit.isFailure(compacted)) {
                  yield* bus.publish(SessionEvent.Compaction.Failed, {
                    sessionID,
                    reason: "manual",
                    error: Cause.hasInterruptsOnly(compacted.cause)
                      ? { type: "aborted", message: "Compaction cancelled" }
                      : { type: "compaction.failed", message: Cause.pretty(compacted.cause) },
                    inputID: pending.id,
                  })
                  return yield* Effect.failCause(compacted.cause)
                }
                force = false
                continue
              }
              if (!force && !continuing && (!pending || (pending.delivery === "kinbox" && promotable === "steer"))) {
                // Control-only drains such as a manual compaction never ran the model, so they skip the hook.
                if (pending || !stepped) return DrainResult.Complete()
                // The Session would go idle; a plugin may admit input to keep this execution working.
                yield* restore(
                  SessionBackground.outstanding(jobs, store, sessionID).pipe(
                    Effect.flatMap((background) =>
                      hooks.trigger("session", "experimental.idle", { sessionID, background }),
                    ),
                  ),
                )
                if (!(yield* SessionInbox.has(db, sessionID, "input"))) return DrainResult.Complete()
                continue
              }
              const ready = yield* restore(
                Effect.gen(function* () {
                  const selected = yield* prepareContext(sessionID)
                  const promoted = yield* SessionInbox.promote(
                    db,
                    bus,
                    sessionID,
                    entering && !continuing ? promotable : "steer",
                  )
                  // A control admitted during context preparation owns this boundary.
                  if (promoted === undefined) return undefined
                  if (promoted > 0 && !selected.session.subagent && SessionTitle.isUntitled(selected.session))
                    yield* FiberMap.run(titles, sessionID, title.generate(sessionID), {
                      onlyIfMissing: true,
                    })
                  if (promoted > 0) step = 1
                  return { _tag: "Ready" as const, context: yield* context.load(selected) }
                }),
              )
              if (ready) return ready
            }
          }),
        ),
      )

      while (true) {
        const next = yield* advanceToStep()
        if (next._tag !== "Ready") return next
        // PMT ISSUE [261228]: read the per-session guard switch from session metadata before every step so toggling takes effect mid-turn.
        const guardSetting = yield* db
          .select({ metadata: SessionTable.metadata })
          .from(SessionTable)
          .where(eq(SessionTable.id, sessionID))
          .get()
          .pipe(Effect.orDie)
        const enabled = guardSetting?.metadata?.explorationGuard !== false
        const revision = guardSetting?.metadata?.explorationGuardRev
        const currentRevision = Predicate.isNumber(revision) ? revision : undefined
        // PMT ISSUE [261228]: reset the ledger whenever the switch flips (or stays off) so stale counts never carry over.
        if (!enabled || currentRevision !== guardRevision) {
          guard = ExplorationGuard.create()
          guardRevision = currentRevision
        }
        // PMT ISSUE [261228]: deliver the live guard warning as a chronological system update on every request tail.
        const result = yield* runStep(next.context, step, enabled ? ExplorationGuard.reminder(guard) : undefined)
        continuing = result.needsContinuation
        stepped = true
        step++
        force = false
        entering = false
        if (result.tools.length === 0 || !enabled) continue
        // PMT ISSUE [261227]: judge progress by new tool results, workspace changes and context budget instead of read-only flags.
        const action = ExplorationGuard.observe(guard, {
          tools: result.tools,
          changed: result.changed,
          compacted: result.compacted,
        })
        if (action.type === "none") continue
        yield* bus.publish(SessionEvent.Synthetic, {
          sessionID,
          // PMT ISSUE [261228]: the transcript keeps plain notice text; the model receives the live warning as a system update.
          text: action.text,
          description: "exploration-guard",
          metadata: { notice: "exploration-guard", guard: action.type },
        })
        if (action.type === "terminate") return DrainResult.Complete()
      }
    })

    const prepareContext = Effect.fn("SessionRunner.prepareContext")(function* (sessionID: SessionSchema.ID) {
      // Plugins can reload mid-turn; each step and retry must read the settled agents, models and skills.
      yield* plugins.awaitActivation
      const selected = yield* context.select(sessionID)
      // A blocked initial instruction baseline must leave admitted input pending.
      yield* InstructionState.prepare(db, bus, selected.instructions, sessionID)
      return selected
    })

    /** Owns logical Step policy; each attempt owns its streaming, tools, and durable settlement. */
    // PMT ISSUE [261228]: accept the current guard reminder so each request tail carries the latest warning.
    const runStep = Effect.fn("SessionRunner.runStep")(function* (
      first: SessionContext.Loaded,
      step: number,
      reminder?: string,
    ) {
      const sessionID = first.session.id
      let assistantMessageID = SessionMessage.ID.create()
      const retry = yield* SessionRunnerRetry.make(bus, sessionID)
      let initial: SessionContext.Loaded | undefined = first
      let recoverOverflow = true
      let recoverContinuation = true
      // PMT ISSUE [261227]: report auto or overflow compaction to the guard so context exhaustion can end an unproductive turn.
      let compactedDuringStep = false
      // PMT [261231]: 限制同一 step 内自动压缩的次数，避免压缩后上下文仍未收敛时无限循环。
      let autoCompactions = 0
      while (true) {
        // Reuse boundary preparation once; retries refresh context without delivering more input.
        const loaded = initial ?? (yield* prepareContext(sessionID).pipe(Effect.flatMap(context.load)))
        initial = undefined
        const estimate = SessionCompaction.estimatePrompt(loaded)
        const compacted = yield* compaction.compact({ reason: "auto", context: loaded, estimate })
        if (compacted.status === "failed") return yield* new StepFailedError({ error: compacted.error })
        if (compacted.status === "completed") {
          // PMT ISSUE [261227]: mark the step as compacted for the exploration guard.
          compactedDuringStep = true
          assistantMessageID = SessionMessage.ID.create()
          // PMT [261231]: 连续自动压缩超过上限仍未收敛时直接失败，避免死循环。
          if (++autoCompactions > 3)
            return yield* new StepFailedError({
              error: {
                type: "compaction.failed",
                message: "Automatic compaction did not converge within the allowed attempts",
              },
            })
          continue
        }
        yield* compaction.precompute(Effect.succeed(loaded), estimate)
        const stepLimitReached = loaded.agent.info.steps !== undefined && step >= loaded.agent.info.steps
        // The volatile parts are recomputed every step but only adopted when the snapshot is missing or stale; on a
        // hit the prefix keeps its frozen bytes, so live project and session instructions never re-enter the request.
        const snapshot = yield* SessionContextSnapshot.resolve(db, {
          sessionID,
          baselineEpoch: (yield* InstructionState.epochOf(db, sessionID)) ?? -1,
          agentID: loaded.agent.id,
          modelID: `${loaded.model.ref.providerID}/${loaded.model.ref.id}`,
          // PMT ISSUE [261226]: 清理 L2/L1 层编号，直接描述冻结的工具声明与系统基线。
          // Tool declarations are frozen with the prefix: a hit replays the stored array even if
          // the live registry changed (plugin install/unload), keeping system+tools byte-identical.
          tools: loaded.tools.definitions,
          // Frozen with the prefix: a compaction rebakes it, and that rebake is what the panel must
          // show as the frozen system segment moving. `parts` alone cannot carry it — the baseline is
          // not a volatile segment.
          baseline: loaded.initial,
          live: SessionModelRequest.volatileParts({
            agent: loaded.agent.info,
            tools: loaded.tools,
            project: loaded.project,
            sessionPrompt: loaded.session.prompt,
            catalog: loaded.model.catalog,
          }),
        })
        // Execution still goes through the live registry (`execute`), so a tool dropped from it
        // answers unavailable while the request keeps advertising the frozen declaration.
        const tools = { ...loaded.tools, definitions: snapshot.tools }
        const transcript = SessionModelRequest.baseTranscript({
          agent: loaded.agent.info,
          model: loaded.model,
          tools,
          initial: loaded.initial,
          l4: loaded.l4,
          project: loaded.project,
          sessionPrompt: loaded.session.prompt,
          messages: loaded.messages,
          volatile: snapshot.parts,
        })
        // PMT ISSUE [261227]: MAX_STEPS 是尾部供给者，先过 Budget.applyBudget；被整条丢弃时不再追加该提示。
        const maxSteps = stepLimitReached
          ? Budget.applyBudget(
              [
                {
                  id: SessionTurnSuppliers.MAX_STEPS.id,
                  source: "turn-supplier",
                  text: SessionTurnSuppliers.MAX_STEPS.text,
                },
              ],
              SessionTurnSuppliers.MAX_STEPS.budget,
            ).kept
          : []
        const prepared = yield* context.request
          .primary({
            session: loaded.session,
            agent: loaded.agent.id,
            model: loaded.model,
            tools,
            system: transcript.system,
            messages: [
              ...transcript.messages,
              // PMT ISSUE [261228]: a privileged system update keeps guard warnings authoritative instead of user chatter.
              ...(reminder === undefined ? [] : [Message.system(reminder)]),
              // PMT ISSUE [261226]: 清理 L8 与设计文档编号，直接描述尾部注入。
              // Tail channel: the text is the max-steps constant; shape and position of the
              // injection are unchanged.
              ...(maxSteps.length > 0 ? [Message.assistant(maxSteps[0]!.text)] : []),
            ],
            // Keep tool definitions on the final Step to preserve the provider's cached prefix.
            toolChoice: stepLimitReached ? "none" : undefined,
            webSocket: "session",
            inputTokens: estimate,
          })
          .pipe(
            // The hook event holds every message from before images are bounded, screenshots included, and is a separate
            // copy once a plugin hook has rewritten it. The step and its tool callbacks live as long as the slowest tool,
            // so they keep only what they use.
            Effect.map((prepared) => ({
              request: prepared.request,
              options: prepared.options,
              retry: prepared.retry,
              executeTool: prepared.executeTool,
              // Keep the hook's injection report, but not the event's full message copy.
              injected: prepared.event.injected,
            })),
          )
        // The notices ride the request that is about to stream, and they are also appended to the transcript:
        // the frozen system prefix keeps the old value until the next compaction, so a notice that only rode
        // this one request would be forgotten the moment the step ends. The durable row is what makes the
        // statement part of history, which is where a runtime change belongs.
        if (loaded.l4 !== undefined && loaded.l4.length > 0) {
          yield* bus.publish(SessionEvent.Synthetic, {
            sessionID,
            text: SessionModelRequest.renderNotices(loaded.l4),
            description: "context",
            metadata: { notice: "context" },
          })
          yield* InstructionState.markNotified(
            db,
            sessionID,
            loaded.l4.map((notice) => notice.key),
          )
        }
        // PMT ISSUE [261226]: 清理 L6 层编号，说明记忆注入的结算职责。
        // Memory settlement belongs to the context system, not to the memory plugin: the plugin retrieves
        // and reports a block, and what the conversation keeps is assembly state.
        //
        // The memory block stays a live injection channel — another system's stored memory reaches the model
        // this way, and the step that first learns something is the step that needs to read it. What
        // settlement changes is that the delivery is also folded into the transcript, as its own durable row,
        // so later turns read it from history rather than being sent it again. A memory already in this
        // epoch's transcript is therefore dropped from the block; a new or edited one still rides it.
        //
        // A removal is asked of the memory store rather than inferred from an empty retrieval: relevance is not
        // existence, and reporting a live memory as deleted is worse than saying nothing.
        const epochStart = (yield* InstructionState.epochOf(db, sessionID)) ?? 0
        const memory = (prepared.injected ?? []).filter((entry) => entry.key === "memory")
        const settled = yield* Effect.gen(function* () {
          const state = yield* L6Settlement.known({ db, sessionID, epochStart })
          const delivered = memory.flatMap((entry) =>
            (entry.items ?? []).map((item) => ({ name: item.name, text: item.text })),
          )
          // `topic` is what a later turn matches what the user typed against, so it comes from the trigger
          // table — the same exact surface forms the retrieval channel already keys on — rather than from the
          // memory's tags, which describe the subject instead of naming it.
          const topics = yield* memoryService.topics([
            ...new Set([...delivered.map((item) => item.name), ...state.known.keys()]),
          ])
          const withTopic = delivered.map((item) => ({ ...item, topic: topics.get(item.name) }))
          return L6Settlement.settle({
            known: state.known,
            seq: state.nextSeq,
            absent: state.known.size === 0 ? [] : yield* memoryService.absent([...state.known.keys()]),
            delivered: withTopic,
          })
        })
        const messages = L6Settlement.rewrite({
          messages: prepared.request.messages,
          blocked: new Set(memory.map((entry) => entry.text)),
          replacement: settled.append ?? "",
        })
        if (settled.append !== undefined) {
          // The row is the reader's snapshot of what it settled, so it carries the memory itself (body,
          // tags, scope) rather than an id the transcript would have to look up again.
          const details = yield* memoryService.details(settled.items.map((item) => item.name))
          // Published straight to the durable stream rather than admitted through the inbox: this row is
          // history for the next turn, not work to run now, and admitting it would wake a second execution
          // for the step that is already streaming. The metadata is what a later turn reads back to know
          // which memories this row already settled.
          yield* bus.publish(SessionEvent.Synthetic, {
            sessionID,
            text: settled.append,
            description: L6Settlement.marker.kind,
            metadata: {
              ...L6Settlement.record({ settled: settled.items, removed: settled.removed, details }),
              notice: "memory",
            },
          })
        }
        // Advertised name to the mark the tool itself declares, so the part carries its icon with no UI table.
        const iconByName = new Map(
          (yield* registry.list()).flatMap((tool) =>
            tool.icon === undefined ? [] : [[effectiveName(tool), tool.icon] as const],
          ),
        )
        // The bodies go to the content table once per hash; the Step records only their identities.
        const injected = SessionContextText.reduce([
          ...SessionModelRequest.contextSources(prepared.request.system),
          ...SessionModelRequest.hookContextSources(
            (prepared.injected ?? []).flatMap((entry) =>
              entry.key === "memory"
                ? settled.items.length === 0
                  ? []
                  : [{ ...entry, text: settled.append ?? "", items: settled.items }]
                : [entry],
            ),
          ),
        ])
        yield* SessionContextText.store(db, injected.bodies)
        const outcome = yield* steps.attempt({
          isLocationClosed: lifecycle.isClosed,
          sessionID,
          assistantMessageID,
          agent: loaded.agent.id,
          model: loaded.model,
          context: [...injected.records],
          toolIcon: (name) => iconByName.get(name),
          prepared: {
            ...prepared,
            // The settled messages, not the hook's: what the model reads is the cut, so the step must stream
            // this request and the transscript must audit it.
            request: { ...prepared.request, messages },
            // A tool call can arrive during a reload; its permission check reads the session's agent.
            executeTool: (call) => plugins.awaitActivation.pipe(Effect.andThen(prepared.executeTool(call))),
          },
          retry: (cause, error, proposed) =>
            retry.decide({
              cause,
              error,
              agent: loaded.agent.id,
              model: loaded.model.ref,
              hook: prepared.retry,
              retry: proposed,
            }),
          recoverContinuation,
          recoverOverflow: Effect.suspend(() =>
            recoverOverflow
              ? compaction
                  .compact({ reason: "overflow", context: loaded, estimate })
                  .pipe(Effect.map((result) => result.status === "completed"))
              : Effect.succeed(false),
          ),
        })
        const completed = yield* SessionStep.Outcome.$match(outcome, {
          Completed: Effect.fnUntraced(function* (outcome) {
            // The Session is about to go idle, which leaves the background summary time to finish.
            if (!outcome.needsContinuation)
              yield* compaction.precompute(
                store.context(sessionID).pipe(Effect.map((messages) => ({ ...loaded, messages }))),
              )
            // PMT ISSUE [261227]: carry progress observations back to the drain loop.
            return {
              needsContinuation: outcome.needsContinuation,
              tools: outcome.tools ?? [],
              changed: outcome.changed === true,
              compacted: compactedDuringStep,
            }
          }),
          Retry: (outcome) =>
            retry.wait({
              decision: outcome.decision,
              error: outcome.error,
              assistantMessageID,
            }),
          Continue: Effect.fnUntraced(function* (outcome) {
            yield* retry.wait({
              decision: outcome.decision,
              error: outcome.error,
              assistantMessageID,
            })
            yield* bus.publish(SessionEvent.Synthetic, { sessionID, text: CONTINUE_AFTER_INCOMPLETE_STREAM })
            assistantMessageID = SessionMessage.ID.create()
          }),
          OutputLimit: Effect.fn("SessionRunner.continueOutputLimit")(function* (outcome) {
            // The current response is included. User input or any other finish breaks the streak.
            const recent = yield* db
              .select({
                type: SessionMessageTable.type,
                finish: sql<string | null>`json_extract(${SessionMessageTable.data}, '$.finish')`,
              })
              .from(SessionMessageTable)
              .where(
                and(
                  eq(SessionMessageTable.session_id, sessionID),
                  inArray(SessionMessageTable.type, ["user", "assistant"]),
                ),
              )
              .orderBy(desc(SessionMessageTable.seq))
              .limit(3)
              .all()
              .pipe(Effect.orDie)
            const exhausted =
              recent.length === 3 && recent.every((row) => row.type === "assistant" && row.finish === "length")
            if (exhausted)
              return yield* new StepFailedError({
                error: {
                  type: "output-limit",
                  message: "Response still truncated after two output token limit continuations",
                },
              })
            if (outcome.needsContinuation)
              // PMT ISSUE [261227]: keep the runStep result shape uniform on the output-limit continuation path.
              return { needsContinuation: true, tools: [], changed: false, compacted: compactedDuringStep }
            yield* bus.publish(SessionEvent.Synthetic, { sessionID, text: CONTINUE_AFTER_OUTPUT_LIMIT })
            assistantMessageID = SessionMessage.ID.create()
          }),
          Compacted: Effect.fnUntraced(function* () {
            // PMT ISSUE [261227]: overflow compaction also counts as context exhaustion for the guard.
            compactedDuringStep = true
            recoverOverflow = false
            assistantMessageID = SessionMessage.ID.create()
          }),
          RecoverFull: Effect.fnUntraced(function* () {
            recoverContinuation = false
          }),
        })
        if (completed !== undefined) return completed
      }
    })

    const settleStaleCompactions = Effect.fn("SessionRunner.settleStaleCompactions")(function* (
      sessionID: SessionSchema.ID,
    ) {
      // A process death skips compaction finalizers. Include orphans behind a
      // completed checkpoint, and settle newest first to match event projection.
      const rows = yield* db
        .select()
        .from(SessionMessageTable)
        .where(
          and(
            eq(SessionMessageTable.session_id, sessionID),
            eq(SessionMessageTable.type, "compaction"),
            sql`json_extract(${SessionMessageTable.data}, '$.status') = 'running'`,
          ),
        )
        .orderBy(desc(SessionMessageTable.seq))
        .all()
        .pipe(Effect.orDie)
      for (const row of rows) {
        const message = yield* SessionHistory.decodeMessageRow(row)
        if (message.type !== "compaction") continue
        yield* bus.publish(SessionEvent.Compaction.Failed, {
          sessionID,
          reason: message.reason,
          inputID: message.id,
          error: { type: "compaction.interrupted", message: "Compaction was interrupted" },
        })
      }
    })

    const settleStaleToolCalls = Effect.fn("SessionRunner.settleStaleToolCalls")(function* (
      sessionID: SessionSchema.ID,
    ) {
      for (const message of yield* SessionHistory.incompleteAssistants(db, sessionID)) {
        if (message.type !== "assistant") continue
        for (const tool of message.content) {
          if (tool.type !== "tool" || (tool.state.status !== "streaming" && tool.state.status !== "running")) continue
          const metadata = tool.state.status === "running" ? tool.state.metadata : undefined
          const childID =
            tool.name === "subagent" && typeof metadata?.sessionID === "string" ? metadata.sessionID : undefined
          yield* bus.publish(SessionEvent.Tool.Failed, {
            sessionID,
            assistantMessageID: message.id,
            id: tool.id,
            error: {
              type: "aborted",
              message: `Tool execution interrupted: ${tool.name}${childID ? ` (sessionID: ${childID})` : ""}`,
            },
            ...(metadata && Object.keys(metadata).length > 0 ? { metadata } : {}),
            executed: tool.executed === true,
          })
        }
      }
    })

    return Service.of({
      drain: (input) => drain(input).pipe(Effect.annotateSpans("session.id", input.sessionID)),
    })
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [
    Bus.node,
    LocationLifecycle.node,
    llmClient,
    SessionContext.node,
    SessionModelTransport.node,
    SessionStore.node,
    SessionCompaction.node,
    Plugin.node,
    PluginHooks.node,
    Job.node,
    SessionTitle.node,
    Snapshot.node,
    Tool.node,
    ToolOutput.node,
    Database.node,
    MemoryService.node,
  ],
})
