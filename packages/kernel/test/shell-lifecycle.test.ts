import { expect } from "bun:test"
import { Cause, Deferred, Effect, Exit, Fiber, Layer, PlatformError, Sink, Stream } from "effect"
import { ChildProcessSpawner } from "effect/process"
import { ExitCode, makeHandle, ProcessId } from "effect/process/ChildProcessSpawner"
import fs from "node:fs/promises"
import path from "node:path"
import { AppProcess } from "@vulkara/util/process"
import { AppNodeBuilder } from "@vulkara/kernel/effect/app-node-builder"
import { Bus } from "@vulkara/kernel/bus"
import { Config } from "@vulkara/kernel/config"
import { Environment } from "@vulkara/kernel/environment/index"
import { Location } from "@vulkara/kernel/location"
import { Shell } from "@vulkara/kernel/shell"
import { Event } from "@vulkara/schema/shell"
import { LayerNode } from "@vulkara/util/effect/layer-node"
import { Global } from "@vulkara/util/global"
import { hostEnvironmentLayer } from "./fixture/environment"
import { tempGlobalLayer } from "./fixture/global"
import { tempLocationLayer } from "./fixture/location"
import { it } from "./lib/effect"

const exists = (file: string) =>
  Effect.promise(() =>
    fs.access(file).then(
      () => true,
      () => false,
    ),
  )

const makeEnvironment = (spawner: Environment.Interface["spawner"]) =>
  Layer.effect(
    Environment.Service,
    Effect.gen(function* () {
      const host = yield* Environment.Service
      return Environment.Service.of({ ...host, spawner })
    }),
  ).pipe(Layer.provide(hostEnvironmentLayer))

const shellLayer = (environment: Layer.Layer<Environment.Service>) =>
  AppNodeBuilder.build(LayerNode.group([Shell.node, Bus.node]), [
    Location.node.replace(tempLocationLayer),
    Global.node.replace(tempGlobalLayer),
    Config.node.replace(Config.testLayer()),
    Environment.node.replace(environment),
  ])

it.live("removal waits for process termination and output close before deleting the file", () =>
  Effect.gen(function* () {
    const exited = yield* Deferred.make<ExitCode>()
    const outputGate = yield* Deferred.make<void>()
    const state = { killed: 0 }
    const environment = makeEnvironment(
      ChildProcessSpawner.make(() =>
        Effect.succeed(
          makeHandle({
            pid: ProcessId(1),
            exitCode: Deferred.await(exited),
            isRunning: Deferred.isDone(exited).pipe(Effect.map((done) => !done)),
            kill: () =>
              Effect.gen(function* () {
                state.killed++
                yield* Deferred.succeed(exited, ExitCode(0))
              }),
            stdin: Sink.drain,
            stdout: Stream.empty,
            stderr: Stream.empty,
            all: Stream.concat(
              Stream.succeed(Buffer.from("hello\n")),
              Stream.unwrap(Deferred.await(outputGate).pipe(Effect.as(Stream.empty))),
            ),
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
            unref: Effect.succeed(Effect.void),
          }),
        ),
      ),
    )

    yield* Effect.gen(function* () {
      const bus = yield* Bus.Service
      const events: string[] = []
      yield* bus.subscribe(Event.Exited).pipe(
        Stream.runForEach((event) => Effect.sync(() => events.push(`exited:${event.data.status}`))),
        Effect.forkScoped({ startImmediately: true }),
      )
      yield* bus.subscribe(Event.Deleted).pipe(
        Stream.runForEach(() => Effect.sync(() => events.push("deleted"))),
        Effect.forkScoped({ startImmediately: true }),
      )
      yield* Effect.yieldNow

      const shell = yield* Shell.Service
      const info = yield* shell.create({ shell: "sh", command: "hello", timeout: 0 })
      expect(yield* exists(info.file)).toBe(true)

      const pendingWait = yield* shell.wait(info.id).pipe(Effect.exit, Effect.forkScoped)
      const removal = yield* shell.remove(info.id).pipe(Effect.forkScoped)
      const duplicate = yield* shell.remove(info.id).pipe(Effect.forkScoped)
      yield* Effect.yieldNow
      yield* Effect.yieldNow

      // 进程已收到终止信号，但输出流尚未关闭，不能先删文件或发布终态。
      expect(state.killed).toBe(1)
      expect(removal.pollUnsafe()).toBeUndefined()
      expect(duplicate.pollUnsafe()).toBeUndefined()
      expect(pendingWait.pollUnsafe()).toBeUndefined()
      expect(yield* exists(info.file)).toBe(true)
      expect(events).toEqual([])

      yield* Deferred.succeed(outputGate, undefined)
      yield* Fiber.join(removal)
      yield* Fiber.join(duplicate)
      expect(yield* exists(info.file)).toBe(false)
      expect(events).toEqual(["exited:killed", "deleted"])
      expect(yield* shell.list()).toEqual([])
      expect(yield* shell.remove(info.id).pipe(Effect.flip)).toBeInstanceOf(Shell.NotFoundError)

      const waitExit = yield* Fiber.join(pendingWait)
      expect(Exit.isFailure(waitExit)).toBe(true)
      if (Exit.isFailure(waitExit)) expect(Cause.squash(waitExit.cause)).toBeInstanceOf(Shell.NotFoundError)
      expect(yield* shell.result(info)).toMatchObject({ info: { status: "killed" }, capture: undefined })
    }).pipe(Effect.provide(shellLayer(environment)))
  }),
)

it.live("captures large output through writer backpressure before reporting exit", () =>
  Effect.gen(function* () {
    const chunkSize = 32 * 1024
    const chunks = Array.from({ length: 64 }, () => Buffer.alloc(chunkSize, 120))
    const total = chunkSize * chunks.length
    const environment = makeEnvironment(
      ChildProcessSpawner.make(() =>
        Effect.succeed(
          makeHandle({
            pid: ProcessId(1),
            exitCode: Effect.succeed(ExitCode(0)),
            isRunning: Effect.succeed(false),
            kill: () => Effect.void,
            stdin: Sink.drain,
            stdout: Stream.empty,
            stderr: Stream.empty,
            all: Stream.fromIterable(chunks),
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
            unref: Effect.succeed(Effect.void),
          }),
        ),
      ),
    )

    yield* Effect.gen(function* () {
      const shell = yield* Shell.Service
      const info = yield* shell.create({ shell: "sh", command: "large", timeout: 0 })
      const done = yield* shell.wait(info.id)
      expect(done).toMatchObject({ status: "exited", exit: 0 })
      const page = yield* shell.output(info.id, { cursor: 0, limit: total })
      expect(page.size).toBe(total)
      expect(page.output).toHaveLength(total)
      expect(page.output.replaceAll("x", "")).toBe("")
    }).pipe(Effect.provide(shellLayer(environment)))
  }),
)

it.live("cancelling a removal still finishes cleanup and unblocks duplicate removal", () =>
  Effect.gen(function* () {
    const exited = yield* Deferred.make<ExitCode>()
    const killStarted = yield* Deferred.make<void>()
    const killGate = yield* Deferred.make<void>()
    const state = { killed: 0 }
    const environment = makeEnvironment(
      ChildProcessSpawner.make(() =>
        Effect.succeed(
          makeHandle({
            pid: ProcessId(1),
            exitCode: Deferred.await(exited),
            isRunning: Deferred.isDone(exited).pipe(Effect.map((done) => !done)),
            kill: () =>
              Effect.gen(function* () {
                state.killed++
                yield* Deferred.succeed(killStarted, undefined)
                yield* Deferred.await(killGate)
                yield* Deferred.succeed(exited, ExitCode(0))
              }),
            stdin: Sink.drain,
            stdout: Stream.empty,
            stderr: Stream.empty,
            all: Stream.fromIterable([Buffer.from("hello\n")]),
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
            unref: Effect.succeed(Effect.void),
          }),
        ),
      ),
    )

    yield* Effect.gen(function* () {
      const shell = yield* Shell.Service
      const info = yield* shell.create({ shell: "sh", command: "hello", timeout: 0 })
      const removal = yield* shell.remove(info.id).pipe(Effect.forkScoped({ startImmediately: true }))
      yield* Deferred.await(killStarted)
      const duplicate = yield* shell.remove(info.id).pipe(Effect.forkScoped({ startImmediately: true }))
      yield* Effect.yieldNow
      expect(removal.pollUnsafe()).toBeUndefined()
      expect(duplicate.pollUnsafe()).toBeUndefined()

      const cancelling = yield* Fiber.interrupt(removal).pipe(Effect.forkScoped({ startImmediately: true }))
      yield* Effect.yieldNow
      // 移除已进入不可中断区：取消要等终止和清理完成，不能把 removing 留在未完成状态。
      expect(cancelling.pollUnsafe()).toBeUndefined()
      expect(duplicate.pollUnsafe()).toBeUndefined()

      yield* Deferred.succeed(killGate, undefined)
      yield* Fiber.join(cancelling)
      yield* Fiber.join(duplicate)
      expect(Exit.isFailure(yield* Fiber.await(removal))).toBe(true)
      expect(yield* exists(info.file)).toBe(false)
      expect(yield* shell.list()).toEqual([])
      expect(yield* shell.remove(info.id).pipe(Effect.flip)).toBeInstanceOf(Shell.NotFoundError)
      expect(state.killed).toBe(1)
    }).pipe(Effect.provide(shellLayer(environment)))
  }),
)

it.live("service teardown does not signal commands that already exited", () =>
  Effect.gen(function* () {
    const state = { killed: 0 }
    const environment = makeEnvironment(
      ChildProcessSpawner.make(() =>
        Effect.succeed(
          makeHandle({
            pid: ProcessId(1),
            exitCode: Effect.succeed(ExitCode(0)),
            isRunning: Effect.succeed(false),
            kill: () =>
              Effect.sync(() => {
                state.killed++
              }),
            stdin: Sink.drain,
            stdout: Stream.empty,
            stderr: Stream.empty,
            all: Stream.fromIterable([Buffer.from("done\n")]),
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
            unref: Effect.succeed(Effect.void),
          }),
        ),
      ),
    )

    yield* Effect.gen(function* () {
      const shell = yield* Shell.Service
      const info = yield* shell.create({ shell: "sh", command: "done", timeout: 0 })
      expect((yield* shell.wait(info.id)).status).toBe("exited")
    }).pipe(Effect.provide(shellLayer(environment)))
    expect(state.killed).toBe(0)
  }),
)

it.live("removes the empty output file when process spawn fails", () =>
  Effect.gen(function* () {
    const environment = makeEnvironment(
      ChildProcessSpawner.make(() =>
        Effect.fail(PlatformError.systemError({ _tag: "Busy", module: "ChildProcess", method: "spawn" })),
      ),
    )
    const layer = AppNodeBuilder.build(
      LayerNode.group([Shell.node, Bus.node, Global.node, Location.node]),
      [
        Location.node.replace(tempLocationLayer),
        Global.node.replace(tempGlobalLayer),
        Config.node.replace(Config.testLayer()),
        Environment.node.replace(environment),
      ],
    )
    yield* Effect.gen(function* () {
      const shell = yield* Shell.Service
      const global = yield* Global.Service
      const location = yield* Location.Service
      const output = path.join(global.data, "shell", location.project.id)
      const result = yield* shell.create({ shell: "sh", command: "missing", timeout: 0 }).pipe(Effect.exit)
      expect(Exit.isFailure(result)).toBe(true)
      if (Exit.isFailure(result)) expect(Cause.squash(result.cause)).toBeInstanceOf(AppProcess.AppProcessError)
      expect(yield* Effect.promise(() => fs.readdir(output))).toEqual([])
    }).pipe(Effect.provide(layer))
  }),
)
