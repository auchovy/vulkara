export * as DesktopKnowledge from "./index"

import { Context, Effect, Layer } from "effect"
import { KnowledgeLocalChanges } from "../../shared/ipc-rpc/events"
import { emitIpcEvent } from "../ipc-events"
import { DesktopStorage } from "../storage"
import { getLastFocusedWindow } from "../windows"
import { createKnowledge, type LibraryChange } from "./service"

export type { ImportProgress, ImportRequest, LibraryChange } from "./service"

export type Interface = ReturnType<typeof createKnowledge>

export class Service extends Context.Service<Service, Interface>()("vulkara/desktop/DesktopKnowledge") {}

const publish = (change: LibraryChange) => {
  const window = getLastFocusedWindow()

  if (!window || window.isDestroyed()) return

  emitIpcEvent(window.webContents, new KnowledgeLocalChanges(change))
}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const storage = yield* DesktopStorage.Service
    const knowledge = createKnowledge(storage.db, publish)
    // 知识库依赖存储：层销毁时先关闭 watcher、定时器和扫描 fiber，再让存储关闭数据库。
    yield* Effect.addFinalizer(() => Effect.promise(() => knowledge.close()))

    return Service.of(knowledge)
  }),
)
