import { Effect, Fiber, type Context, type FileSystem, type Path, Schema } from "effect"
import { KnowledgeDiscard, KnowledgeDocument } from "../../shared/ipc-rpc/knowledge"
import { selectNewDocuments, type KnownDocument } from "./dedupe"
import { createKnowledgeRecords } from "./records"
import { scanFiles } from "./scan"
import { identify } from "./similarity"
import { createRootWatchers, openFsWatcher } from "./watch"

type Discard = Schema.Schema.Type<typeof KnowledgeDiscard>

/** 一个知识库的一批本地变更，交给持有窗口的主体上传。 */
export type LibraryChange = {
  libraryID: string
  /** 文档来源的文件夹或文件，让服务端记录内容所在的位置。 */
  sources: ReadonlyArray<string>
  documents: ReadonlyArray<Schema.Schema.Type<typeof KnowledgeDocument>>
}

export type ImportProgress = {
  stage: "scan" | "convert" | "dedupe" | "done"
  /** 正在遍历的目录，或正在读取的文档。 */
  current: string
  processed: number
  total: number
  kept: number
  duplicates: number
  similar: number
  skipped: number
}

export type ImportRequest = {
  libraryID: string
  /** 任意混合选择的文件夹和文件；只读，绝不写回。 */
  paths: ReadonlyArray<string>
  /** 服务端已经持有的内容，让首次导入也能识别重复。 */
  known: ReadonlyArray<KnownDocument>
}

export type Interface = ReturnType<typeof createKnowledge>

/** 编辑器和操作系统的写入常常成批到达，等这一阵稳定后再重新扫描文件夹。 */
const WATCH_DEBOUNCE = 1500

type ScanServices = FileSystem.FileSystem | Path.Path

type ScanEffect = Effect.Effect<void, never, ScanServices>

type Runner = (effect: ScanEffect) => Fiber.Fiber<void, never>

type ScanState = {
  runFork: Runner
  timer?: ReturnType<typeof setTimeout>
  fiber?: Fiber.Fiber<void, never>
  rerun: boolean
}

/**
 * 读取选中的文件，转换成 Markdown，并在本机记录每个文件当时的样子。正文直接返回给调用方
 * 上传到服务端；本进程不存文档正文，只留下日后识别本地变更所需的身份信息。
 *
 * 生命周期：服务持有所有目录监视器、防抖与重绑定时器以及正在运行的扫描 fiber；调用 close()
 * 会取消这些定时器、关闭监视器并等待扫描 fiber 结束，可安全重复调用。
 */
export function createKnowledge(
  db: Parameters<typeof createKnowledgeRecords>[0],
  publish: (change: LibraryChange) => void,
) {
  const records = createKnowledgeRecords(db)
  /** 导入在本进程运行，窗口离开后仍能汇报进行中的导入。 */
  const running = new Map<string, ImportProgress>()
  const watchers = createRootWatchers(openFsWatcher)
  const scans = new Map<string, ScanState>()
  const fibers = new Set<Fiber.Fiber<void, never>>()
  let closed = false
  let closing: Promise<void> | undefined

  const emit = (change: LibraryChange | undefined) => {
    if (!change || change.documents.length === 0) return
    publish(change)
  }

  const schedule = (libraryID: string) => {
    if (closed) return
    const watch = scans.get(libraryID)

    if (!watch) return

    if (watch.timer) clearTimeout(watch.timer)

    watch.timer = setTimeout(() => {
      watch.timer = undefined

      if (closed || scans.get(libraryID) !== watch) return

      // 上一次扫描还没结束时不并发进入同一知识库，等它收尾后重新防抖再扫一次。
      if (watch.fiber) {
        watch.rerun = true

        return
      }

      runScan(libraryID, watch)
    }, WATCH_DEBOUNCE)
  }

  const runScan = (libraryID: string, watch: ScanState) => {
    const fiber = watch.runFork(
      collect(libraryID).pipe(
        Effect.tap((change) => Effect.sync(() => emit(change))),
        Effect.asVoid,
        Effect.catch((error) => Effect.logWarning("knowledge watch scan failed", { libraryID, error })),
      ),
    )

    watch.fiber = fiber
    fibers.add(fiber)
    let settled = false

    const finish = () => {
      if (settled) return
      settled = true
      fibers.delete(fiber)

      if (watch.fiber !== fiber) return
      watch.fiber = undefined

      if (closed || scans.get(libraryID) !== watch || !watch.rerun) return
      watch.rerun = false
      schedule(libraryID)
    }

    fiber.addObserver(finish)

    if (fiber.pollUnsafe() !== undefined) finish()
  }

  const cancelScan = (libraryID: string) => {
    const watch = scans.get(libraryID)

    if (!watch) return undefined

    if (watch.timer) clearTimeout(watch.timer)
    watch.timer = undefined
    watch.rerun = false
    const fiber = watch.fiber
    watch.fiber = undefined

    return fiber
  }

  const watchLibrary = (libraryID: string, context: Context.Context<ScanServices>) => {
    if (closed) return
    const runFork = Effect.runForkWith<ScanServices>(context)
    const watch = scans.get(libraryID) ?? { runFork, rerun: false }
    watch.runFork = runFork
    scans.set(libraryID, watch)
    watchers.sync(libraryID, records.roots(libraryID), () => schedule(libraryID))
  }

  /**
   * 只读取自上次记录以来发生过变化的文件。服务端尚未确认的记录仍算作变化，所以上传失败后
   * 下一次扫描或启动会重试它。
   */
  const collect = (libraryID: string) =>
    Effect.gen(function* () {
      const roots = records.roots(libraryID)

      if (roots.length === 0) return undefined

      const indexed = records.files(libraryID)
      // 被移除的文档已不在服务端和知识库里，不能参与判重或占用库内路径。源文件仍在磁盘上，
      // 由 ignored 阻止扫描把它重新读入。
      const removed = new Set(indexed.filter((row) => row.removed).map((row) => row.source))
      const active = indexed.filter((row) => !row.removed)

      const confirmed = new Map(
        active
          .filter((row) => row.synced)
          .map((row) => [row.source, { size: row.size, mtime: row.mtime }] as const),
      )

      const paths = new Map(active.map((row) => [row.source, row.path] as const))

      const scanned = yield* scanFiles(
        { paths: roots, roots: Object.fromEntries(active.map((row) => [row.source, row.root])) },
        {
          known: confirmed,
          changedOnly: true,
          pathOf: (file) => paths.get(file.absolute),
          knownPaths: active.map((row) => row.path),
          ignored: removed,
        },
      )

      if (scanned.documents.length === 0) return undefined

      // 只有服务端确认过的文档才能代表已有内容。还在等待上传的记录没有到达服务端，若把它的
      // 未改动文件当成重复，就会标记已同步并丢掉本次本该重试的上传。
      const selection = selectNewDocuments(
        scanned.documents,
        active
          .filter((row) => row.synced)
          .map((row) => ({
            path: row.path,
            source: row.source,
            hash: row.hash,
            signature: row.signature,
            length: row.length,
          })),
      )

      const rejected = new Set([...selection.duplicates, ...selection.similar].map((document) => document.source))

      // 被拒绝的文件永远不到服务端，所以它的记录已是最终状态；保留的文件在上传落地前保持待同步。
      records.rememberFiles(
        scanned.documents.map((document) => ({
          library_id: libraryID,
          source: document.source,
          path: document.path,
          root: document.root,
          size: document.size,
          mtime: document.mtime,
          ...identify(document.content),
          synced: rejected.has(document.source),
        })),
      )

      if (selection.kept.length === 0) return undefined

      return {
        libraryID,
        sources: roots,
        documents: selection.kept.map((document) => ({
          path: document.path,
          name: document.name,
          kind: document.kind,
          size: document.size,
          root: document.root,
          source: document.source,
          ...identify(document.content),
          text: document.content,
        })),
      } satisfies LibraryChange
    })

  return {
    importPaths: (request: ImportRequest, onProgress?: (progress: ImportProgress) => Effect.Effect<void>) => {
      // 进度保留在本进程，而不只是推给发起窗口：用户离开工作区后导入继续运行，回来还能看到结果。
      const report = (progress: ImportProgress) => {
        running.set(request.libraryID, progress)

        return onProgress ? onProgress(progress) : Effect.void
      }

      return Effect.gen(function* () {
        const context = yield* Effect.context<ScanServices>()
        const stats = { scanned: 0, kept: 0, duplicates: 0, similar: 0, skipped: 0 }
        const indexed = records.files(request.libraryID).filter((row) => !row.removed)

        // 在这台机器记录文件之前导入的知识库，路径只存在于服务端的列表里；重新导入其中一个
        // 文件时两种来源都要用来更新原文档。
        const paths = new Map([
          ...indexed.map((row) => [row.source, row.path] as const),
          ...request.known.map((document) => [document.source, document.path] as const),
        ])

        yield* report({ stage: "scan", current: "", processed: 0, total: 0, ...stats })

        const scanned = yield* scanFiles(
          {
            paths: request.paths,
            // 单独挑选的文件仍属于导入它的文件夹，所以保留库内路径并更新原文档，而不是新增一个。
            roots: Object.fromEntries(indexed.map((row) => [row.source, row.root])),
          },
          {
            pathOf: (file) => paths.get(file.absolute),
            knownPaths: paths.values(),
            onProgress: (progress) =>
              report({
                stage: progress.stage === "scan" ? "scan" : "convert",
                current: progress.current,
                processed: progress.processed,
                total: progress.total,
                kept: stats.kept,
                duplicates: stats.duplicates,
                similar: stats.similar,
                skipped: stats.skipped,
              }),
          },
        )

        stats.scanned = scanned.stats.scanned
        stats.skipped = scanned.stats.skipped

        yield* report({
          stage: "dedupe",
          current: "",
          processed: scanned.documents.length,
          total: scanned.documents.length,
          ...stats,
        })

        const known: Array<KnownDocument> = [
          ...indexed.map((row) => ({
            path: row.path,
            source: row.source,
            hash: row.hash,
            signature: row.signature,
            length: row.length,
          })),
          ...request.known,
        ]

        const selection = selectNewDocuments(scanned.documents, known)
        stats.duplicates = selection.duplicates.length
        stats.similar = selection.similar.length
        stats.kept = selection.kept.length

        // 导入时排除的每份文件都带足够的信息解释原因。
        const discards: Array<Discard> = [
          ...scanned.skipped.map((file) => ({ reason: file.reason, path: file.path, name: file.name })),
          ...selection.duplicates.map((file) => ({
            reason: "duplicate" as const,
            path: file.source,
            name: file.name,
            matched: file.matched,
          })),
          ...selection.similar.map((file) => ({
            reason: "similar" as const,
            path: file.source,
            name: file.name,
            matched: file.matched,
          })),
        ]

        // 身份只在这里算一次，和即将上传的正文来自同一份内容。
        const documents = selection.kept.map((document) => ({
          path: document.path,
          name: document.name,
          kind: document.kind,
          size: document.size,
          root: document.root,
          source: document.source,
          ...identify(document.content),
          text: document.content,
        }))

        // 知识库此后从所有导入来源持续监听，用户不必再次选择文件夹就能同步后续编辑。
        records.rememberRoots(request.libraryID, request.paths)
        watchLibrary(request.libraryID, context)

        const rejected = new Set([...selection.duplicates, ...selection.similar].map((document) => document.source))
        records.rememberFiles(
          scanned.documents.map((document) => ({
            library_id: request.libraryID,
            source: document.source,
            path: document.path,
            root: document.root,
            size: document.size,
            mtime: document.mtime,
            ...identify(document.content),
            synced: rejected.has(document.source),
          })),
        )

        yield* report({
          stage: "done",
          current: "",
          processed: scanned.documents.length,
          total: scanned.documents.length,
          ...stats,
        })

        return { documents, stats, discards }
      }).pipe(Effect.ensuring(Effect.sync(() => running.delete(request.libraryID))))
    },
    /** 一个知识库仍在运行的导入进度，结束后为 null。 */
    status: (libraryID: string) =>
      Effect.sync(() => {
        const progress = running.get(libraryID)

        return progress ? { ...progress, libraryID } : null
      }),
    /**
     * 重新接入这台机器导入过的每个知识库：开始监听，并返回应用关闭期间发生过变化的文档。
     * 渲染进程上传每批变更后再确认。
     */
    resume: () =>
      Effect.gen(function* () {
        const context = yield* Effect.context<ScanServices>()
        const libraries: Array<LibraryChange> = []

        for (const libraryID of records.libraries()) {
          watchLibrary(libraryID, context)

          const change = yield* collect(libraryID)

          if (change && change.documents.length > 0) libraries.push(change)
        }

        return { libraries }
      }),
    /** 渲染进程已经上传这些文件，在它们再次变化前记录可以保持安静。 */
    markSynced: (libraryID: string, sources: ReadonlyArray<string>) =>
      Effect.sync(() => ({ synced: records.markSynced(libraryID, sources) })),
    /**
     * 用户把文档移出知识库。源文件仍留在磁盘上，记录变成墓碑，后续扫描据此跳过而不重新导入；
     * 不再被任何有效文档引用的根目录同时停止监听并清理定时器与进行中的扫描。
     */
    forget: (libraryID: string, paths: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        if (closed) return { removed: 0 }
        const removed = records.forgetFiles(libraryID, paths)

        if (removed === 0) return { removed }
        const active = records.files(libraryID).filter((row) => !row.removed)
        const needed = new Set(active.flatMap((row) => (row.root ? [row.root, row.source] : [row.source])))
        records.pruneRoots(libraryID, needed)

        const context = yield* Effect.context<ScanServices>()
        const fiber = cancelScan(libraryID)
        const roots = records.roots(libraryID)

        if (roots.length === 0) {
          watchers.stopLibrary(libraryID)
          scans.delete(libraryID)
        } else {
          const runFork = Effect.runForkWith<ScanServices>(context)
          const watch = scans.get(libraryID) ?? { runFork, rerun: false }
          watch.runFork = runFork
          scans.set(libraryID, watch)
          watchers.sync(libraryID, roots, () => schedule(libraryID))
        }

        if (fiber) yield* Fiber.interrupt(fiber)

        return { removed }
      }),
    /** 停止全部监听与重绑定时器，取消并等待进行中的扫描；重复调用返回同一个收尾 Promise。 */
    close: () => {
      if (closing) return closing
      closed = true
      closing = (async () => {
        watchers.close()

        for (const watch of scans.values()) {
          if (watch.timer) clearTimeout(watch.timer)
          watch.timer = undefined
          watch.rerun = false
        }

        scans.clear()

        const active = [...fibers]

        if (active.length > 0)
          await Promise.all(active.map((fiber) => Effect.runPromise(Fiber.interrupt(fiber))))
      })()

      return closing
    },
  }
}
