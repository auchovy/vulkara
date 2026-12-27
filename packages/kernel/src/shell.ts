export * as Shell from "./shell.js"

import path from "path"
import type { WriteStream } from "node:fs"
import { Cause, Context, Deferred, Duration, Effect, Exit, Fiber, Layer, Schema, Schedule, Stream } from "effect"
import { ChildProcess } from "effect/process"
import { produce } from "immer"
import { Shell } from "@vulkara/schema/shell"
import { AppProcess } from "@vulkara/util/process"
import { CrossSpawnSpawner } from "@vulkara/util/cross-spawn-spawner"
import { makeGlobalNode, makeLocationNode } from "@vulkara/util/effect/app-node"
import { FSUtil } from "@vulkara/util/fs-util"
import { Bus } from "./bus.js"
import { Environment } from "./environment/index.js"
import { FileRetention } from "./file-retention.js"
import { Location } from "./location.js"
import { Global } from "@vulkara/util/global"
import { ShellSelect } from "./shell/select.js"
import type { ShellCreateBefore } from "@vulkara/vkx/effect/shell"
import { PluginHooks } from "./plugin/hooks.js"
import { SessionEnvironment } from "./session/environment.js"
import { SessionSchema } from "./session/schema.js"
import { Config } from "./config.js"
import { ToolOutput } from "./tool-output.js"
import { ShellResult } from "./shell/result.js"

export class NotFoundError extends Schema.TaggedError<NotFoundError>()("Shell.NotFoundError", {
  id: Shell.ID,
}) {}

// Keep recent exited processes observable in memory, including their file-backed output.
// The process-local cap complements the time-based sweep, which also cleans files left by restarts.
const EXITED_LIMIT = 25
export const RETENTION = Duration.days(7)
export const DIRECTORY = "shell"

type Info = Shell.Info
type CreateInput = Shell.CreateInput & {
  shell?: string
}

type Active = {
  // Immutable snapshot; lifecycle updates replace it via immer `produce`.
  info: Info
  file: string
  size: number
  newlines: number
  // Resolves with the terminal Info once the command exits, times out, or is killed. A wait
  // started after termination resolves immediately from the already-completed deferred.
  done: Deferred.Deferred<Info, NotFoundError>
  timeoutFiber?: Fiber.Fiber<void>
  timeout?: (duration: number) => Effect.Effect<void>
  // 由管理 fiber 填充：终止正在运行的进程并等待其关闭。
  kill?: () => Effect.Effect<void>
  // 进程退出且输出文件描述符关闭后完成；移除要等到它完成后再删文件、发布终态。
  settled?: Deferred.Deferred<void>
  // 移除开始时置位，退出处理据此跳过正常终态发布。
  removed?: boolean
  // 正在进行的移除收尾，重复调用等待同一结果。
  removing?: Deferred.Deferred<void>
}

type Ended = {
  status: "exited" | "timeout" | "killed"
  exit?: number
  signal?: string
  completed: number
}

/**
 * Location-owned non-interactive shell command process service.
 *
 * Each `create` spawns one shell command, captures combined stdout/stderr to a
 * file, and returns an ID. Clients poll `get` for status and `output` for
 * file-backed output by cursor. No session, message, or permission state lives
 * here; callers (e.g. `ShellTool`) own that association and store the shell ID.
 */
export interface Interface {
  readonly create: <E = never, R = never>(
    input: CreateInput,
    before?: (input: ShellCreateBefore) => Effect.Effect<void, E, R>,
  ) => Effect.Effect<Shell.Info, E | AppProcess.AppProcessError, R>
  // Currently running commands only; exited shells are retained for get/output but excluded here.
  readonly list: () => Effect.Effect<Shell.Info[]>
  readonly get: (id: Shell.ID) => Effect.Effect<Shell.Info, NotFoundError>
  // Resolves once the command reaches a terminal status, returning its final Info. Fails with
  // NotFoundError if the command is unknown or is removed before it terminates.
  readonly wait: (id: Shell.ID) => Effect.Effect<Shell.Info, NotFoundError>
  // A known shell's terminal state and bounded tail. Missing capture remains distinct from its exit status.
  readonly result: (started: Shell.Info) => Effect.Effect<ShellResult.Result>
  // Replaces the running command's timeout from now; zero clears it. Ignored once the command has
  // ended or timed out, even while its process is still being killed or its output captured.
  readonly timeout: (id: Shell.ID, duration: number) => Effect.Effect<Shell.Info, NotFoundError>
  readonly output: (id: Shell.ID, input?: Shell.OutputInput) => Effect.Effect<Shell.Output, NotFoundError>
  readonly remove: (id: Shell.ID) => Effect.Effect<void, NotFoundError>
}

export class Service extends Context.Service<Service, Interface>()("@vulkara/Shell") {}

export const cleanup = Effect.fn("Shell.cleanup")(function* () {
  const fs = yield* FSUtil.Service
  const global = yield* Global.Service
  const directory = path.join(global.data, DIRECTORY)
  const projects = yield* fs.readDirectoryEntries(directory).pipe(
    Effect.map((entries) => entries.filter((entry) => entry.type === "Directory")),
    Effect.orElseSucceed(() => []),
  )
  const files = yield* Effect.forEach(
    projects,
    (project) =>
      fs.readDirectoryEntries(path.join(directory, project.name)).pipe(
        Effect.map((entries) =>
          entries.flatMap((entry) =>
            entry.type === "File" && /^sh_[0-9a-f]{12}.*\.out$/.test(entry.name)
              ? [path.join(directory, project.name, entry.name)]
              : [],
          ),
        ),
        Effect.orElseSucceed(() => []),
      ),
    { concurrency: 8 },
  )
  yield* FileRetention.cleanup(fs, files.flat(), RETENTION)
})

const cleanupLayer = Layer.effectDiscard(
  cleanup().pipe(Effect.repeat(Schedule.spaced(Duration.hours(1))), Effect.forkScoped),
)

const cleanupNode = makeGlobalNode({
  name: "shell-output-cleanup",
  layer: cleanupLayer,
  deps: [FSUtil.node, Global.node],
})

const layer = () =>
  Layer.effect(
    Service,
    Effect.gen(function* () {
      const bus = yield* Bus.Service
      const location = yield* Location.Service
      const global = yield* Global.Service
      const shell = yield* ShellSelect.Service
      const environment = yield* Environment.Service
      const hooks = yield* PluginHooks.Service
      const environments = yield* SessionEnvironment.Service
      const config = yield* Config.Service
      const context = yield* Effect.context()
      const runFork = Effect.runForkWith(context)
      const commands = new Map<Shell.ID, Active>()
      const exitOrder: Shell.ID[] = []

      const outputDir = path.join(global.data, DIRECTORY, location.project.id)
      const { mkdir, unlink } = yield* Effect.promise(() => import("fs/promises"))
      const { createWriteStream, createReadStream } = yield* Effect.promise(() => import("fs"))
      yield* Effect.promise(() => mkdir(outputDir, { recursive: true }))

      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          for (const command of commands.values()) {
            if (command.timeoutFiber) yield* Fiber.interrupt(command.timeoutFiber)
            command.timeoutFiber = undefined
            command.timeout = undefined
            command.removed = true
            // 只终止仍在运行且未收尾的命令；已退出并保留在 exitOrder 的历史命令不应再向已退出的 PID 发信号。
            if (
              command.info.status === "running" &&
              command.kill &&
              command.settled &&
              !Deferred.isDoneUnsafe(command.settled)
            ) {
              yield* command.kill()
            }
            if (command.settled) yield* Deferred.await(command.settled)
            // Teardown interrupts pending commands; it is not a terminal command failure.
            yield* Deferred.interrupt(command.done)
          }
          commands.clear()
          exitOrder.length = 0
        }),
      )

      const require = Effect.fnUntraced(function* (id: Shell.ID) {
        const command = commands.get(id)
        if (!command) return yield* new NotFoundError({ id })
        return command
      })

      const removeCommand = Effect.fnUntraced(function* (id: Shell.ID) {
        const command = commands.get(id)
        const index = exitOrder.indexOf(id)
        if (index !== -1) exitOrder.splice(index, 1)
        if (!command) return
        if (command.removing) return yield* Deferred.await(command.removing)

        const kill = command.kill
        const settled = command.settled
        if (command.info.status !== "running" || !settled || !kill) {
          // 已结束命令的输出流已经关闭，可以直接删除文件并发布删除事件。移除开始后不可中断，
          // 避免调用方 fiber 被取消后留下未清理的文件或只发布了一半状态。
          return yield* Effect.uninterruptible(
            Effect.gen(function* () {
              if (commands.get(id) === command) commands.delete(id)
              if (command.timeoutFiber) yield* Fiber.interrupt(command.timeoutFiber)
              command.timeoutFiber = undefined
              command.timeout = undefined
              yield* Effect.promise(() => unlink(command.file).catch(() => {}))
              yield* bus.publish(Shell.Event.Deleted, { id })
            }),
          )
        }

        // 运行中的命令：先标记移除并终止进程，等待进程退出和输出流关闭后再删文件、发布终态；
        // 这样 Windows 上不会在句柄仍打开时删除失败，监听者也不会在输出写完前收到终态。
        const removing = Deferred.makeUnsafe<void>()
        // 移除一旦开始就必须完成：若在 kill 或等待 settled 时被取消，removing 永远无法完成，
        // 后续 remove 会一直等待，文件也不会删除。kill 自带 forceKillAfter 上界，不会无限挂起。
        yield* Effect.uninterruptible(
          Effect.gen(function* () {
            command.removing = removing
            command.removed = true
            command.timeout = undefined
            if (command.timeoutFiber) yield* Fiber.interrupt(command.timeoutFiber)
            command.timeoutFiber = undefined
            yield* kill()
            yield* Deferred.await(settled)

            if (commands.get(id) === command) commands.delete(id)
            // Unblock any wait still pending when the command is removed before it terminated.
            if (!Deferred.isDoneUnsafe(command.done)) yield* Deferred.fail(command.done, new NotFoundError({ id }))
            yield* Effect.promise(() => unlink(command.file).catch(() => {}))
            // Every shell reports exactly one exit; removing a running one ends it as killed.
            yield* bus.publish(Shell.Event.Exited, { id, status: "killed" })
            yield* bus.publish(Shell.Event.Deleted, { id })
          }).pipe(Effect.ensuring(Deferred.succeed(removing, undefined))),
        )
      })

      const remove = Effect.fn("Shell.remove")(function* (id: Shell.ID) {
        yield* require(id)
        yield* removeCommand(id)
      })

      const list = Effect.fn("Shell.list")(function* () {
        return Array.from(commands.values())
          .filter((command) => command.info.status === "running")
          .map((command) => command.info)
      })

      const get = Effect.fn("Shell.get")(function* (id: Shell.ID) {
        return (yield* require(id)).info
      })

      const wait = Effect.fn("Shell.wait")(function* (id: Shell.ID) {
        return yield* Deferred.await((yield* require(id)).done)
      })

      const timeout = Effect.fn("Shell.timeout")(function* (id: Shell.ID, duration: number) {
        const command = yield* require(id)
        if (command.info.status !== "running" || !command.timeout) return command.info
        yield* command.timeout(duration)
        return command.info
      })

      const output = Effect.fnUntraced(function* (id: Shell.ID, input?: Shell.OutputInput) {
        const command = yield* require(id)
        const cursor = input?.cursor ?? 0
        const limit = input?.limit ?? 65536
        if (cursor >= command.size) return { output: "", cursor: command.size, size: command.size, truncated: false }
        const start = Math.max(0, cursor)
        const length = Math.min(limit, command.size - start)
        const buffer = Buffer.alloc(length)
        const bytesRead = yield* Effect.promise(
          () =>
            new Promise<number>((resolve) => {
              const stream = createReadStream(command.file, { start, end: start + length - 1 })
              let offset = 0
              stream.on("data", (chunk: string | Buffer) => {
                const bytes = Buffer.from(chunk)
                bytes.copy(buffer, offset)
                offset += bytes.length
              })
              stream.on("end", () => resolve(offset))
              stream.on("error", () => resolve(0))
            }),
        )
        return {
          output: buffer.subarray(0, bytesRead).toString("utf8"),
          cursor: start + bytesRead,
          size: command.size,
          truncated: false,
        }
      })

      const result = Effect.fn("Shell.result")(function* (started: Shell.Info) {
        const info = yield* wait(started.id).pipe(
          Effect.catchTag("Shell.NotFoundError", () =>
            Effect.succeed({ ...started, status: "killed" as const, time: { ...started.time, completed: Date.now() } }),
          ),
        )
        const capture = yield* Effect.gen(function* () {
          const limits = Config.latest(yield* config.entries(), "tool_output")
          const maxLines = limits?.max_lines ?? ToolOutput.MAX_LINES
          const maxBytes = limits?.max_bytes ?? ToolOutput.MAX_BYTES
          const latest = yield* output(info.id, { cursor: Number.MAX_SAFE_INTEGER })
          const page = yield* output(info.id, { cursor: Math.max(0, latest.size - maxBytes), limit: maxBytes })
          const lines = page.output.split("\n")
          if (page.output.endsWith("\n")) lines.pop()
          const truncated = latest.size > maxBytes || lines.length > maxLines
          const text = lines.length > maxLines ? lines.slice(-maxLines).join("\n") : page.output
          const total = (yield* require(info.id)).newlines + (page.output.endsWith("\n") ? 0 : 1)
          const shown = Math.min(lines.length, maxLines)
          const notice = truncated
            ? `\n\n[showing lines ${total - shown + 1}-${total} of ${total}; full output saved to ${info.file}]`
            : ""
          return { output: `${text || "(no output)"}${notice}`, truncated }
        }).pipe(Effect.catchTag("Shell.NotFoundError", () => Effect.succeed(undefined)))
        return { info, capture }
      })

      const create = Effect.fn("Shell.create")(function* <E = never, R = never>(
        input: CreateInput,
        before?: (input: ShellCreateBefore) => Effect.Effect<void, E, R>,
      ) {
        const sessionID = input.metadata?.sessionID
        const baseEnv =
          location.workspaceID !== undefined
            ? undefined
            : ((Schema.is(SessionSchema.ID)(sessionID) ? yield* environments.get(sessionID) : undefined) ?? process.env)
        const invocation: ShellCreateBefore = {
          command: input.command,
          cwd: input.cwd ?? location.directory,
          timeout: input.timeout ?? 0,
          shell: input.shell ?? (yield* shell.resolve({ priority: "config" })),
          env: {
            ...baseEnv,
            TERM: "xterm-256color",
            VULKARA_TERMINAL: "1",
          },
        }
        yield* hooks.trigger("shell", "create.before", invocation)
        if (before) yield* before(invocation)

        const id = Shell.ID.ascending()
        const args = ShellSelect.args(invocation.shell, invocation.command)
        const file = path.join(outputDir, `${id}.out`)

        const info: Info = {
          id,
          status: "running",
          command: invocation.command,
          cwd: invocation.cwd,
          shell: invocation.shell,
          file,
          metadata: input.metadata ?? {},
          time: { started: Date.now() },
        }

        // Spawn through the Environment and stream combined output to the file. The handle is scope-bound, so
        // 管理 fiber 保持作用域到进程退出且输出流关闭（末尾等待 `settled`）。`create` 在 `ready` 拿到命令后返回。
        const ready = Deferred.makeUnsafe<Active, AppProcess.AppProcessError>()
        runFork(
          Effect.scoped(
            Effect.gen(function* () {
              // 先打开输出文件再启动进程：文件打开失败时不会留下无人回收的子进程。
              const writer = createOutputWriter(createWriteStream(file))
              let spawned = false
              // 打开失败、启动失败或作用域被中断时都销毁写流、等待文件句柄关闭并删除从未写入过的空文件；
              // 启动成功后输出文件归命令所有，保留给 get/output 读取。
              yield* Effect.addFinalizer(() =>
                Effect.promise(async () => {
                  await writer.abort()
                  if (!spawned) await unlink(file).catch(() => {})
                }),
              )
              const openError = yield* Effect.promise(() => writer.open())
              if (openError) {
                return yield* new AppProcess.AppProcessError({ command: invocation.command, cause: openError })
              }
              const handle = yield* environment.spawner
                .spawn(
                  ChildProcess.make(invocation.shell, args, {
                    cwd: invocation.cwd,
                    env: invocation.env,
                    stdin: "ignore",
                    detached: process.platform !== "win32",
                    forceKillAfter: Duration.seconds(3),
                  }),
                )
                .pipe(
                  Effect.mapError((cause) => new AppProcess.AppProcessError({ command: invocation.command, cause })),
                )
              spawned = true

              const killHandle = handle
                .kill({ forceKillAfter: Duration.seconds(3) })
                .pipe(Effect.catch(() => Effect.void))
              const ended = Deferred.makeUnsafe<Ended>()
              const settled = Deferred.makeUnsafe<void>()
              const output = Deferred.makeUnsafe<void>()
              const command: Active = {
                info: produce(info, (draft) => {
                  draft.pid = handle.pid
                }),
                file,
                size: 0,
                newlines: 0,
                done: Deferred.makeUnsafe<Info, NotFoundError>(),
                settled,
                kill: () => killHandle,
              }
              commands.set(id, command)

              const end = (outcome: Omit<Ended, "completed">) =>
                Effect.suspend(() => Deferred.succeed(ended, { ...outcome, completed: Date.now() }))

              // 写入必须等待背压并在结束或失败时等到文件描述符关闭；否则移除/淘汰时可能删不掉仍在写的文件，
              // 写流错误也会变成未捕获事件或让命令永远停在 running。
              runFork(
                Effect.gen(function* () {
                  const capture = Effect.gen(function* () {
                    yield* handle.all.pipe(
                      Stream.runForEach((chunk: Uint8Array) =>
                        Effect.gen(function* () {
                          const writeError = yield* Effect.promise(() => writer.write(chunk))
                          if (writeError) return yield* Effect.fail(writeError)
                          command.size += chunk.length
                          // Count while streaming so truncation notices never rescan the output file.
                          for (let index = chunk.indexOf(10); index !== -1; index = chunk.indexOf(10, index + 1))
                            command.newlines++
                        }),
                      ),
                    )
                    const endError = yield* Effect.promise(() => writer.end())
                    if (endError) return yield* Effect.fail(endError)
                  })
                  const exit = yield* Effect.exit(capture)
                  if (Exit.isSuccess(exit)) return yield* Deferred.succeed(output, undefined)
                  yield* Effect.promise(() => writer.abort())
                  if (Cause.hasInterruptsOnly(exit.cause)) return yield* Deferred.succeed(output, undefined)
                  const cause = Cause.squash(exit.cause)
                  const error = cause instanceof Error ? cause : new Error(String(cause))
                  yield* Effect.logWarning("shell output capture failed", { id, error: error.message })
                  yield* end({ status: "killed" })
                  yield* killHandle
                  yield* Deferred.succeed(output, undefined)
                }),
              )

              // The process exit and the timeout race to record how the command ended; the first wins.
              command.timeout = (duration) =>
                Effect.gen(function* () {
                  if (Deferred.isDoneUnsafe(ended) || command.removed) return
                  if (command.timeoutFiber) yield* Fiber.interrupt(command.timeoutFiber)
                  command.timeoutFiber = undefined
                  if (duration === 0) return
                  command.timeoutFiber = runFork(
                    Effect.sleep(Duration.millis(duration)).pipe(
                      // A recorded timeout must always kill. The kill runs detached, so interrupting this
                      // timer (retime, remove, teardown) neither cancels it nor waits for the process to die.
                      Effect.andThen(
                        Effect.gen(function* () {
                          if (command.removed) return
                          if (!(yield* end({ status: "timeout" }))) return
                          runFork(killHandle)
                        }).pipe(Effect.uninterruptible),
                      ),
                    ),
                  )
                })

              yield* command.timeout(invocation.timeout)

              // 进程退出即使发生在超时终止之后也总能走到这里；发布终态、保留淘汰都在同一 fiber 中，
              // 持有 exitCode 的 fiber 加入后即可等待整个退出流程结束。
              runFork(
                Effect.gen(function* () {
                  yield* handle.exitCode.pipe(
                    Effect.flatMap((code) => end({ status: "exited", exit: code })),
                    Effect.catch((error) =>
                      end({
                        status: "exited",
                        signal:
                          error.cause instanceof CrossSpawnSpawner.KilledBySignal ? error.cause.signal : undefined,
                      }),
                    ),
                  )
                  const outcome = yield* Deferred.await(ended)
                  // 等到输出捕获结束（文件描述符已关闭）后再发布终态，读者不会读到半截输出。
                  yield* Deferred.await(output)
                  yield* Deferred.succeed(settled, undefined)
                  // 被移除的命令已经由移除流程失败等待者并发布过退出与删除事件。
                  if (command.removed || commands.get(id) !== command) return
                  command.info = produce(command.info, (draft) => {
                    draft.status = outcome.status
                    if (outcome.exit !== undefined) draft.exit = outcome.exit
                    if (outcome.signal !== undefined) draft.signal = outcome.signal
                    draft.time.completed = outcome.completed
                  })
                  // Resolve waiters before retention eviction, so an evicted command still reports its
                  // terminal Info rather than the removal NotFoundError.
                  yield* Deferred.succeed(command.done, command.info)
                  yield* bus.publish(Shell.Event.Exited, {
                    id,
                    ...(outcome.exit !== undefined ? { exit: outcome.exit } : {}),
                    status: outcome.status,
                  })
                  exitOrder.push(id)
                  while (exitOrder.length > EXITED_LIMIT) {
                    const oldest = exitOrder[0]
                    if (!oldest) break
                    yield* removeCommand(oldest)
                  }
                  // Keep exited history data-only.
                  const timeoutFiber = command.timeoutFiber
                  command.timeout = undefined
                  command.timeoutFiber = undefined
                  if (timeoutFiber) yield* Fiber.interrupt(timeoutFiber)
                }),
              )

              yield* bus.publish(Shell.Event.Created, { info })
              yield* Deferred.succeed(ready, command)
              // 等待进程退出且输出流关闭后再释放句柄作用域；提前释放会在观察到退出前终止进程。
              yield* Deferred.await(settled)
            }),
          ).pipe(Effect.catchTag("AppProcessError", (error) => Deferred.fail(ready, error))),
        )

        const command = yield* Deferred.await(ready)
        return command.info
      })

      return Service.of({ create, list, get, wait, result, timeout, output, remove })
    }),
  )

export const node = makeLocationNode({
  service: Service,
  layer: layer(),
  deps: [
    Bus.node,
    Location.node,
    Global.node,
    ShellSelect.node,
    Environment.node,
    PluginHooks.node,
    SessionEnvironment.node,
    Config.node,
    cleanupNode,
  ],
})

/**
 * 管理命令输出写流：记录异步错误、在写满时等待 drain，并在结束/中止时等到文件句柄真正关闭。
 * 所有方法都返回错误而不是挂在未处理的 error 事件上，也不会在流失败后永远等待 end 回调。
 */
function createOutputWriter(stream: WriteStream) {
  let failure: Error | undefined
  let closed = false
  const pending = new Set<{ settle: (error?: Error) => void }>()
  const closeWaiters = new Set<() => void>()

  const notify = (drain: boolean) => {
    for (const waiter of [...pending]) {
      if (failure) waiter.settle(failure)
      else if (closed) waiter.settle(new Error("Output file closed while writing"))
      else if (drain) waiter.settle()
    }
  }
  const waitClosed = () =>
    new Promise<void>((resolve) => {
      if (closed) return resolve()
      closeWaiters.add(resolve)
    })

  stream.on("drain", () => notify(true))
  stream.on("error", (error) => {
    failure ??= error
    notify(false)
  })
  stream.on("close", () => {
    closed = true
    notify(false)
    for (const resolve of [...closeWaiters]) resolve()
    closeWaiters.clear()
  })

  return {
    open: () =>
      new Promise<Error | undefined>((resolve) => {
        if (failure) return resolve(failure)
        if (closed) return resolve(new Error("Output file closed before it opened"))
        const finish = (error?: Error) => {
          stream.off("open", onOpen)
          stream.off("error", onError)
          stream.off("close", onClose)
          resolve(error)
        }
        const onOpen = () => finish()
        const onError = (error: Error) => finish(failure ?? error)
        const onClose = () => finish(new Error("Output file closed before it opened"))
        stream.once("open", onOpen)
        stream.once("error", onError)
        stream.once("close", onClose)
      }),
    write: (chunk: Uint8Array) =>
      new Promise<Error | undefined>((resolve) => {
        if (failure) return resolve(failure)
        if (closed) return resolve(new Error("Output file closed while writing"))
        let done = false
        const waiter = {
          settle: (error?: Error) => {
            if (done) return
            done = true
            pending.delete(waiter)
            stream.off("drain", onDrain)
            resolve(error)
          },
        }
        const onDrain = () => waiter.settle()
        pending.add(waiter)
        try {
          if (stream.write(chunk)) waiter.settle()
          else stream.once("drain", onDrain)
        } catch (error) {
          failure ??= error instanceof Error ? error : new Error(String(error))
          waiter.settle(failure)
        }
      }),
    end: () =>
      new Promise<Error | undefined>((resolve) => {
        if (closed) return resolve(failure)
        void waitClosed().then(() => resolve(failure))
        if (failure) {
          stream.destroy()
          return
        }
        try {
          stream.end()
        } catch (error) {
          failure ??= error instanceof Error ? error : new Error(String(error))
          stream.destroy()
        }
      }),
    abort: () => {
      if (!closed) stream.destroy()
      return waitClosed()
    },
  }
}
