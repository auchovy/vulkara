export * as Fleet from "./fleet.js"

import { App } from "@vulkara/core/app"
import { Project } from "@vulkara/core/project"
import { AbsolutePath } from "@vulkara/schema/schema"
import { Session } from "@vulkara/core/session"
import { SessionTransfer } from "@vulkara/core/session/transfer"
import { Global } from "@vulkara/util/global"
import { httpClient } from "@vulkara/util/effect/app-node-platform"
import { makeGlobalNode } from "@vulkara/util/effect/app-node"
import { Clock, Context, Effect, Layer, Option, Queue, Ref, Result, Schema } from "effect"
import { HttpClient } from "effect/http"
import { mkdir, stat } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { Distribution } from "./distribution.js"

/**
 * Fleet membership: this process registers itself with the distribution service, heartbeats so other machines can see
 * it, and imports sessions they send. The distribution service is a relay only — a share is one file that lives for a day at most.
 *
 * A machine is the Vulkara server process, not the desktop window: the import, its compaction and the outgoing share
 * all need the Session database, and the heartbeat must not stop when a window is minimized or closed.
 */

const HEARTBEAT = "20 seconds"
/** The distribution service treats a machine as offline after a minute without a heartbeat; the client caches the flag per heartbeat. */
const OFFLINE_AFTER = 60_000
/** A parent chain this deep is a cycle or a corrupt transcript; refuse rather than loop. */
const MAX_ANCESTORS = 32
/** Where a share lands when this machine has no Project named like the sender's directory. */
const SHARED = "共享会话"

export interface Options {
  readonly enabled?: boolean
}

export interface Status {
  readonly machine: { readonly id: string; readonly name: string; readonly platform: string; readonly version: string }
  readonly reachable: boolean
  readonly machines: ReadonlyArray<{
    readonly id: string
    readonly name: string
    readonly version: string
    readonly platform: string
    readonly lastSeen: string
    readonly online: boolean
  }>
  readonly incoming: ReadonlyArray<Distribution.Incoming>
  readonly outgoing: ReadonlyArray<Distribution.Outgoing>
}

export interface Interface {
  readonly status: Effect.Effect<Status>
  /** Sends a session and the ancestors an importer needs, waiting only for the distribution service to accept the package. */
  readonly share: (input: {
    readonly sessionID: Session.ID
    readonly target: string
  }) => Effect.Effect<{ readonly id: string }, Session.NotFoundError | Session.MessageDecodeError | Error>
  /**
   * Turns fleet membership on or off at runtime. The desktop app owns the experimental switch, so the server keeps no
   * copy of it across restarts.
   */
  readonly setEnabled: (enabled: boolean) => Effect.Effect<void>
  /** Registers and heartbeats while enabled, until the process ends. */
  readonly run: Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@vulkara/Fleet") {}

interface Identity {
  readonly id: string
  readonly name: string
}

interface Snapshot {
  readonly reachable: boolean
  readonly machines: ReadonlyArray<Distribution.Machine>
  readonly incoming: ReadonlyArray<Distribution.Incoming>
  readonly outgoing: ReadonlyArray<Distribution.Outgoing>
}

const empty: Snapshot = { reachable: false, machines: [], incoming: [], outgoing: [] }

const fallbackName = "vulkara"

export const configured = (options: Options = {}) =>
  makeGlobalNode({
    service: Service,
    deps: [App.node, Global.node, Project.node, Session.node, SessionTransfer.node, httpClient],
    layer: Layer.effect(
      Service,
      Effect.gen(function* () {
        const app = yield* App.Metadata
        const global = yield* Global.Service
        const projects = yield* Project.Service
        const sessions = yield* Session.Service
        const transfer = yield* SessionTransfer.Service
        const distribution = Distribution.make(yield* HttpClient.HttpClient)
        const identity = yield* Effect.promise(() => loadIdentity(global.data))
        const state = yield* Ref.make(empty)
        const enabled = yield* Ref.make(options.enabled === true)
        // Wakes the loop on a toggle, so enabling registers immediately and disabling stops before the next heartbeat.
        const changes = yield* Queue.unbounded<void>()
        const registration: Distribution.Registration = {
          name: identity.name,
          version: app.version,
          platform: process.platform,
        }

        const present = (directory: string) =>
          Effect.promise(() =>
            stat(directory).then(
              () => true,
              () => false,
            ),
          )

        // A Session whose Project is not on this machine still has to open somewhere: one inbox directory beside the
        // user's documents, or the data directory when Documents is redirected or not writable.
        const shareInbox = Effect.fnUntraced(function* () {
          for (const directory of [path.join(os.homedir(), "Documents", SHARED), path.join(global.data, SHARED)]) {
            const created = yield* Effect.promise(() =>
              mkdir(directory, { recursive: true }).then(
                () => true,
                () => false,
              ),
            )
            if (created) return AbsolutePath.make(directory)
          }
          return yield* Effect.fail(new Error("no writable directory for shared sessions"))
        })

        // Both machines mint a Project ID on their own: an older identity rule or a renamed git remote leaves the
        // sender and the receiver with different values for the same repository, so the ID in a share is no more than a
        // hint. The directory name is the one identity both sides agree on; a name this machine does not have lands in
        // the inbox instead of failing the import.
        const locationFor = (data: SessionTransfer.Data) =>
          Effect.gen(function* () {
            const name = path.basename(data.info.location.directory.replaceAll("\\", "/"))
            const project = (yield* projects.list()).find(
              (item) => path.basename(item.canonical.replaceAll("\\", "/")) === name,
            )
            if (project !== undefined) {
              // A subpath is where inside the Project the Session ran; the Project root is the fallback when that
              // directory is gone, because a Session that opens somewhere still beats one that opens nowhere.
              const directory = data.info.subpath ? path.join(project.canonical, data.info.subpath) : project.canonical
              if (yield* present(directory)) return { directory: AbsolutePath.make(directory) }
              if (directory !== project.canonical && (yield* present(project.canonical)))
                return { directory: AbsolutePath.make(project.canonical) }
            }
            return { directory: yield* shareInbox() }
          })

        const importShare = Effect.fn("Fleet.importShare")(function* (payload: ReadonlyArray<unknown>) {
          const decoded = yield* Effect.forEach(
            payload,
            (item, index) =>
              Schema.decodeUnknownEffect(SessionTransfer.Data)(item).pipe(
                Effect.mapError((cause) => new Error(`invalid session ${index} in share`, { cause })),
              ),
            { concurrency: 1 },
          )
          const target = decoded.at(-1)
          if (target === undefined) return yield* Effect.fail(new Error("share carries no session"))
          // Ancestors only satisfy parentID: an earlier share may already have imported them, and the destination may
          // have moved on since, so an existing ancestor is left exactly as it is.
          for (const [index, data] of decoded.entries()) {
            const current = index === decoded.length - 1
            // An existing Session keeps its own location; only a first import needs the Project lookup.
            const existing = yield* sessions.get(data.info.id).pipe(Effect.option)
            const location = Option.isSome(existing) ? existing.value.location : yield* locationFor(data)
            yield* transfer.import({ data, location, mode: current ? "replace" : "reject" }).pipe(
              Effect.catchTag("SessionTransfer.ImportConflictError", () => Effect.void),
              Effect.catchTag("Session.BusyError", () =>
                Effect.fail(new Error(`the session is running on this machine: ${data.info.id}`)),
              ),
              Effect.catchTag("Session.NotFoundError", () =>
                Effect.fail(new Error(`the share is missing its parent: ${data.info.parentID}`)),
              ),
            )
          }
          // The imported transcript is fully replayed history; compacting once makes the first prompt affordable.
          yield* sessions
            .compact({ sessionID: target.info.id })
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("fleet compaction after import failed", { cause: String(cause) }),
              ),
            )
          return target.info.id
        })

        const receive = Effect.fn("Fleet.receive")(function* (incoming: Distribution.Incoming) {
          const detail = yield* distribution.getShare(identity.id, incoming.id)
          if (detail.sessions === undefined) return
          const result = yield* importShare(detail.sessions).pipe(Effect.result)
          if (Result.isFailure(result)) {
            yield* Effect.logWarning("fleet share import failed", {
              shareID: incoming.id,
              reason: result.failure.message,
            })
            yield* distribution
              .reportResult(identity.id, incoming.id, {
                status: "failed",
                error: result.failure.message,
              })
              .pipe(
                Effect.catch((error) => Effect.logWarning("failed to report share result", { error: error.message })),
              )
            return
          }
          yield* distribution
            .reportResult(identity.id, incoming.id, { status: "imported", sessionID: result.success })
            .pipe(Effect.catch((error) => Effect.logWarning("failed to report share result", { error: error.message })))
        })

        const setEnabled: Interface["setEnabled"] = Effect.fn("Fleet.setEnabled")(function* (value: boolean) {
          yield* Ref.set(enabled, value)
          yield* Queue.offer(changes, undefined)
        })

        const run = Effect.gen(function* () {
          let registered = false
          let lastFailure: string | undefined
          yield* Effect.forever(
            Effect.gen(function* () {
              if (!(yield* Ref.get(enabled))) {
                registered = false
                lastFailure = undefined
                yield* Ref.set(state, empty)
                yield* Queue.take(changes)
                return
              }
              if (!registered) {
                const outcome = yield* distribution.register(identity.id, registration).pipe(Effect.result)
                if (Result.isFailure(outcome)) {
                  const message = outcome.failure.message
                  if (message !== lastFailure)
                    yield* Effect.logWarning("fleet registration failed; retrying", { reason: message })
                  lastFailure = message
                  yield* Ref.set(state, empty)
                  yield* Effect.race(Effect.sleep(HEARTBEAT), Queue.take(changes))
                  return
                }
                registered = true
              }
              const beat = yield* distribution.heartbeat(identity.id).pipe(Effect.result)
              if (Result.isFailure(beat)) {
                const message = beat.failure.message
                if (message !== lastFailure)
                  yield* Effect.logWarning("fleet heartbeat failed; the distribution service is unreachable", { reason: message })
                lastFailure = message
                // A distribution service restart forgets machines; the next round registers again.
                registered = false
                yield* Ref.update(state, (current) => ({ ...current, reachable: false }))
                yield* Effect.race(Effect.sleep(HEARTBEAT), Queue.take(changes))
                return
              }
              lastFailure = undefined
              yield* Ref.set(state, {
                reachable: true,
                machines: beat.success.machines,
                incoming: beat.success.incoming,
                outgoing: beat.success.outgoing,
              })
              yield* Effect.forEach(beat.success.incoming, (item) => receive(item), {
                discard: true,
                concurrency: 1,
              }).pipe(
                Effect.catchCause((cause) => Effect.logWarning("fleet receive round failed", { cause: String(cause) })),
              )
              yield* Effect.race(Effect.sleep(HEARTBEAT), Queue.take(changes))
            }),
          )
        })

        const share: Interface["share"] = Effect.fn("Fleet.share")(function* (input) {
          if (!(yield* Ref.get(enabled)))
            return yield* Effect.fail(new Error("session sharing is disabled on this server"))
          const chain: Session.ID[] = []
          let current: Session.ID | undefined = input.sessionID
          while (current !== undefined && chain.length < MAX_ANCESTORS) {
            const info: Session.Info = yield* sessions.get(current)
            chain.unshift(current)
            current = info.parentID
          }
          if (current !== undefined) return yield* Effect.fail(new Error("the session ancestry is too deep to share"))
          const data = yield* Effect.forEach(chain, (sessionID) => transfer.export({ sessionID }), { concurrency: 1 })
          const encoded = yield* Effect.forEach(data, (item) =>
            Effect.try({
              try: () => Schema.encodeSync(SessionTransfer.Data)(item),
              catch: (cause) => new Error(`failed to encode session ${item.info.id}`, { cause }),
            }),
          )
          const title = data.at(-1)?.info.title?.trim() || input.sessionID
          const created = yield* distribution.createShare(identity.id, {
            id: randomUUID(),
            target: input.target,
            sessionID: input.sessionID,
            title,
            sessions: encoded,
          })
          yield* Ref.update(state, (snapshot) => {
            const target = snapshot.machines.find((machine) => machine.id === input.target)
            if (!target) return snapshot
            const outgoing: Distribution.Outgoing = {
              id: created.id,
              target: { id: target.id, name: target.name },
              sessionID: input.sessionID,
              title,
              status: "pending",
            }
            return { ...snapshot, outgoing: [outgoing, ...snapshot.outgoing] }
          })
          return { id: created.id }
        })

        const status: Interface["status"] = Effect.gen(function* () {
          const snapshot = yield* Ref.get(state)
          const now = yield* Clock.currentTimeMillis
          return {
            machine: {
              id: identity.id,
              name: identity.name,
              platform: process.platform,
              version: app.version,
            },
            reachable: snapshot.reachable,
            machines: snapshot.machines.map((machine) => ({
              id: machine.id,
              name: machine.name,
              version: machine.version ?? "",
              platform: machine.platform ?? "",
              lastSeen: machine.lastSeen,
              online: now - Date.parse(machine.lastSeen) < OFFLINE_AFTER,
            })),
            incoming: snapshot.incoming,
            outgoing: snapshot.outgoing,
          }
        })

        return Service.of({ status, share, setEnabled, run })
      }),
    ),
  })

export const node = configured()

async function loadIdentity(data: string): Promise<Identity> {
  const file = path.join(data, "fleet.json")
  const stored = await Bun.file(file)
    .json()
    .then(
      (value: unknown) =>
        typeof value === "object" && value !== null && typeof (value as { id?: unknown }).id === "string"
          ? ((value as { id: string }).id ?? undefined)
          : undefined,
      () => undefined,
    )
  const name = os
    .hostname()
    .replace(/\.local$/i, "")
    .trim()
  const identity = { id: stored ?? randomUUID(), name: name || fallbackName }
  if (stored === undefined) {
    await mkdir(data, { recursive: true })
    await Bun.write(file, JSON.stringify({ id: identity.id }))
  }
  return identity
}
